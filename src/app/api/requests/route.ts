// SPDX-License-Identifier: MIT
import { WEBHOOK_EVENTS } from "@/app/api/webhooks/event-types";
import {
  handleApiError,
  successResponse,
  unauthorizedError,
  validationError,
} from "@/lib/api-response";
import { requireIdempotencyKey, withIdempotency } from "@/lib/api-route";
import { getAuthContext } from "@/lib/auth-session";
import { verifyCsrf } from "@/lib/csrf";
import { logger } from "@/lib/logger";
import { withMetrics } from "@/lib/metrics-middleware";
import { expireDuePaymentRequests } from "@/lib/payment-request-lifecycle";
import prisma from "@/lib/prisma";
import { withRequestLogging } from "@/lib/request-logging";
import { createPaymentRequestSchema } from "@/lib/validation-schemas";
import { dispatchWebhookEventAsync } from "@/lib/webhook-dispatcher";

export const GET = withMetrics("GET /api/requests", withRequestLogging(async function GET(request: Request) {
  try {
    const auth = await getAuthContext(request);
    if (!auth) {
      return unauthorizedError(
        "Authentication required. Connect your wallet or provide an API key."
      );
    }

    await expireDuePaymentRequests();
    const requests = await prisma.paymentRequest.findMany({
      where: { userId: auth.userId },
      orderBy: { createdAt: "desc" },
    });
    return successResponse(requests);
  } catch (err) {
    return handleApiError(err, "GET /api/requests");
  }
}));

export const POST = withMetrics("POST /api/requests", withRequestLogging(async function POST(request: Request) {
  try {
    const csrfError = verifyCsrf(request);
    if (csrfError) return csrfError;

    const auth = await getAuthContext(request);
    if (!auth) {
      return unauthorizedError(
        "Authentication required. Connect your wallet or provide an API key."
      );
    }

    const body = await request.json();
    const parsed = createPaymentRequestSchema.safeParse(body);
    if (!parsed.success) return validationError(parsed.error);

    const idempotency = requireIdempotencyKey(request);
    if (!idempotency.ok) return idempotency.response;

    return await withIdempotency(
      request,
      { userId: auth.userId, key: idempotency.key },
      async () => {
        const req = await prisma.paymentRequest.create({
          data: {
            amount: parsed.data.amount,
            assetCode: parsed.data.assetCode,
            assetIssuer: parsed.data.assetIssuer,
            description: parsed.data.description,
            recipientAddress: parsed.data.recipientAddress,
            recipientEmail: parsed.data.recipientEmail,
            notificationEmail: parsed.data.notificationEmail,
            dueDate: parsed.data.dueDate ? new Date(parsed.data.dueDate) : undefined,
            userId: auth.userId,
          },
        });

        logger.info("Payment request created", { id: req.id, amount: req.amount });

        dispatchWebhookEventAsync(
          WEBHOOK_EVENTS.REQUEST_CREATED,
          {
            requestId: req.id,
            amount: req.amount,
            assetCode: req.assetCode,
            description: req.description,
            status: req.status,
            createdAt: req.createdAt.toISOString(),
          },
          auth.userId
        );

        return successResponse(req, undefined, 201);
      }
    );
  } catch (err) {
    return handleApiError(err, "POST /api/requests");
  }
}));
