// SPDX-License-Identifier: MIT
import { WEBHOOK_EVENTS } from "@/app/api/webhooks/event-types";
import {
  handleApiError,
  notFoundError,
  requireJsonContentType,
  successResponse,
  unauthorizedError,
  validationError,
} from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth-session";
import { verifyCsrf } from "@/lib/csrf";
import { logger } from "@/lib/logger";
import { withMetrics } from "@/lib/metrics-middleware";
import { ALLOWED_PAYMENT_TRANSITIONS } from "@/lib/payment-lifecycle";
import prisma from "@/lib/prisma";
import { withRequestLogging } from "@/lib/request-logging";
import { validateIdParam } from "@/lib/validate-params";
import { updatePaymentSchema } from "@/lib/validation-schemas";
import { dispatchWebhookEventAsync } from "@/lib/webhook-dispatcher";

export const GET = withMetrics("GET /api/payments/[id]", withRequestLogging(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await getAuthContext(request);
    if (!auth) {
      return unauthorizedError(
        "Authentication required. Connect your wallet or provide an API key."
      );
    }

    const parsedId = await validateIdParam(params);
    if (!parsedId.success) return parsedId.response;
    const { id } = parsedId;
    // Only the owning user may read the payment (no IDOR across users), and
    // soft-deleted payments behave like they don't exist (consistent 404).
    const payment = await prisma.payment.findFirst({
      where: { id, userId: auth.userId, deletedAt: null },
    });
    if (!payment) return notFoundError("Payment");
    return successResponse(payment);
  } catch (err) {
    return handleApiError(err, `GET /api/payments/[id]`);
  }
}));

export const PATCH = withMetrics("PATCH /api/payments/[id]", withRequestLogging(async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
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

    const { id } = await params;
    const rawBody = await request.json();
    // Validate the whole update body (status enum, description, memo length /
    // charset) server-side so invalid memos never reach the database or the
    // webhook payloads.
    const parsed = updatePaymentSchema.safeParse(rawBody);
    if (!parsed.success) return validationError(parsed.error);
    const body = parsed.data;

    // Capture the current status before the update so we can tell whether the
    // status actually changed (and therefore whether to dispatch a webhook).
    const current = await prisma.payment.findFirst({
      where: { id, userId: auth.userId, deletedAt: null },
      select: { status: true },
    });
    if (!current) return notFoundError("Payment");
    const existingStatusBeforeUpdate = current.status;

    // When a status change is requested, only allow transitions from the
    // statuses listed in ALLOWED_PAYMENT_TRANSITIONS for the target status.
    // This prevents backwards/repeated transitions and duplicate webhooks.
    const allowedFrom = body.status
      ? ALLOWED_PAYMENT_TRANSITIONS[body.status as keyof typeof ALLOWED_PAYMENT_TRANSITIONS]
      : undefined;

    // updateMany scopes the write to the authenticated user's records and
    // excludes soft-deleted payments (consistent 404, same as GET).
    const updated = await prisma.payment.updateMany({
      where: {
        id,
        userId: auth.userId,
        deletedAt: null,
        ...(allowedFrom && { status: { in: allowedFrom as never } }),
      },
      data: {
        ...(body.status && { status: body.status as never }),
        ...(body.description !== undefined && { description: body.description }),
        ...(body.memo !== undefined && { memo: body.memo }),
      },
    });
    if (updated.count === 0) {
      // Distinguish "not found / soft-deleted" (404) from an invalid status
      // transition (409) so integrators get an actionable error.
      const existing = await prisma.payment.findFirst({
        where: { id, userId: auth.userId, deletedAt: null },
        select: { id: true, status: true },
      });
      if (!existing) return notFoundError("Payment");
      return handleApiError(
        Object.assign(new Error("Invalid payment status transition"), {
          status: 409,
          code: "CONFLICT",
        }),
        `PATCH /api/payments/[id]`
      );
    }

    const payment = await prisma.payment.findUnique({ where: { id } });
    if (!payment) return notFoundError("Payment");

    logger.info("Payment updated", { id, status: payment.status });

    // Only dispatch a status webhook when the status actually changed.
    const statusChanged = Boolean(body.status) && body.status !== existingStatusBeforeUpdate;

    if (!statusChanged) {
      // No status change: skip all status webhooks.
    } else if (body.status === "SIGNED") {
      dispatchWebhookEventAsync(WEBHOOK_EVENTS.PAYMENT_SIGNED, {
        paymentId: payment.id,
        amount: payment.amount,
        assetCode: payment.assetCode,
        status: payment.status,
        signedAt: new Date().toISOString(),
      }, auth.userId);
    } else if (body.status === "SUBMITTED") {
      dispatchWebhookEventAsync(WEBHOOK_EVENTS.PAYMENT_SUBMITTED, {
        paymentId: payment.id,
        amount: payment.amount,
        assetCode: payment.assetCode,
        transactionHash: payment.transactionHash,
        submittedAt: new Date().toISOString(),
      }, auth.userId);
    } else if (body.status === "CONFIRMED") {
      dispatchWebhookEventAsync(WEBHOOK_EVENTS.PAYMENT_CONFIRMED, {
        paymentId: payment.id,
        amount: payment.amount,
        assetCode: payment.assetCode,
        transactionHash: payment.transactionHash,
        confirmedAt: new Date().toISOString(),
      }, auth.userId);
    } else if (body.status === "COMPLETED") {
      dispatchWebhookEventAsync(WEBHOOK_EVENTS.PAYMENT_COMPLETED, {
        paymentId: payment.id,
        amount: payment.amount,
        assetCode: payment.assetCode,
        transactionHash: payment.transactionHash,
        completedAt: payment.completedAt?.toISOString() ?? new Date().toISOString(),
      }, auth.userId);
    } else if (body.status === "FAILED") {
      dispatchWebhookEventAsync(WEBHOOK_EVENTS.PAYMENT_FAILED, {
        paymentId: payment.id,
        amount: payment.amount,
        assetCode: payment.assetCode,
        errorMessage: payment.errorMessage,
        failedAt: new Date().toISOString(),
      }, auth.userId);
    }

    return successResponse(payment);
  } catch (err) {
    return handleApiError(err, `PATCH /api/payments/[id]`);
  }
}));

export const DELETE = withMetrics("DELETE /api/payments/[id]", withRequestLogging(async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const csrfError = verifyCsrf(request);
    if (csrfError) return csrfError;

    const auth = await getAuthContext(request);
    if (!auth) {
      return unauthorizedError(
        "Authentication required. Connect your wallet or provide an API key."
      );
    }

    const { id } = await params;
    // Soft-delete: mark deletedAt instead of removing the row so audit trails
    // and analytics survive (issue #50). updateMany scopes the write to the
    // authenticated user's records (no IDOR across users).
    const deleted = await prisma.payment.updateMany({
      where: { id, userId: auth.userId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (deleted.count === 0) return notFoundError("Payment");
    logger.info("Payment soft-deleted", { id });
    return successResponse({ deleted: true });
  } catch (err) {
    return handleApiError(err, `DELETE /api/payments/[id]`);
  }
}));
