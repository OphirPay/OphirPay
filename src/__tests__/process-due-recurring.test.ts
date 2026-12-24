// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyCsrf: vi.fn(),
  getAuthContext: vi.fn(),
  claimDueRecurrences: vi.fn(),
  createRunPayment: vi.fn(),
  recurrenceFindUnique: vi.fn(),
}));

vi.mock("@/lib/csrf", () => ({ verifyCsrf: mocks.verifyCsrf }));
vi.mock("@/lib/auth-session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/metrics-middleware", () => ({
  withMetrics: (_name: string, fn: unknown) => fn,
}));
vi.mock("@/lib/request-logging", () => ({
  withRequestLogging: (fn: unknown) => fn,
  getCurrentRequestId: () => "test-req-id",
}));
vi.mock("@/lib/recurring-scheduler", () => ({
  claimDueRecurrences: mocks.claimDueRecurrences,
  createRunPayment: mocks.createRunPayment,
}));
vi.mock("@/lib/prisma", () => ({
  default: {
    recurrence: {
      findUnique: mocks.recurrenceFindUnique,
    },
  },
}));

import { POST } from "@/app/api/jobs/process-due-recurring/route";

describe("POST /api/jobs/process-due-recurring (#2223)", () => {
  const CRON_SECRET = "test-cron-secret";

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = CRON_SECRET;
    mocks.verifyCsrf.mockReturnValue(null);
    mocks.getAuthContext.mockResolvedValue({ userId: "user_1" });
  });

  it("counts a deleted recurrence as skipped rather than duplicate and returns skipped", async () => {
    mocks.claimDueRecurrences.mockResolvedValue([{ recurrenceId: "rec_deleted", runKey: "rk_1" }]);
    mocks.recurrenceFindUnique.mockResolvedValue(null);

    const req = new Request("https://ophirpay.vercel.app/api/jobs/process-due-recurring", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-cron-secret": CRON_SECRET,
      },
      body: JSON.stringify({}),
    });
    const res = await POST(req);
    const json = (await res.json()) as {
      data: { claimed: number; created: number; duplicates: number; skipped: number };
    };

    expect(res.status).toBe(200);
    expect(json.data).toEqual({
      claimed: 1,
      created: 0,
      duplicates: 0,
      skipped: 1,
    });
    expect(mocks.createRunPayment).not.toHaveBeenCalled();
  });
});
