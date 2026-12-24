// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  default: {
    recurrence: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@/lib/recurring-scheduler", () => ({
  claimDueRecurrences: vi.fn(),
  createRunPayment: vi.fn(),
}));

import { POST } from "@/app/api/jobs/process-due-recurring/route";
import prisma from "@/lib/prisma";
import * as scheduler from "@/lib/recurring-scheduler";

const CRON_SECRET = "test-cron-secret";

function makeRequest(body: unknown = {}, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/jobs/process-due-recurring", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-cron-secret": CRON_SECRET,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/jobs/process-due-recurring", () => {
  const originalCronSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = CRON_SECRET;
  });

  afterEach(() => {
    if (originalCronSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = originalCronSecret;
    }
  });

  it("returns 401 when unauthenticated", async () => {
    const res = await POST(makeRequest({}, { "x-cron-secret": "" }));

    expect(res.status).toBe(401);
    expect(scheduler.claimDueRecurrences).not.toHaveBeenCalled();
  });

  it("counts created vs duplicate runs", async () => {
    vi.mocked(scheduler.claimDueRecurrences).mockResolvedValueOnce([
      { id: "run_1", recurrenceId: "rec_1", scheduledFor: new Date() },
      { id: "run_2", recurrenceId: "rec_2", scheduledFor: new Date() },
    ] as never);

    vi.mocked(prisma.recurrence.findUnique).mockResolvedValue({
      userId: "user_123",
      amount: { toString: () => "10.00" },
      assetCode: "XLM",
      assetIssuer: null,
      destAddress: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
      description: "Monthly",
    } as never);

    vi.mocked(scheduler.createRunPayment)
      .mockResolvedValueOnce("created")
      .mockResolvedValueOnce("duplicate");

    const res = await POST(makeRequest({ limit: 10 }));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toEqual({ claimed: 2, created: 1, duplicates: 1, skipped: 0 });
    expect(scheduler.claimDueRecurrences).toHaveBeenCalledWith(expect.any(Date), 10);
  });

  it("counts a recurrence deleted mid-run as skipped without creating a payment", async () => {
    vi.mocked(scheduler.claimDueRecurrences).mockResolvedValueOnce([
      { id: "run_missing", recurrenceId: "rec_deleted", scheduledFor: new Date() },
    ] as never);
    vi.mocked(prisma.recurrence.findUnique).mockResolvedValueOnce(null);

    const res = await POST(makeRequest({}));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toEqual({ claimed: 1, created: 0, duplicates: 0, skipped: 1 });
    expect(scheduler.createRunPayment).not.toHaveBeenCalled();
  });

  it("returns 400 when limit is invalid", async () => {
    for (const badLimit of [-5, 0, 1.5, "10"]) {
      const res = await POST(makeRequest({ limit: badLimit }));

      expect(res.status).toBe(400);
      expect(scheduler.claimDueRecurrences).not.toHaveBeenCalled();
    }
  });
});
