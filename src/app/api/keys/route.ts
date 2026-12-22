// SPDX-License-Identifier: MIT
import {
  API_SCOPES,
  assertMinimumKeyEntropy,
  deriveKeyPrefix,
  generateApiKey,
  hashApiKeyV2,
} from "@/lib/api-auth";
import {
  activeApiKeyWhere,
  apiKeyLimitError,
  apiKeyQuotaError,
  describeKeyInitiator,
  isRetryableTransactionError,
} from "@/lib/api-key-limits";
import {
  badRequestError,
  handleApiError,
  notFoundError,
  requireJsonContentType,
  sensitiveSuccessResponse,
  unauthorizedError,
} from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth-session";
import { verifyCsrf } from "@/lib/csrf";
import { logger } from "@/lib/logger";
import { withMetrics } from "@/lib/metrics-middleware";
import prisma from "@/lib/prisma";
import {
  consumeApiKeyMutationQuota,
  MAX_ACTIVE_API_KEYS,
} from "@/lib/rate-limit";
import { withRequestLogging } from "@/lib/request-logging";

/** Validate an array of scopes against the known set. */
function parseScopes(input: unknown): {
  ok: boolean;
  scopes: string[];
  error?: string;
} {
  if (input === undefined || input === null) return { ok: true, scopes: [] };
  if (!Array.isArray(input)) {
    return { ok: false, scopes: [], error: "scopes must be an array" };
  }
  const known = new Set<string>(API_SCOPES);
  for (const s of input) {
    if (typeof s !== "string" || !known.has(s)) {
      return {
        ok: false,
        scopes: [],
        error: `Unknown scope: ${String(s)}. Allowed: ${API_SCOPES.join(", ")}`,
      };
    }
  }
  // Deduplicate while preserving order
  return { ok: true, scopes: Array.from(new Set(input as string[])) };
}

/**
 * GET /api/keys — list the authenticated user's API keys (no hashes).
 */
export const GET = withMetrics("GET /api/keys", withRequestLogging(async function GET(request: Request) {
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedError("Authentication required.");

    const keys = await prisma.apiKey.findMany({
      where: { userId: auth.userId, revokedAt: null },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        prefix: true,
        scopes: true,
        lastUsed: true,
        createdAt: true,
        expiresAt: true,
        revokedAt: true,
        rotatedAt: true,
        rotatedToId: true,
      },
    });
    return sensitiveSuccessResponse(keys);
  } catch (err) {
    return handleApiError(err, "GET /api/keys");
  }
}));

/**
 * POST /api/keys — generate a new API key for the authenticated user.
 * The raw key is returned only once; only the hash is stored.
 * Accepts an optional `scopes` array to restrict what the key can do.
 */
