// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyCsrf: vi.fn(),
  expireDuePaymentRequests: vi.fn(),
  expireSinglePaymentRequest: vi.fn(),
  markPaymentRequestPaid: vi.fn(),
  transactionPaysRequest: vi.fn(),
  findUnique: vi.fn(),
}));

vi.mock("@/lib/csrf", () => ({ verifyCsrf: mocks.verifyCsrf }));
vi.mock("@/lib/metrics-middleware", () => ({
  withMetrics: (_name: string, fn: unknown) => fn,
}));
vi.mock("@/lib/request-logging", () => ({
  withRequestLogging: (fn: unknown) => fn,
  getCurrentRequestId: () => "test-req-id",
}));
vi.mock("@/lib/payment-request-lifecycle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/payment-request-lifecycle")>();
  return {
    ...actual,
    expireDuePaymentRequests: mocks.expireDuePaymentRequests,
    expireSinglePaymentRequest: mocks.expireSinglePaymentRequest,
    markPaymentRequestPaid: mocks.markPaymentRequestPaid,
    transactionPaysRequest: mocks.transactionPaysRequest,
  };
});
vi.mock("@/lib/prisma", () => ({
  default: {
    paymentRequest: {
      findUnique: mocks.findUnique,
    },
  },
}));

import { POST } from "@/app/api/requests/[id]/paid/route";

describe("POST /api/requests/[id]/paid (#2225)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyCsrf.mockReturnValue(null);
    mocks.expireSinglePaymentRequest.mockResolvedValue(true);
  });

  it("rejects an overdue PENDING request without calling expireDuePaymentRequests", async () => {
    mocks.findUnique.mockResolvedValue({
      id: "req_overdue",
      status: "PENDING",
      dueDate: new Date(Date.now() - 60_000),
    });

    const req = new Request("https://ophirpay.vercel.app/api/requests/req_overdue/paid", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transactionHash: "a".repeat(64) }),
    });
    const res = await POST(req, { params: Promise.resolve({ id: "req_overdue" }) });

    expect(res.status).toBe(400);
    expect(mocks.expireDuePaymentRequests).not.toHaveBeenCalled();
    expect(mocks.expireSinglePaymentRequest).toHaveBeenCalledWith("req_overdue");
    expect(mocks.transactionPaysRequest).not.toHaveBeenCalled();
    expect(mocks.markPaymentRequestPaid).not.toHaveBeenCalled();
  });
});
