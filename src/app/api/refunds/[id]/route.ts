// SPDX-License-Identifier: MIT
import { invalidateCache } from "@/lib/api-cache";
import {
  conflictError,
  handleApiError,
  notFoundError,
  requireJsonContentType,
  successResponse,
  unauthorizedError,
} from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth-session";
import { verifyCsrf } from "@/lib/csrf";
import { withMetrics } from "@/lib/metrics-middleware";
import prisma from "@/lib/prisma";
import { withRequestLogging } from "@/lib/request-logging";
import { updateRefundStatusSchema,validateBody } from "@/lib/validation-schemas";

// ── PATCH /api/refunds/[id] ───────────────────────────────────

/**
 * Update the lifecycle status of a refund ledger row AFTER the matching
 * on-chain transition (approve_refund / process_refund) succeeded, so the
 * Request → Approve → Process flow is reflected in the list.
 */
export const PATCH = withMetrics("PATCH /api/refunds/[id]", withRequestLogging(async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const contentTypeError = requireJsonContentType(request);
    if (contentTypeError) return contentTypeError;

    const csrfError = verifyCsrf(request);
    if (csrfError) return csrfError;

    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedError("Authentication required.");

    const { id } = await params;
    const parsed = await validateBody(request, updateRefundStatusSchema);
    if (!parsed.success) return parsed.response;

    // Scoped lookup — only the owner can change their own refund row
    const existing = await prisma.refund.findFirst({
      where: { id, userId: auth.userId },
      select: { status: true, resolvedAt: true },
    });
    if (!existing) return notFoundError("Refund");

    // Enforce legal lifecycle transitions (#2324)
    const allowedTransitions: Record<string, readonly string[]> = {
      REQUESTED: ["APPROVED", "REJECTED"],
      APPROVED: ["PROCESSED"],
    };
    const currentStatus = existing.status;
    const nextStatus = parsed.data.status;
    if (!(allowedTransitions[currentStatus] ?? []).includes(nextStatus)) {
      return conflictError(
        `Cannot transition refund from ${currentStatus} to ${nextStatus}.`,
      );
    }

    // Guarded update — the expected current status prevents concurrent races
    const result = await prisma.refund.updateMany({
      where: { id, userId: auth.userId, status: currentStatus },
      data: {
        status: nextStatus,
        ...(nextStatus === "REJECTED" || nextStatus === "PROCESSED"
          ? { resolvedAt: existing.resolvedAt ?? new Date() }
          : {}),
      },
    });
    if (result.count === 0) {
      return conflictError("Refund status changed concurrently. Please retry.");
    }

    // Persisted audit trail entry for the lifecycle transition (issue #365).
    await prisma.auditLog.create({
      data: {
        action: "refund:status",
        actor: auth.userId,
        target: id,
        details: { status: parsed.data.status },
      },
    });

    // The audit trail changed (#741) — flush the cached audit pages.
    await invalidateCache("audit-log");

    return successResponse({ updated: true });
  } catch (err) {
    return handleApiError(err, "PATCH /api/refunds/[id]");
  }
}));
