// SPDX-License-Identifier: MIT
import { nativeToScVal } from "@stellar/stellar-sdk";

import { handleApiError, notFoundError, successResponse, unauthorizedError } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth-session";
import { CHAIN_READ_SOURCE,DEFAULT_CONTRACT_ID, simulateContractCall } from "@/lib/contracts";
import { withMetrics } from "@/lib/metrics-middleware";
import { withRequestLogging } from "@/lib/request-logging";
import { validateIdParam } from "@/lib/validate-params";

/**
 * GET /api/streams/[id] — single stream lookup
 * Reads from OphirPayContract on-chain.
 */
export const GET = withMetrics("GET /api/streams/[id]", withRequestLogging(async function GET(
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

    const parsed = await validateIdParam(params, "numeric");
    if (!parsed.success) {
      return notFoundError("Stream");
    }
    const streamId = Number(parsed.id);

    const result = await simulateContractCall(
      DEFAULT_CONTRACT_ID,
      "get_stream",
      CHAIN_READ_SOURCE,
      [nativeToScVal(streamId, { type: "u64" })]
    );

    if (result.status === "SIMULATION_FAILED" || !result.returnValue) {
      return notFoundError("Stream");
    }

    return successResponse(result.returnValue);
  } catch (err) {
    return handleApiError(err, "GET /api/streams/[id]");
  }
}));
