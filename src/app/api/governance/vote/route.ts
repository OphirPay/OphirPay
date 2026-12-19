// SPDX-License-Identifier: MIT
import { cacheDelete } from "@/lib/api-cache";
import { handleApiError,requireJsonContentType,successResponse, unauthorizedError } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth-session";
import { voteOnProposal } from "@/lib/contract-advanced";
import { verifyCsrf } from "@/lib/csrf";
import { withMetrics } from "@/lib/metrics-middleware";
import prisma from "@/lib/prisma";
import { withRequestLogging } from "@/lib/request-logging";
import { validateBody, voteOnProposalSchema } from "@/lib/validation-schemas";

/** Invalidate the cached proposal reads so a refetch shows the fresh vote. */
function invalidateProposalCache(proposalId: number) {
  cacheDelete("gov:proposal_count");
  cacheDelete(`gov:proposal:${proposalId}`);
}

/**
 * POST /api/governance/vote — cast a vote on a proposal
 * Calls OphirPayContract.vote_on_proposal() on-chain.
 */
export const POST = withMetrics("POST /api/governance/vote", withRequestLogging(async function POST(request: Request) {
  try {
    const contentTypeError = requireJsonContentType(request);
    if (contentTypeError) return contentTypeError;

    const auth = await getAuthContext(request);
    if (!auth) {
      return unauthorizedError(
        "Authentication required. Connect your wallet or provide an API key."
      );
    }

    const csrfError = verifyCsrf(request);
    if (csrfError) return csrfError;

    const parsed = await validateBody(request, voteOnProposalSchema);
    if (!parsed.success) return parsed.response;
    const { voter, proposalId, support } = parsed.data;

    const result = await voteOnProposal(voter, proposalId, support);

    if (!result.success) {
      return Response.json(
        { success: false, error: { code: "CONTRACT_ERROR", message: result.error } },
        { status: 400 }
      );
    }

    // The contract emits a vote event but does not expose an enumerable vote
    // history read. Persist this app-submitted vote in the existing audit log
    // so proposal detail pages can show voter/support history. The on-chain
    // transaction remains authoritative if this best-effort mirror fails.
    await prisma.auditLog.create({
      data: {
        action: "governance:vote",
        actor: auth.userId,
        target: String(proposalId),
        details: { voter, support, txHash: result.txHash ?? null },
      },
    }).catch(() => undefined);

    invalidateProposalCache(proposalId);
    return successResponse({ voted: true, proposalId, txHash: result.txHash });
  } catch (err) {
    return handleApiError(err, "POST /api/governance/vote");
  }
}));
