// SPDX-License-Identifier: MIT
import { cacheDelete, invalidateCaches } from "@/lib/api-cache";
import { handleApiError, requireJsonContentType, successResponse, unauthorizedError } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth-session";
import { executeGovernanceProposal } from "@/lib/contract-advanced";
import { verifyCsrf } from "@/lib/csrf";
import { withMetrics } from "@/lib/metrics-middleware";
import { withRequestLogging } from "@/lib/request-logging";
import { executeProposalSchema,validateBody } from "@/lib/validation-schemas";

/**
 * POST /api/governance/execute
 * Execute a passed governance proposal on-chain.
 */
export const POST = withMetrics("POST /api/governance/execute", withRequestLogging(async function POST(request: Request) {
  try {
    const contentTypeError = requireJsonContentType(request);
    if (contentTypeError) return contentTypeError;

    const csrfError = verifyCsrf(request);
    if (csrfError) return csrfError;

    const auth = await getAuthContext(request);
    if (!auth?.publicKey) {
      return unauthorizedError(
        "Authentication required. Connect your wallet or provide an API key."
      );
    }

    const parsed = await validateBody(request, executeProposalSchema);
    if (!parsed.success) return parsed.response;
    const { proposalId } = parsed.data;

    const result = await executeGovernanceProposal(auth.publicKey, proposalId);

    if (!result.success) {
      return Response.json(
        { success: false, error: { code: "CONTRACT_ERROR", message: result.error } },
        { status: 400 }
      );
    }

    cacheDelete("gov:proposal_count");
    cacheDelete(`gov:proposal:${proposalId}`);

    // Executing a proposal can change fee configuration and always moves
    // contract state, so the cached read-only views of both are now stale
    // (#741). The audit ledger gains an entry from the state change too.
    await invalidateCaches([
      { scope: "fee-config" },
      { scope: "stats" },
      { scope: "audit-log" },
    ]);

    return successResponse({ executed: true, proposalId, txHash: result.txHash });
  } catch (error) {
    return handleApiError(error, "POST /api/governance/execute");
  }
}));