export const POST = withMetrics("POST /api/keys", withRequestLogging(async function POST(request: Request) {
  try {
    const contentTypeError = requireJsonContentType(request);
    if (contentTypeError) return contentTypeError;

    const csrfError = verifyCsrf(request);
    if (csrfError) return csrfError;

    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedError("Authentication required.");

    const body = (await request.json().catch(() => ({}))) as {
      name?: string;
      scopes?: unknown;
    };
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      return badRequestError("Name is required");
    }

    const parsed = parseScopes(body.scopes);
    if (!parsed.ok) {
      return badRequestError(parsed.error ?? "Invalid scopes");
    }

    // Charge the hourly create/rotate quota before touching the database. A
    // valid-looking request from a compromised session must not be able to
    // mint credentials faster than a human can react.
    const quota = await consumeApiKeyMutationQuota(auth.userId);
    if (!quota.allowed) return apiKeyQuotaError(quota);

    // `generateApiKey` mints 32 CSPRNG bytes (issue #701) and fails closed if
    // the result ever drifts from the documented `op_` + 64-hex format. The
    // entropy assertion is belt-and-braces: a short/predictable key cannot be
    // made safe by hashing it, so creation refuses one outright.
    const rawKey = generateApiKey();
    assertMinimumKeyEntropy(rawKey);
    // Argon2id with a per-key random salt — computed before the transaction
    // so the serializable lock covers only the count/insert/audit writes.
    const keyHash = await hashApiKeyV2(rawKey);
    const prefix = deriveKeyPrefix(rawKey);
    const initiatedBy = describeKeyInitiator(auth);

    // The cap is a count followed by an insert, so both must run in one
    // Serializable transaction. Under the default isolation level two
    // concurrent creates can each observe four keys and both insert, leaving
    // the account with six. A serialization failure (P2034) means the other
    // transaction won; retrying re-reads the count and rejects the loser.
    let apiKey: { id: string; name: string } | null = null;
    for (let attempt = 0; ; attempt++) {
      try {
        apiKey = await prisma.$transaction(
          async (tx) => {
            const activeKeys = await tx.apiKey.count({
              where: activeApiKeyWhere(auth.userId),
            });
            if (activeKeys >= MAX_ACTIVE_API_KEYS) return null;

            const created = await tx.apiKey.create({
              data: {
                name,
                keyHash,
                prefix,
                userId: auth.userId,
                scopes: parsed.scopes,
              },
            });

            // Creation is a security-relevant event: a new credential can
            // move money. Record it alongside the key so the audit trail can
            // never be missing an entry for a key that exists.
            await tx.auditLog.create({
              data: {
                action: "api_key:create",
                actor: auth.userId,
                target: created.id,
                details: {
                  name: created.name,
                  prefix,
                  scopes: parsed.scopes,
                  initiatedBy,
                },
              },
            });

            return { id: created.id, name: created.name };
          },
          { isolationLevel: "Serializable" }
        );
        break;
      } catch (err) {
        if (isRetryableTransactionError(err) && attempt < 2) continue;
        throw err;
      }
    }

    if (!apiKey) return apiKeyLimitError();

    logger.info("API key generated", {
      id: apiKey.id,
      name,
      scopes: parsed.scopes,
      initiatedBy,
    });

    return sensitiveSuccessResponse(
      {
        id: apiKey.id,
        name: apiKey.name,
        prefix,
        scopes: parsed.scopes,
        key: rawKey,
      },
      undefined,
      201
    );
  } catch (err) {
    return handleApiError(err, "POST /api/keys");
  }
}));

/**
 * PATCH /api/keys — update the scopes of one of the authenticated user's keys.
 * Body: { id: string, scopes: string[] }
 */
export const PATCH = withMetrics("PATCH /api/keys", __ophir_PATCH);

async function __ophir_PATCH(request: Request) {
  try {
    const contentTypeError = requireJsonContentType(request);
    if (contentTypeError) return contentTypeError;

    const csrfError = verifyCsrf(request);
    if (csrfError) return csrfError;

    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedError("Authentication required.");

    const body = (await request.json().catch(() => ({}))) as {
      id?: string;
      scopes?: unknown;
    };
    if (!body.id || typeof body.id !== "string") {
      return badRequestError("Key ID is required");
    }

    const parsed = parseScopes(body.scopes);
    if (!parsed.ok) {
      return badRequestError(parsed.error ?? "Invalid scopes");
    }

    // Scoped update — a user can only modify their own key
    const result = await prisma.apiKey.updateMany({
      where: { id: body.id, userId: auth.userId, revokedAt: null },
      data: { scopes: parsed.scopes },
    });
    if (result.count === 0) return notFoundError("API key");

    return sensitiveSuccessResponse({ id: body.id, scopes: parsed.scopes });
  } catch (err) {
    return handleApiError(err, "PATCH /api/keys");
  }
}

/**
 * DELETE /api/keys?id=... — revoke one of the authenticated user's keys.
 */
export const DELETE = withMetrics("DELETE /api/keys", withRequestLogging(async function DELETE(request: Request) {
  try {
    const csrfError = verifyCsrf(request);
    if (csrfError) return csrfError;

    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedError("Authentication required.");

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) return badRequestError("Key ID is required");

    // Scoped delete — a user can only revoke their own key
    const result = await prisma.apiKey.updateMany({
      where: { id, userId: auth.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) return notFoundError("API key");

    return sensitiveSuccessResponse({ deleted: true });
  } catch (err) {
    return handleApiError(err, "DELETE /api/keys");
  }
}));
