// SPDX-License-Identifier: MIT
import { handleApiError, notFoundError, successResponse, unauthorizedError } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth-session";
import { computeBatchProgress,toBatchItemStatus } from "@/lib/batch-progress";
import { verifyCsrf } from "@/lib/csrf";
import { logger } from "@/lib/logger";
import { withMetrics } from "@/lib/metrics-middleware";
import prisma from "@/lib/prisma";
import { withRequestLogging } from "@/lib/request-logging";

/**
 * GET /api/batches/[id] — single batch with per-item progress.
 * Reads from database. Each payment is mapped to a lightweight item
 * status (pending / sent / failed) and aggregate progress counts.
 */
export const GET = withMetrics("GET /api/batches/[id]", withRequestLogging(async function GET(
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

    const { id } = await params;

    const batch = await prisma.batch.findFirst({
      where: { id, userId: auth.userId },
      include: { payments: true },
    });

    if (!batch) {
      return notFoundError(`Batch ${id}`);
    }

    const items = batch.payments.map((p) => ({
      id: p.id,
      amount: p.amount.toString(),
      assetCode: p.assetCode,
      status: toBatchItemStatus(p.status),
      memo: p.memo || undefined,
      errorMessage: p.errorMessage || undefined,
    }));

    const progress = computeBatchProgress(batch.payments);

    return successResponse({
      id: batch.id,
      userId: batch.userId,
      name: batch.name,
      description: batch.description,
      status: batch.status,
      createdAt: batch.createdAt,
      updatedAt: batch.updatedAt,
      items,
      progress,
    });
  } catch (err) {
    return handleApiError(err, "GET /api/batches/[id]");
  }
}));

/**
 * POST /api/batches/[id] — bulk-cancel the batch's PENDING payments (Issue #158).
 *
 * A failed batch can leave many pending rows to clean up; this cancels them all
 * in one request. Only payments still in PENDING are flipped to CANCELLED —
 * already-submitted (non-PENDING) payments are left untouched and reported so
 * callers know exactly what changed:
 *
 *   { batchId, cancelled, skipped, total }
 *
 * The whole check-and-update runs inside a transaction, scoped to the owning
 * user, so no other user can cancel into someone else's batch and the counts
 * are computed from the same snapshot that was updated.
 */
export const POST = withMetrics("POST /api/batches/[id]", withRequestLogging(async function POST(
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

    const result = await prisma.$transaction(async (tx) => {
      const batch = await tx.batch.findFirst({
        where: { id, userId: auth.userId },
        include: { payments: true },
      });
      if (!batch) return null;

      const pending = batch.payments.filter((p) => p.status === "PENDING");

      let cancelled = 0;
      if (pending.length > 0) {
        const updated = await tx.payment.updateMany({
          where: { batchId: batch.id, status: "PENDING" },
          data: { status: "CANCELLED" },
        });
        cancelled = updated.count;
      }

      return {
        batchId: batch.id,
        cancelled,
        skipped: batch.payments.length - pending.length,
        total: batch.payments.length,
      };
    });

    if (!result) return notFoundError("Batch");

    logger.info("Bulk-cancelled pending batch payments", result);
    return successResponse(result);
  } catch (err) {
    return handleApiError(err, "POST /api/batches/[id]");
  }
}));
