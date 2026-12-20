// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockFindMany, mockRetryFindMany, mockRunSync } = vi.hoisted(() => ({
  mockFindMany: vi.fn(),
  mockRetryFindMany: vi.fn(),
  mockRunSync: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  default: {
    scheduledPayment: {
      findMany: mockFindMany,
      updateMany: vi.fn(),
      update: vi.fn(),
    },
    webhookDelivery: {
      findMany: mockRetryFindMany,
      update: vi.fn(),
    },
  },
}));

vi.mock("@/lib/stellar", () => ({
  submitPaymentFromSecret: vi.fn(),
  publicKeyFromSecret: vi.fn(() => "GBTESTOPERATORACCOUNTXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"),
}));

vi.mock("@/lib/payment-sync", () => ({
  runPaymentStatusSync: mockRunSync,
}));

import { GET } from "@/app/api/cron/route";

const CRON_SECRET = "test-cron-secret-0123456789";

const SYNC_SUMMARY = {
  id: "sync-1",
  trigger: "cron",
  status: "completed",
  scanned: 2,
  confirmed: 1,
  failed: 0,
  notFound: 1,
  errors: 0,
};

function cronRequest(): Request {
  return new Request("https://ophirpay.test/api/cron", {
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", CRON_SECRET);
  vi.stubEnv("SCHEDULED_PAYMENTS_SOURCE_SECRET", "SBTESTSECRETKEYFORSCHEDULEDPAYMENTSXXXXXXXXXXXXXXXXX");
  mockFindMany.mockResolvedValue([]);
  mockRetryFindMany.mockResolvedValue([]);
  mockRunSync.mockResolvedValue(SYNC_SUMMARY);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/cron payment sync", () => {
  it("runs the payment status sync and returns its summary", async () => {
    const response = await GET(cronRequest());

    expect(response.status).toBe(200);
    expect(mockRunSync).toHaveBeenCalledWith("cron");
    const body = await response.json();
    expect(body.data.paymentSync).toMatchObject({ id: "sync-1", confirmed: 1 });
  });

  it("skips the sync when PAYMENT_SYNC_ENABLED is false", async () => {
    vi.stubEnv("PAYMENT_SYNC_ENABLED", "false");

    const response = await GET(cronRequest());

    expect(response.status).toBe(200);
    expect(mockRunSync).not.toHaveBeenCalled();
    const body = await response.json();
    expect(body.data.paymentSync).toBeUndefined();
  });

  it("does not fail the run when the sync throws", async () => {
    mockRunSync.mockRejectedValue(new Error("horizon down"));

    const response = await GET(cronRequest());

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.paymentSync).toBeUndefined();
  });
});
