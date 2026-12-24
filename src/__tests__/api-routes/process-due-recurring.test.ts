// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  claimDueRecurrences: vi.fn(),
  createRunPayment: vi.fn(),
  recurrenceFindUnique: vi.fn(),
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

import {
  MAX_RECURRING_SWEEP,
  POST,
} from "@/app/api/jobs/process-due-recurring/route";

function makeRequest(
  body?: unknown,
  headers: Record<string, string> = {},
): Request {
  return new Request("http://localhost/api/jobs/process-due-recurring", {
    method: "POST",
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined
      ? { body: typeof body === "string" ? body : JSON.stringify(body) }
      : {}),
  });
}

describe("POST /api/jobs/process-due-recurring (#2221, #2222)", () => {
  const originalCronSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = "test-cron-secret";
    mocks.claimDueRecurrences.mockResolvedValue([]);
  });

  afterEach(() => {
    if (originalCronSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = originalCronSecret;
    }
  });

  it("returns 503 when CRON_SECRET is not configured", async () => {
    delete process.env.CRON_SECRET;

    const res = await POST(makeRequest({}));
    expect(res.status).toBe(503);
    expect(mocks.claimDueRecurrences).not.toHaveBeenCalled();
  });

  it("returns 401 when cron secret is missing or invalid", async () => {
    const missing = await POST(makeRequest({}));
    expect(missing.status).toBe(401);

    const wrong = await POST(makeRequest({}, { "x-cron-secret": "wrong-secret" }));
    expect(wrong.status).toBe(401);

    const sessionCookieOnly = await POST(
      makeRequest({}, { cookie: "ophirpay_session=some-user-jwt" }),
    );
    expect(sessionCookieOnly.status).toBe(401);
    expect(mocks.claimDueRecurrences).not.toHaveBeenCalled();
  });

  it("runs the sweep with default limit when authorized and limit is omitted", async () => {
    mocks.claimDueRecurrences.mockResolvedValueOnce([
      { id: "run-1", recurrenceId: "rec-1" },
    ]);
    mocks.recurrenceFindUnique.mockResolvedValueOnce({
      userId: "user-1",
      amount: BigInt(10),
      assetCode: "USDC",
      assetIssuer: "GISSUER",
      destAddress: "GDEST",
      description: "Weekly",
    });
    mocks.createRunPayment.mockResolvedValueOnce("created");

    const res = await POST(
      makeRequest({}, { authorization: "Bearer test-cron-secret" }),
    );
    const json = (await res.json()) as {
      success: boolean;
      data: { claimed: number; created: number; duplicates: number; skipped: number };
    };

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.data).toEqual({ claimed: 1, created: 1, duplicates: 0, skipped: 0 });
    expect(mocks.claimDueRecurrences).toHaveBeenCalledWith(expect.any(Date), undefined);
  });

  it("accepts a valid bounded limit up to MAX_RECURRING_SWEEP", async () => {
    const res = await POST(
      makeRequest({ limit: MAX_RECURRING_SWEEP }, { "x-cron-secret": "test-cron-secret" }),
    );
    expect(res.status).toBe(200);
    expect(mocks.claimDueRecurrences).toHaveBeenCalledWith(
      expect.any(Date),
      MAX_RECURRING_SWEEP,
    );
  });

  it("returns 400 when limit exceeds MAX_RECURRING_SWEEP or is invalid", async () => {
    const tooLarge = await POST(
      makeRequest({ limit: 100_000 }, { "x-cron-secret": "test-cron-secret" }),
    );
    expect(tooLarge.status).toBe(400);

    const zero = await POST(
      makeRequest({ limit: 0 }, { "x-cron-secret": "test-cron-secret" }),
    );
    expect(zero.status).toBe(400);

    const badJson = await POST(
      makeRequest("{not-json", { "x-cron-secret": "test-cron-secret" }),
    );
    expect(badJson.status).toBe(400);
    expect(mocks.claimDueRecurrences).not.toHaveBeenCalled();
  });
});
