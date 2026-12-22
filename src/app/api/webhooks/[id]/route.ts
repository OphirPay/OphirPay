// SPDX-License-Identifier: MIT

import {
  badRequestError,
  handleApiError,
  notFoundError,
  successResponse,
  unauthorizedError,
} from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth-session";
import { withMetrics } from "@/lib/metrics-middleware";
import prisma from "@/lib/prisma";
import { withRequestLogging } from "@/lib/request-logging";

/**
 * GET /api/webhooks/[id]
 *
 * Returns a single webhook owned by the authenticated user (secret redacted).
 */
export const GET = withMetrics(
  "GET /api/webhooks/[id]",
  withRequestLogging(async function GET(
    request: Request,
    { params }: { params: Promise<{ id: string }> },
  ) {
    try {
      const auth = await getAuthContext(request);
      if (!auth) return unauthorizedError("Authentication required.");

      const { id } = await params;
      const webhook = await prisma.webhook.findFirst({
        where: { id, userId: auth.userId },
      });
      if (!webhook) return notFoundError("Webhook");

      const { secret, ...safe } = webhook;
      return successResponse({ ...safe, hasSecret: !!secret });
    } catch (err) {
      return handleApiError(err, "GET /api/webhooks/[id]");
    }
  }),
);
