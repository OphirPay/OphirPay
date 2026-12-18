// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  default: {
    webhookDelivery: {
      findFirst: vi.fn(),
    },
  },
}));

vi.mock("@/lib/auth-session", () => ({
  getAuthContext: vi.fn(),
}));

import { GET } from "@/app/api/webhooks/[id]/deliveries/[deliveryId]/route";
import * as authSession from "@/lib/auth-session";
import prisma from "@/lib/prisma";

const MOCK_AUTH = {
  userId: "user_123",
  publicKey: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};

function makeContext(id = "wh_1", deliveryId = "del_1") {
  return { params: Promise.resolve({ id, deliveryId }) };
}

describe("API Route: GET /api/webhooks/[id]/deliveries/[deliveryId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(null);
    const res = await GET(
      new Request("http://localhost/api/webhooks/wh_1/deliveries/del_1"),
      makeContext(),
    );
    expect(res.status).toBe(401);
    expect(prisma.webhookDelivery.findFirst).not.toHaveBeenCalled();
  });

  it("returns 404 when the delivery does not exist or belongs to another user's webhook", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
    vi.mocked(prisma.webhookDelivery.findFirst).mockResolvedValueOnce(null);

    const res = await GET(
      new Request("http://localhost/api/webhooks/wh_other/deliveries/del_other"),
      makeContext("wh_other", "del_other"),
    );
    expect(res.status).toBe(404);
    expect(prisma.webhookDelivery.findFirst).toHaveBeenCalledWith({
      where: {
        id: "del_other",
        webhookId: "wh_other",
        webhook: { userId: "user_123" },
      },
    });
  });

  it("returns 200 with the delivery detail when owned by the caller", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
    const delivery = {
      id: "del_1",
      webhookId: "wh_1",
      eventType: "payment.completed",
      statusCode: 200,
    };
    vi.mocked(prisma.webhookDelivery.findFirst).mockResolvedValueOnce(delivery as never);

    const res = await GET(
      new Request("http://localhost/api/webhooks/wh_1/deliveries/del_1"),
      makeContext(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual(delivery);
  });
});
