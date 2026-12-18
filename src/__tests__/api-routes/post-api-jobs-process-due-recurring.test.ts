// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  default: {
    recurrence: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@/lib/auth-session", () => ({
  getAuthContext: vi.fn(),
}));

vi.mock("@/lib/csrf", () => ({
  verifyCsrf: vi.fn().mockReturnValue(null),
}));

vi.mock("@/lib/recurring-scheduler", () => ({
  claimDueRecurrences: vi.fn(),
  createRunPayment: vi.fn(),
}));

import { POST } from "@/app/api/jobs/process-due-recurring/route";
import * as authSession from "@/lib/auth-session";
import * as csrf from "@/lib/csrf";
import prisma from "@/lib/prisma";
import * as scheduler from "@/lib/recurring-scheduler";

const MOCK_AUTH = {
  userId: "user_123",
  publicKey: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};

describe("POST /api/jobs/process-due-recurring", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(csrf.verifyCsrf).mockReturnValue(null);
  });

  it("returns 401 when unauthenticated", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(null);

    const res = await POST(
      new Request("http://localhost/api/jobs/process-due-recurring", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
    );

    expect(res.status).toBe(401);
  });

  it("counts created vs duplicate runs", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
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

    const res = await POST(
      new Request("http://localhost/api/jobs/process-due-recurring", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: 10 }),
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toEqual({ claimed: 2, created: 1, duplicates: 1 });
    expect(scheduler.claimDueRecurrences).toHaveBeenCalledWith(expect.any(Date), 10);
  });

  it("counts a recurrence deleted mid-run as a duplicate without creating a payment", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
    vi.mocked(scheduler.claimDueRecurrences).mockResolvedValueOnce([
      { id: "run_missing", recurrenceId: "rec_deleted", scheduledFor: new Date() },
    ] as never);
    vi.mocked(prisma.recurrence.findUnique).mockResolvedValueOnce(null);

    const res = await POST(
      new Request("http://localhost/api/jobs/process-due-recurring", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toEqual({ claimed: 1, created: 0, duplicates: 1 });
    expect(scheduler.createRunPayment).not.toHaveBeenCalled();
  });

  it("falls back to default limit (undefined) when limit is invalid", async () => {
    for (const badLimit of [-5, 0, 1.5, "10"]) {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      vi.mocked(scheduler.claimDueRecurrences).mockResolvedValueOnce([]);

      const res = await POST(
        new Request("http://localhost/api/jobs/process-due-recurring", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ limit: badLimit }),
        }),
      );

      expect(res.status).toBe(200);
      expect(scheduler.claimDueRecurrences).toHaveBeenLastCalledWith(
        expect.any(Date),
        undefined,
      );
    }
  });
});
