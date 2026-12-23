// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  default: {
    scheduledPayment: {
      findMany: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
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

vi.mock("@/lib/api-route", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-route")>();
  return {
    ...actual,
    withIdempotency: vi.fn(
      async (
        _req: Request,
        _opts: { userId: string; key: string },
        handler: () => Promise<Response>
      ) => handler()
    ),
  };
});

import { GET, POST } from "@/app/api/scheduled/route";
import * as authSession from "@/lib/auth-session";
import * as csrf from "@/lib/csrf";
import prisma from "@/lib/prisma";

const MOCK_AUTH = {
  userId: "user_123",
  publicKey: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};
const VALID_DEST = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

describe("API Routes: GET and POST /api/scheduled (issue #2234)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(csrf.verifyCsrf).mockReturnValue(null);
  });

  it("GET returns 401 when unauthenticated", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(null);
    const res = await GET(new Request("http://localhost/api/scheduled"));
    expect(res.status).toBe(401);
  });

  it("GET paginates and returns amounts as strings", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
    const scheduledAt = new Date(Date.now() + 3_600_000);
    vi.mocked(prisma.scheduledPayment.findMany).mockResolvedValueOnce([
      {
        id: "sched_1",
        userId: MOCK_AUTH.userId,
        amount: { toString: () => "125.5" },
        assetCode: "XLM",
        destAddress: VALID_DEST,
        scheduledAt,
      },
    ] as never);
    vi.mocked(prisma.scheduledPayment.count).mockResolvedValueOnce(1);

    const res = await GET(
      new Request("http://localhost/api/scheduled?page=2&limit=5")
    );
    expect(res.status).toBe(200);
    expect(prisma.scheduledPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: MOCK_AUTH.userId },
        skip: 5,
        take: 5,
      })
    );
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].amount).toBe("125.5");
    expect(typeof body.data[0].amount).toBe("string");
    expect(body.meta).toMatchObject({ page: 2, limit: 5, total: 1 });
  });

  it("POST returns 415 when Content-Type is not application/json", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
    const res = await POST(
      new Request("http://localhost/api/scheduled", {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "plain text",
      })
    );
    expect(res.status).toBe(415);
  });

  it("POST returns validation error (400) when scheduledAt is in the past", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const res = await POST(
      new Request("http://localhost/api/scheduled", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-past-1",
        },
        body: JSON.stringify({
          amount: 10,
          assetCode: "XLM",
          destAddress: VALID_DEST,
          scheduledAt: pastIso,
        }),
      })
    );
    expect(res.status).toBe(400);
    expect(prisma.scheduledPayment.create).not.toHaveBeenCalled();
  });

  it("POST creates a scheduled payment and returns 201 on valid input", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
    const futureIso = new Date(Date.now() + 3_600_000).toISOString();
    vi.mocked(prisma.scheduledPayment.create).mockResolvedValueOnce({
      id: "sched_new",
      userId: MOCK_AUTH.userId,
      amount: { toString: () => "42.5" },
      assetCode: "XLM",
      destAddress: VALID_DEST,
      scheduledAt: new Date(futureIso),
    } as never);

    const res = await POST(
      new Request("http://localhost/api/scheduled", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-create-1",
        },
        body: JSON.stringify({
          amount: 42.5,
          assetCode: "XLM",
          destAddress: VALID_DEST,
          scheduledAt: futureIso,
        }),
      })
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.id).toBe("sched_new");
    expect(body.data.amount).toBe("42.5");
  });
});
