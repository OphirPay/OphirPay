// SPDX-License-Identifier: MIT

/**
 * Settings API (issue #1957, #2326).
 *
 * GET reports the deployment-level Stellar/Soroban configuration. Updating
 * settings per user is not implemented yet, so POST deliberately returns
 * 501 Not Implemented instead of pretending to persist and echoing values
 * that would be ignored on the next GET.
 */

import {
  handleApiError,
  notImplementedError,
  successResponse,
} from "@/lib/api-response";
import { withMetrics } from "@/lib/metrics-middleware";
import { withRequestLogging } from "@/lib/request-logging";
import { SOROBAN_RPC_URL, STELLAR_NETWORK } from "@/lib/stellar";

export const GET = withMetrics(
  "GET /api/settings",
  withRequestLogging(async function GET() {
    try {
      return successResponse({
        rpcUrl: SOROBAN_RPC_URL,
        network: STELLAR_NETWORK,
        permittedSchemes: ["https", "wss"],
      });
    } catch (err) {
      return handleApiError(err, "GET /api/settings");
    }
  })
);

export const POST = withMetrics(
  "POST /api/settings",
  withRequestLogging(async function POST() {
    return notImplementedError(
      "Updating user settings is not implemented. Configure Stellar RPC via server environment variables."
    );
  })
);
