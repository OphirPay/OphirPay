// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  default: {
    webhook: {
      findFirst: vi.fn(),
    },
  },
}));

vi.mock("@/lib/auth-session", () => ({
  getAuthContext: vi.fn(),
}));

import { GET } from "@/app/api/webhooks/[id]/route";
import * as authSession from "@/lib/auth-session";
import prisma from "@/lib/prisma";

const MOCK_AUTH = {
  userId: "user_123",
  publicKey: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};

describe("GET /api/webhooks/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(null);

    const res = await GET(new Request("http://localhost/api/webhooks/wh_1"), {
      params: Promise.resolve({ id: "wh_1" }),
    });

    expect(res.status).toBe(401);
  });

  it("returns not found when webhook belongs to another user or does not exist", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
    vi.mocked(prisma.webhook.findFirst).mockResolvedValueOnce(null);

    const res = await GET(new Request("http://localhost/api/webhooks/wh_foreign"), {
      params: Promise.resolve({ id: "wh_foreign" }),
    });

    expect(res.status).toBe(404);
    expect(prisma.webhook.findFirst).toHaveBeenCalledWith({
      where: { id: "wh_foreign", userId: MOCK_AUTH.userId },
    });
    const json = await res.json();
    expect(json.error.code).toBe("NOT_FOUND");
    expect(json.error.message).toContain("Webhook not found");
  });

  it("redacts secret and returns hasSecret", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
    vi.mocked(prisma.webhook.findFirst).mockResolvedValueOnce({
      id: "wh_1",
      userId: MOCK_AUTH.userId,
      url: "https://example.com/hook",
      events: ["payment.completed"],
      secret: "whsec_super_secret_value",
      active: true,
    } as never);

    const res = await GET(new Request("http://localhost/api/webhooks/wh_1"), {
      params: Promise.resolve({ id: "wh_1" }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).not.toHaveProperty("secret");
    expect(json.data.hasSecret).toBe(true);
    expect(json.data.id).toBe("wh_1");
    expect(JSON.stringify(json)).not.toContain("whsec_super_secret_value");
  });
});
