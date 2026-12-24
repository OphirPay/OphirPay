// SPDX-License-Identifier: MIT
import { nativeToScVal } from "@stellar/stellar-sdk";

import { handleApiError, notFoundError, successResponse, unauthorizedError } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth-session";
import { CHAIN_READ_SOURCE,DEFAULT_CONTRACT_ID, simulateContractCall } from "@/lib/contracts";
import { verifyCsrf } from "@/lib/csrf";
import { requireFeature } from "@/lib/feature-gate";
import { logger } from "@/lib/logger";
import { withMetrics } from "@/lib/metrics-middleware";
import prisma from "@/lib/prisma";
import { withRequestLogging } from "@/lib/request-logging";
import { validateIdParam } from "@/lib/validate-params";

/**
 * GET /api/recurring/[id] — single recurring payment lookup
 * Reads from OphirPayContract on-chain.
 */
export const GET = withMetrics("GET /api/recurring/[id]", withRequestLogging(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const featureOff = requireFeature("RECURRING_PAYMENTS");
  if (featureOff) return featureOff;

  try {
    const auth = await getAuthContext(request);
    if (!auth) {
      return unauthorizedError(
        "Authentication required. Connect your wallet or provide an API key."
      );
    }

    const idResult = await validateIdParam(params, "numeric");
    if (!idResult.success) return notFoundError("Recurring payment");
    const recurringId = Number(idResult.id);

    const result = await simulateContractCall(
      DEFAULT_CONTRACT_ID,
      "get_recurring",
      CHAIN_READ_SOURCE,
      [nativeToScVal(recurringId, { type: "u64" })]
    );

    if (result.status === "SIMULATION_FAILED" || !result.returnValue) {
      return notFoundError("Recurring payment");
    }

    return successResponse(result.returnValue);
  } catch (err) {
    return handleApiError(err, "GET /api/recurring/[id]");
  }
}));

/**
 * PATCH /api/recurring/[id] — cancel (soft-deactivate) a recurring payment.
 * The schedule is scoped to the authenticated owner; this mirrors the
 * "cancel" action on the recurring payments list. Deactivating stops the
 * scheduler from firing it while preserving its run history.
 */
export const PATCH = withMetrics("PATCH /api/recurring/[id]", withRequestLogging(async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const featureOff = requireFeature("RECURRING_PAYMENTS");
  if (featureOff) return featureOff;

  try {
    const csrfError = verifyCsrf(request);
    if (csrfError) return csrfError;

    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedError("Authentication required.");

    const { id } = await params;
    if (!id) return notFoundError("Recurring payment");

    const result = await prisma.recurrence.updateMany({
      where: { id, userId: auth.userId },
      data: { isActive: false },
    });
    if (result.count === 0) return notFoundError("Recurring payment");

    logger.info("Recurring payment cancelled", { id, userId: auth.userId });
    return successResponse({ cancelled: true });
  } catch (err) {
    return handleApiError(err, "PATCH /api/recurring/[id]");
  }
}));
