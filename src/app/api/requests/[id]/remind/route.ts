// SPDX-License-Identifier: MIT
import {
  badRequestError,
  handleApiError,
  notFoundError,
  successResponse,
  unauthorizedError,
} from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth-session";
import { verifyCsrf } from "@/lib/csrf";
import { sendEmail } from "@/lib/email";
import { withMetrics } from "@/lib/metrics-middleware";
import {
  expireSinglePaymentRequest,
  isPaymentRequestOverdue,
} from "@/lib/payment-request-lifecycle";
import prisma from "@/lib/prisma";
import { withRequestLogging } from "@/lib/request-logging";
import { escapeHtml } from "@/lib/sanitize";

const REMINDER_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export function buildReminderEmail(
  paymentRequest: {
    id: string;
    amount: { toString(): string };
    assetCode: string;
    description: string | null;
    recipientAddress: string | null;
  },
  baseUrl: string = (
    process.env.NEXT_PUBLIC_APP_URL || "https://ophirpay.vercel.app"
  ).replace(/\/$/, ""),
): { subject: string; html: string; text: string } {
  const rawAmount = paymentRequest.amount.toString();
  const safeAmount = escapeHtml(rawAmount);
  const safeAssetCode = escapeHtml(paymentRequest.assetCode);
  const amountText = `${rawAmount} ${paymentRequest.assetCode}`;
  const amountHtml = `${safeAmount} ${safeAssetCode}`;
  const invoiceUrl = `${baseUrl}/pay/${encodeURIComponent(paymentRequest.recipientAddress || "")}?requestId=${encodeURIComponent(paymentRequest.id)}`;
  const descriptionHtml = paymentRequest.description
    ? `<p>${escapeHtml(paymentRequest.description)}</p>`
    : "";

  return {
    subject: `Reminder: payment of ${amountText} is due`,
    html: `<p>This is a reminder that a payment of <strong>${amountHtml}</strong> is due.</p>${descriptionHtml}<p><a href="${escapeHtml(invoiceUrl)}">View and pay this request</a></p>`,
    text: `This is a reminder that a payment of ${amountText} is due.${paymentRequest.description ? ` ${paymentRequest.description}` : ""} View and pay: ${invoiceUrl}`,
  };
}

export const POST = withMetrics(
  "POST /api/requests/[id]/remind",
  withRequestLogging(async function POST(
    request: Request,
    { params }: { params: Promise<{ id: string }> },
  ) {
    try {
      const csrfError = verifyCsrf(request);
      if (csrfError) return csrfError;
      const auth = await getAuthContext(request);
      if (!auth) {
        return unauthorizedError(
          "Authentication required. Connect your wallet or provide an API key.",
        );
      }

      const { id } = await params;
      const paymentRequest = await prisma.paymentRequest.findFirst({
        where: { id, userId: auth.userId },
      });
      if (!paymentRequest) return notFoundError("Payment request");
      if (isPaymentRequestOverdue(paymentRequest)) {
        await expireSinglePaymentRequest(paymentRequest.id);
        return badRequestError("Only outstanding requests can be reminded.");
      }
      if (paymentRequest.status !== "PENDING") {
        return badRequestError("Only outstanding requests can be reminded.");
      }
      if (!paymentRequest.recipientEmail) {
        return badRequestError("Add a payer email address before sending a reminder.");
      }
      if (!paymentRequest.recipientAddress) {
        return badRequestError("Add a recipient address before sending a reminder.");
      }

      const now = new Date();
      const cooldownEnd = new Date(now.getTime() - REMINDER_COOLDOWN_MS);
      const claimed = await prisma.paymentRequest.updateMany({
        where: {
          id,
          userId: auth.userId,
          status: "PENDING",
          OR: [{ lastReminderAt: null }, { lastReminderAt: { lte: cooldownEnd } }],
        },
        data: { lastReminderAt: now },
      });
      if (claimed.count === 0) {
        return badRequestError("A reminder was already sent within the last 24 hours.");
      }

      const email = buildReminderEmail(paymentRequest);
      try {
        await sendEmail({
          to: paymentRequest.recipientEmail,
          ...email,
        });
      } catch (error) {
        await prisma.paymentRequest.updateMany({
          where: { id, userId: auth.userId, lastReminderAt: now },
          data: { lastReminderAt: paymentRequest.lastReminderAt },
        });
        throw error;
      }
      return successResponse({ sent: true, sentAt: now.toISOString() });
    } catch (error) {
      return handleApiError(error, "POST /api/requests/[id]/remind");
    }
  }),
);
