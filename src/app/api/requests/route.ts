// SPDX-License-Identifier: MIT
import { WEBHOOK_EVENTS } from "@/app/api/webhooks/event-types";
import {
  badRequestError,
  errorResponse,
  handleApiError,
  requireJsonContentType,
  successResponse,
  unauthorizedError,
  validationError,
} from "@/lib/api-response";
import { requireIdempotencyKey, withIdempotency } from "@/lib/api-route";
import { getAuthContext } from "@/lib/auth-session";
import { verifyCsrf } from "@/lib/csrf";
import { ERROR_CODES } from "@/lib/error-codes";
import { logger } from "@/lib/logger";
import { withMetrics } from "@/lib/metrics-middleware";
import {
  buildCursorWhere,
  computeNextCursor,
  computePagination,
  decodeCursor,
  prismaPagination,
} from "@/lib/pagination-utils";
import { expireDuePaymentRequests } from "@/lib/payment-request-lifecycle";
import prisma from "@/lib/prisma";
import { withRequestLogging } from "@/lib/request-logging";
import {
  createPaymentRequestSchema,
  paginationSchema,
} from "@/lib/validation-schemas";
import { dispatchWebhookEventAsync } from "@/lib/webhook-dispatcher";

export const GET = withMetrics("GET /api/requests", withRequestLogging(async function GET(request: Request) {
  try {
    const auth = await getAuthContext(request);
    if (!auth) {
      return unauthorizedError(
        "Authentication required. Connect your wallet or provide an API key."
      );
    }

    const { searchParams } = new URL(request.url);
    const explicitPage = searchParams.get("page");
    const parsed = paginationSchema.safeParse({
      page: explicitPage ?? undefined,
      limit: searchParams.get("limit") ?? undefined,
      cursor: searchParams.get("cursor") ?? undefined,
    });
    if (!parsed.success) return validationError(parsed.error);

    const { page, limit, cursor: rawCursor } = parsed.data;
    const cursor = rawCursor ? decodeCursor(rawCursor) : null;
    if (rawCursor && !cursor) {
      return errorResponse(ERROR_CODES.INVALID_CURSOR, "Invalid cursor", 400);
    }
    if (cursor !== null && explicitPage !== null) {
      return badRequestError("page and cursor cannot both be used");
    }

    await expireDuePaymentRequests();
    const baseWhere = { userId: auth.userId };

    if (cursor !== null || explicitPage === null) {
      const rows = await prisma.paymentRequest.findMany({
        where: buildCursorWhere(baseWhere, cursor),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit + 1,
      });
      const requests = rows.slice(0, limit);
      const { nextCursor, hasMore } = computeNextCursor(rows, limit);
      return successResponse(requests, { limit, nextCursor, hasMore });
    }

    const [requests, total] = await Promise.all([
      prisma.paymentRequest.findMany({
        where: baseWhere,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...prismaPagination(page, limit),
      }),
      prisma.paymentRequest.count({ where: baseWhere }),
    ]);

    return successResponse(requests, {
      ...computePagination(page, limit, total),
      nextCursor: null,
      hasMore: page * limit < total,
    });
  } catch (err) {
    return handleApiError(err, "GET /api/requests");
  }
}));

export const POST = withMetrics("POST /api/requests", withRequestLogging(async function POST(request: Request) {
  try {
    const contentTypeError = requireJsonContentType(request);
    if (contentTypeError) return contentTypeError;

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
