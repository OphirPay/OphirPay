// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyCsrf: vi.fn(),
  getAuthContext: vi.fn(),
  sendEmail: vi.fn(),
  expireDuePaymentRequests: vi.fn(),
  expireSinglePaymentRequest: vi.fn(),
  findFirst: vi.fn(),
  updateMany: vi.fn(),
}));

vi.mock("@/lib/csrf", () => ({ verifyCsrf: mocks.verifyCsrf }));
vi.mock("@/lib/auth-session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/email", () => ({ sendEmail: mocks.sendEmail }));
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
  };
});
vi.mock("@/lib/prisma", () => ({
  default: {
    paymentRequest: {
      findFirst: mocks.findFirst,
      updateMany: mocks.updateMany,
    },
  },
}));

import { buildReminderEmail, POST } from "@/app/api/requests/[id]/remind/route";

describe("buildReminderEmail (#2224)", () => {
  it("escapes <script> in description as well as amount and assetCode in HTML", () => {
    const email = buildReminderEmail(
      {
        id: "req_1",
        amount: { toString: () => "100<img src=x>" },
        assetCode: 'USDC" onclick="alert(1)',
        description: '<script>alert("xss")</script>Invoice & notes',
        recipientAddress: "GABC123",
      },
      "https://ophirpay.vercel.app",
    );

    expect(email.html).not.toContain("<script>");
    expect(email.html).not.toContain("<img");
    expect(email.html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;Invoice &amp; notes");
    expect(email.html).toContain("100&lt;img src=x&gt; USDC&quot; onclick=&quot;alert(1)");
    expect(email.subject).toContain("Reminder: payment of 100<img src=x>");
  });
});

describe("POST /api/requests/[id]/remind (#2225)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyCsrf.mockReturnValue(null);
    mocks.getAuthContext.mockResolvedValue({ userId: "user_1" });
    mocks.expireSinglePaymentRequest.mockResolvedValue(true);
  });

  it("rejects an overdue PENDING request without calling expireDuePaymentRequests", async () => {
    mocks.findFirst.mockResolvedValue({
      id: "req_overdue",
      userId: "user_1",
      status: "PENDING",
      dueDate: new Date(Date.now() - 60_000),
      recipientEmail: "payer@example.com",
      recipientAddress: "GABC123",
    });

    const req = new Request("https://ophirpay.vercel.app/api/requests/req_overdue/remind", {
      method: "POST",
    });
    const res = await POST(req, { params: Promise.resolve({ id: "req_overdue" }) });

    expect(res.status).toBe(400);
    expect(mocks.expireDuePaymentRequests).not.toHaveBeenCalled();
    expect(mocks.expireSinglePaymentRequest).toHaveBeenCalledWith("req_overdue");
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
});
