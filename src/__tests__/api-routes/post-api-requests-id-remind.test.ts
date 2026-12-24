// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  default: {
    paymentRequest: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/auth-session", () => ({
  getAuthContext: vi.fn(),
}));

vi.mock("@/lib/csrf", () => ({
  verifyCsrf: vi.fn().mockReturnValue(null),
}));

vi.mock("@/lib/email", () => ({
  sendEmail: vi.fn(),
}));

vi.mock("@/lib/payment-request-lifecycle", () => ({
  expireDuePaymentRequests: vi.fn().mockResolvedValue(undefined),
  expireSinglePaymentRequest: vi.fn().mockResolvedValue(undefined),
  isPaymentRequestOverdue: vi.fn().mockReturnValue(false),
}));

import { POST } from "@/app/api/requests/[id]/remind/route";
import * as authSession from "@/lib/auth-session";
import * as csrf from "@/lib/csrf";
import * as email from "@/lib/email";
import prisma from "@/lib/prisma";

const MOCK_AUTH = {
  userId: "user_123",
  publicKey: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};

const VALID_RECIPIENT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function makeRequest(id = "req_1") {
  return [
    new Request(`http://localhost/api/requests/${id}/remind`, {
      method: "POST",
    }),
    { params: Promise.resolve({ id }) },
  ] as const;
}

describe("API Route: POST /api/requests/[id]/remind (issue #2233)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(csrf.verifyCsrf).mockReturnValue(null);
  });

  it("returns 401 when unauthenticated", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(null);
    const [req, ctx] = makeRequest();
    const res = await POST(req, ctx);
    expect(res.status).toBe(401);
  });

  it("returns 404 when the payment request does not belong to the user", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
    vi.mocked(prisma.paymentRequest.findFirst).mockResolvedValueOnce(null);

    const [req, ctx] = makeRequest("req_foreign");
    const res = await POST(req, ctx);
    expect(res.status).toBe(404);
  });

  it("returns 400 when the payment request has no payer email", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
    vi.mocked(prisma.paymentRequest.findFirst).mockResolvedValueOnce({
      id: "req_1",
      userId: MOCK_AUTH.userId,
      status: "PENDING",
      recipientEmail: null,
      recipientAddress: VALID_RECIPIENT,
      amount: { toString: () => "50" },
      assetCode: "USDC",
      lastReminderAt: null,
    } as never);

    const [req, ctx] = makeRequest();
    const res = await POST(req, ctx);
    expect(res.status).toBe(400);
    expect(email.sendEmail).not.toHaveBeenCalled();
  });

  it("returns 400 when a reminder was already sent within the last 24 hours", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
    vi.mocked(prisma.paymentRequest.findFirst).mockResolvedValueOnce({
      id: "req_1",
      userId: MOCK_AUTH.userId,
      status: "PENDING",
      recipientEmail: "payer@example.com",
      recipientAddress: VALID_RECIPIENT,
      amount: { toString: () => "50" },
      assetCode: "USDC",
      lastReminderAt: new Date(Date.now() - 60_000),
    } as never);
    vi.mocked(prisma.paymentRequest.updateMany).mockResolvedValueOnce({ count: 0 });

    const [req, ctx] = makeRequest();
    const res = await POST(req, ctx);
    expect(res.status).toBe(400);
    expect(email.sendEmail).not.toHaveBeenCalled();
  });

  it("restores lastReminderAt when sendEmail fails", async () => {
    const previousReminderAt = new Date(Date.now() - 48 * 60 * 60 * 1000);
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
    vi.mocked(prisma.paymentRequest.findFirst).mockResolvedValueOnce({
      id: "req_1",
      userId: MOCK_AUTH.userId,
      status: "PENDING",
      recipientEmail: "payer@example.com",
      recipientAddress: VALID_RECIPIENT,
      amount: { toString: () => "50" },
      assetCode: "USDC",
      description: "Invoice #1",
      lastReminderAt: previousReminderAt,
    } as never);
    vi.mocked(prisma.paymentRequest.updateMany)
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    vi.mocked(email.sendEmail).mockRejectedValueOnce(new Error("SMTP down"));

    const [req, ctx] = makeRequest();
    const res = await POST(req, ctx);
    expect(res.status).toBe(500);

    expect(prisma.paymentRequest.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.paymentRequest.updateMany).toHaveBeenLastCalledWith({
      where: {
        id: "req_1",
        userId: MOCK_AUTH.userId,
        lastReminderAt: expect.any(Date),
      },
      data: { lastReminderAt: previousReminderAt },
    });
  });

  it("sends one email and returns sentAt on success", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
    vi.mocked(prisma.paymentRequest.findFirst).mockResolvedValueOnce({
      id: "req_1",
      userId: MOCK_AUTH.userId,
      status: "PENDING",
      recipientEmail: "payer@example.com",
      recipientAddress: VALID_RECIPIENT,
      amount: { toString: () => "50" },
      assetCode: "USDC",
      description: "Invoice #1",
      lastReminderAt: null,
    } as never);
    vi.mocked(prisma.paymentRequest.updateMany).mockResolvedValueOnce({ count: 1 });
    vi.mocked(email.sendEmail).mockResolvedValueOnce(undefined as never);

    const [req, ctx] = makeRequest();
    const res = await POST(req, ctx);
    expect(res.status).toBe(200);
    expect(email.sendEmail).toHaveBeenCalledTimes(1);

    const body = await res.json();
    expect(body.data.sent).toBe(true);
    expect(typeof body.data.sentAt).toBe("string");
    expect(Number.isNaN(Date.parse(body.data.sentAt))).toBe(false);
  });
});
