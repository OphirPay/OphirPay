// SPDX-License-Identifier: MIT
import crypto from "crypto";

import {
  badRequestError,
  handleApiError,
  requireJsonContentType,
  successResponse,
  unauthorizedError,
} from "@/lib/api-response";
import { requireScope } from "@/lib/api-route";
import { getAuthContext } from "@/lib/auth-session";
import { verifyCsrf } from "@/lib/csrf";
import { requireFeature } from "@/lib/feature-gate";
import { logger } from "@/lib/logger";
import { withMetrics } from "@/lib/metrics-middleware";
import prisma from "@/lib/prisma";
import { MAX_WEBHOOKS_PER_USER } from "@/lib/rate-limit";
import { withRequestLogging } from "@/lib/request-logging";
import {
  runSerializableTransaction,
  webhookLimitError,
} from "@/lib/resource-limits";
import {
  createWebhookSchema,
  isAllowedWebhookProtocol,
} from "@/lib/validation/webhook";
import { isSafeWebhookUrl } from "@/lib/webhook-url-guard";

// ── GET /api/webhooks ─────────────────────────────────────────

export const GET = withMetrics("GET /api/webhooks", withRequestLogging(async function GET(request: Request) {
  const featureOff = requireFeature("WEBHOOKS");
  if (featureOff) return featureOff;

  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedError("Authentication required.");

    const webhooks = await prisma.webhook.findMany({
      where: { userId: auth.userId },
      orderBy: { createdAt: "desc" },
    });
    const safe = webhooks.map(({ secret, ...w }) => ({ ...w, hasSecret: !!secret }));
    return successResponse(safe);
  } catch (err) {
    return handleApiError(err, "GET /api/webhooks");
  }
}));

// ── POST /api/webhooks ────────────────────────────────────────

export const POST = withMetrics("POST /api/webhooks", withRequestLogging(async function POST(request: Request) {
  const featureOff = requireFeature("WEBHOOKS");
  if (featureOff) return featureOff;

  try {
    const contentTypeError = requireJsonContentType(request);
    if (contentTypeError) return contentTypeError;

    const csrfError = verifyCsrf(request);
    if (csrfError) return csrfError;

    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedError("Authentication required.");

    const scopeError = await requireScope(request, "webhooks:write", auth);
    if (scopeError) return scopeError;

    const body = await request.json();
    const parsed = createWebhookSchema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return badRequestError(issue?.message || "Invalid webhook data");
    }

    // SSRF guard — reject URLs targeting internal/private networks
    // (Allow localhost only in development mode when explicitly permitted by schema)
    const isDevLocalhost =
      process.env.NODE_ENV === "development" &&
      isAllowedWebhookProtocol(parsed.data.url, "development");

    if (!isSafeWebhookUrl(parsed.data.url) && !isDevLocalhost) {
      return badRequestError(
        "Webhook URL must be a public http(s) endpoint — internal and private addresses are not allowed."
      );
    }

    const secret = crypto.randomBytes(32).toString("hex");

    const webhook = await runSerializableTransaction(() =>
      prisma.$transaction(
        async (tx) => {
          const existing = await tx.webhook.count({
            where: { userId: auth.userId },
          });
          if (existing >= MAX_WEBHOOKS_PER_USER) return null;

          return tx.webhook.create({
            data: {
              url: parsed.data.url,
              events: JSON.stringify(parsed.data.events),
              isActive: parsed.data.isActive,
              secret,
              userId: auth.userId, // never trust a client-supplied userId
            },
          });
        },
        { isolationLevel: "Serializable" }
      )
    );
    if (!webhook) return webhookLimitError();

    logger.info("Webhook created", { id: webhook.id, url: webhook.url });

    return successResponse({ ...webhook, secret }, undefined, 201);
  } catch (err) {
    return handleApiError(err, "POST /api/webhooks");
  }
}));

// ── PATCH /api/webhooks?id=... (rotate secret) ────────────────

export async function PATCH(request: Request) {
  const featureOff = requireFeature("WEBHOOKS");
  if (featureOff) return featureOff;

  try {
    const csrfError = verifyCsrf(request);
    if (csrfError) return csrfError;

    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedError("Authentication required.");

    const scopeError = await requireScope(request, "webhooks:write", auth);
    if (scopeError) return scopeError;

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) return badRequestError("Webhook ID is required");

    // Rotate the HMAC signing secret. Replacing the stored secret revokes the
    // old one immediately: the dispatcher signs every delivery with whatever
    // is in the DB, so the previous value stops validating right away.
    const newSecret = crypto.randomBytes(32).toString("hex");
    const result = await prisma.webhook.updateMany({
      where: { id, userId: auth.userId }, // scoped — only the owner's webhook
      data: { secret: newSecret },
    });
    if (result.count === 0) return badRequestError("Webhook not found");

    logger.info("Webhook secret rotated", { id });

    // The new secret is returned exactly once, mirroring POST /api/webhooks.
    return successResponse({ id, secret: newSecret });
  } catch (err) {
    return handleApiError(err, "PATCH /api/webhooks");
  }
}

// ── DELETE /api/webhooks?id=... ────────────────────────────────

export const DELETE = withMetrics("DELETE /api/webhooks", withRequestLogging(async function DELETE(request: Request) {
  const featureOff = requireFeature("WEBHOOKS");
  if (featureOff) return featureOff;

  try {
    const csrfError = verifyCsrf(request);
    if (csrfError) return csrfError;

    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedError("Authentication required.");

    const scopeError = await requireScope(request, "webhooks:write", auth);
    if (scopeError) return scopeError;

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) return badRequestError("Webhook ID is required");

    // Scoped delete — a user can only remove their own webhook
    const result = await prisma.webhook.deleteMany({
      where: { id, userId: auth.userId },
    });
    if (result.count === 0) return badRequestError("Webhook not found");

    return successResponse({ deleted: true });
  } catch (err) {
    return handleApiError(err, "DELETE /api/webhooks");
  }
}));
