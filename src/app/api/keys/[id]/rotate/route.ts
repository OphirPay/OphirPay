// SPDX-License-Identifier: MIT

import {
  deriveKeyPrefix,
  generateApiKey,
  hashApiKeyV2,
} from "@/lib/api-auth";
import {
  apiKeyQuotaError,
  describeKeyInitiator,
} from "@/lib/api-key-limits";
import {
  badRequestError,
  handleApiError,
  notFoundError,
  sensitiveSuccessResponse,
  unauthorizedError,
} from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth-session";
import { verifyCsrf } from "@/lib/csrf";
import { logger } from "@/lib/logger";
import { withMetrics } from "@/lib/metrics-middleware";
import prisma from "@/lib/prisma";
import { consumeApiKeyMutationQuota } from "@/lib/rate-limit";
import { withRequestLogging } from "@/lib/request-logging";

const ROTATION_GRACE_MS = 24 * 60 * 60 * 1000;

/**
 * POST /api/keys/[id]/rotate
 *
 * Atomically issues a replacement key and gives the previous key a 24-hour
 * overlap so consumers can deploy without an authentication outage.
 */
export const POST = withMetrics(
  "POST /api/keys/[id]/rotate",
  withRequestLogging(async function POST(
    request: Request,
    { params }: { params: Promise<{ id: string }> },
  ) {
  try {
    const csrfError = verifyCsrf(request);
    if (csrfError) return csrfError;

    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedError("Authentication required.");

    // Rotation mints a replacement credential, so it shares the create quota.
    // Charging it before the transaction also means a client that hammers
    // this endpoint cannot keep opening write transactions on the key table.
    const quota = await consumeApiKeyMutationQuota(auth.userId);
    if (!quota.allowed) return apiKeyQuotaError(quota);

    const initiatedBy = describeKeyInitiator(auth);
    const { id } = await params;
    const now = new Date();
    const rawKey = generateApiKey();
    const replacementPrefix = deriveKeyPrefix(rawKey);
    // Argon2id is deliberately slow — compute the digest before opening the
    // serializable transaction so the lock is held for the DB work only.
    const keyHash = await hashApiKeyV2(rawKey);
    const graceLimit = new Date(now.getTime() + ROTATION_GRACE_MS);

    const rotated = await prisma.$transaction(async (tx) => {
      const previous = await tx.apiKey.findFirst({
        where: {
          id,
          userId: auth.userId,
          revokedAt: null,
          rotatedAt: null,
        },
        select: {
          id: true,
          name: true,
          prefix: true,
          scopes: true,
          expiresAt: true,
        },
      });
      if (!previous) return { error: "not_found" as const };
      if (previous.expiresAt && previous.expiresAt <= now) {
        return { error: "invalid" as const };
      }

      const graceUntil =
        previous.expiresAt && previous.expiresAt < graceLimit
          ? previous.expiresAt
          : graceLimit;
      const claimed = await tx.apiKey.updateMany({
        where: {
          id: previous.id,
          userId: auth.userId,
          revokedAt: null,
          rotatedAt: null,
        },
        data: { rotatedAt: now, expiresAt: graceUntil },
      });
      if (claimed.count !== 1) return { error: "invalid" as const };

      const replacement = await tx.apiKey.create({
        data: {
          name: previous.name,
          keyHash,
          prefix: replacementPrefix,
          userId: auth.userId,
          scopes: previous.scopes,
          expiresAt: previous.expiresAt,
        },
        select: { id: true },
      });

      await tx.apiKey.update({
        where: { id: previous.id },
        data: { rotatedToId: replacement.id },
      });
      await tx.auditLog.create({
        data: {
          action: "api_key:rotate",
          actor: auth.userId,
          target: previous.id,
          details: {
            replacementId: replacement.id,
            previousPrefix: previous.prefix,
            replacementPrefix,
            graceUntil: graceUntil.toISOString(),
            // `actor` is always the owning userId; this records the specific
            // credential/session that initiated the rotation.
            initiatedBy,
          },
        },
      });

      return {
        id: replacement.id,
        name: previous.name,
        scopes: previous.scopes,
        previousPrefix: previous.prefix,
        graceUntil,
      };
    });

    if ("error" in rotated) {
      return rotated.error === "not_found"
        ? notFoundError("API key")
        : badRequestError("API key is expired or already rotated");
    }

    logger.info("API key rotated", {
      previousId: id,
      replacementId: rotated.id,
      userId: auth.userId,
    });

    return sensitiveSuccessResponse(
      {
        id: rotated.id,
        name: rotated.name,
        prefix: replacementPrefix,
        scopes: rotated.scopes,
        key: rawKey,
        previousPrefix: rotated.previousPrefix,
        previousKeyValidUntil: rotated.graceUntil,
      },
      undefined,
      201,
    );
  } catch (err) {
    return handleApiError(err, "POST /api/keys/[id]/rotate");
  }
}));
