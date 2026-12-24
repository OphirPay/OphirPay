// SPDX-License-Identifier: MIT

import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  default: {
    paymentRequest: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@/lib/csrf", () => ({
  verifyCsrf: vi.fn().mockReturnValue(null),
}));

vi.mock("@/lib/payment-request-lifecycle", () => ({
  expireDuePaymentRequests: vi.fn().mockResolvedValue(0),
  expireSinglePaymentRequest: vi.fn().mockResolvedValue(true),
  isPaymentRequestOverdue: vi.fn().mockReturnValue(false),
  transactionPaysRequest: vi.fn(),
  markPaymentRequestPaid: vi.fn(),
}));

import { POST } from "@/app/api/requests/[id]/paid/route";
import * as csrf from "@/lib/csrf";
import * as lifecycle from "@/lib/payment-request-lifecycle";
import prisma from "@/lib/prisma";

const VALID_TX_HASH = "a".repeat(64);
const PENDING_REQUEST = {
  id: "req_1",
  status: "PENDING",
  recipientAddress: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  amount: "10.0000000",
  assetCode: "XLM",
};

function makeContext(id = "req_1") {
  return { params: Promise.resolve({ id }) };
}

function makePostRequest(body: unknown) {
  return new Request("http://localhost/api/requests/req_1/paid", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("API Route: POST /api/requests/[id]/paid", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(csrf.verifyCsrf).mockReturnValue(null);
    vi.mocked(lifecycle.expireDuePaymentRequests).mockResolvedValue(0);
    vi.mocked(lifecycle.isPaymentRequestOverdue).mockReturnValue(false);
  });

  it("rejects requests when verifyCsrf returns an error response", async () => {
    vi.mocked(csrf.verifyCsrf).mockReturnValueOnce(
      NextResponse.json({ error: "CSRF token missing" }, { status: 403 }),
    );
    const res = await POST(makePostRequest({ transactionHash: VALID_TX_HASH }), makeContext());
    expect(res.status).toBe(403);
    expect(prisma.paymentRequest.findUnique).not.toHaveBeenCalled();
  });

  it("returns 400 when the transactionHash body is invalid", async () => {
    const res = await POST(makePostRequest({ transactionHash: "not-a-hash" }), makeContext());
    expect(res.status).toBe(400);
    expect(prisma.paymentRequest.findUnique).not.toHaveBeenCalled();
  });

  it("returns 404 when the payment request does not exist", async () => {
    vi.mocked(prisma.paymentRequest.findUnique).mockResolvedValueOnce(null);
    const res = await POST(makePostRequest({ transactionHash: VALID_TX_HASH }), makeContext("missing"));
    expect(res.status).toBe(404);
  });

  it("returns 400 when the payment request is not PENDING", async () => {
    vi.mocked(prisma.paymentRequest.findUnique).mockResolvedValueOnce({
      ...PENDING_REQUEST,
      status: "EXPIRED",
    } as never);
    const res = await POST(makePostRequest({ transactionHash: VALID_TX_HASH }), makeContext());
    expect(res.status).toBe(400);
    expect(lifecycle.transactionPaysRequest).not.toHaveBeenCalled();
  });

  it("returns 400 when transactionPaysRequest throws", async () => {
    vi.mocked(prisma.paymentRequest.findUnique).mockResolvedValueOnce(PENDING_REQUEST as never);
    vi.mocked(lifecycle.transactionPaysRequest).mockRejectedValueOnce(new Error("Horizon down"));

    const res = await POST(makePostRequest({ transactionHash: VALID_TX_HASH }), makeContext());
    expect(res.status).toBe(400);
  });

  it("returns 400 when transactionPaysRequest returns false", async () => {
    vi.mocked(prisma.paymentRequest.findUnique).mockResolvedValueOnce(PENDING_REQUEST as never);
    vi.mocked(lifecycle.transactionPaysRequest).mockResolvedValueOnce(false);

    const res = await POST(makePostRequest({ transactionHash: VALID_TX_HASH }), makeContext());
    expect(res.status).toBe(400);
    expect(lifecycle.markPaymentRequestPaid).not.toHaveBeenCalled();
  });

  it("returns 400 when markPaymentRequestPaid returns false (already updated)", async () => {
    vi.mocked(prisma.paymentRequest.findUnique).mockResolvedValueOnce(PENDING_REQUEST as never);
    vi.mocked(lifecycle.transactionPaysRequest).mockResolvedValueOnce(true);
    vi.mocked(lifecycle.markPaymentRequestPaid).mockResolvedValueOnce(false);

    const res = await POST(makePostRequest({ transactionHash: VALID_TX_HASH }), makeContext());
    expect(res.status).toBe(400);
  });

  it("returns 200 with { status: 'PAID' } on successful verification and update", async () => {
    vi.mocked(prisma.paymentRequest.findUnique).mockResolvedValueOnce(PENDING_REQUEST as never);
    vi.mocked(lifecycle.transactionPaysRequest).mockResolvedValueOnce(true);
    vi.mocked(lifecycle.markPaymentRequestPaid).mockResolvedValueOnce(true);

    const res = await POST(makePostRequest({ transactionHash: VALID_TX_HASH }), makeContext());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({ status: "PAID" });
    expect(lifecycle.markPaymentRequestPaid).toHaveBeenCalledWith("req_1", VALID_TX_HASH);
  });
});
