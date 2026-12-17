// SPDX-License-Identifier: MIT
import { escapeHtml } from "@/lib/sanitize";

export interface ReminderEmailRequest {
  amount: { toString(): string } | string | number;
  assetCode: string;
  description?: string | null;
}

export function buildReminderEmail(
  paymentRequest: ReminderEmailRequest,
  invoiceUrl: string,
): { subject: string; html: string; text: string } {
  const rawAmount = `${paymentRequest.amount.toString()} ${paymentRequest.assetCode}`;
  const safeAmount = `${escapeHtml(paymentRequest.amount.toString())} ${escapeHtml(paymentRequest.assetCode)}`;
  const safeDescription = paymentRequest.description
    ? `<p>${escapeHtml(paymentRequest.description)}</p>`
    : "";
  const safeInvoiceUrl = escapeHtml(invoiceUrl);

  return {
    subject: `Reminder: payment of ${rawAmount} is due`,
    html: `<p>This is a reminder that a payment of <strong>${safeAmount}</strong> is due.</p>${safeDescription}<p><a href="${safeInvoiceUrl}">View and pay this request</a></p>`,
    text: `This is a reminder that a payment of ${rawAmount} is due.${paymentRequest.description ? ` ${paymentRequest.description}` : ""} View and pay: ${invoiceUrl}`,
  };
}
