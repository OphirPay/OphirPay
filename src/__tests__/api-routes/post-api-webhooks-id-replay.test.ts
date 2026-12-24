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

vi.mock("@/lib/csrf", () => ({
  verifyCsrf: vi.fn().mockReturnValue(null),
}));

vi.mock("@/lib/webhook-deliver", () => ({
  deliverWebhook: vi.fn(),
}));

vi.mock("@/lib/webhook-event-store", () => ({
  selectEventsForReplay: vi.fn(),
  recordWebhookDelivery: vi.fn(),
  toWebhookPayload: vi.fn(),
}));

import { POST } from "@/app/api/webhooks/[id]/replay/route";
import * as authSession from "@/lib/auth-session";
import * as csrf from "@/lib/csrf";
import prisma from "@/lib/prisma";
import * as webhookDeliver from "@/lib/webhook-deliver";
import * as eventStore from "@/lib/webhook-event-store";
import { REPLAY_MAX_COUNT, REPLAY_MAX_DAYS } from "@/lib/webhook-replay-config";

const MOCK_AUTH = {
  userId: "user_123",
  publicKey: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};

describe("API Route: POST /api/webhooks/[id]/replay (#2239)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(csrf.verifyCsrf).mockReturnValue(null);
    vi.mocked(authSession.getAuthContext).mockResolvedValue(MOCK_AUTH);
  });

  it("returns 400 when the webhook is unknown", async () => {
    vi.mocked(prisma.webhook.findFirst).mockResolvedValueOnce(null);

    const res = await POST(
      new Request("http://localhost/api/webhooks/wh_missing/replay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: "wh_missing" }) },
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.message).toMatch(/webhook not found/i);
  });

  it("rejects a replay range beyond REPLAY_MAX_DAYS with 400", async () => {
    vi.mocked(prisma.webhook.findFirst).mockResolvedValueOnce({
      id: "wh_1",
      userId: "user_123",
      url: "https://merchant.example/hook",
      secret: "whsec_test",
      isActive: true,
      events: JSON.stringify(["payment.completed"]),
    } as never);

    const tooOld = new Date(Date.now() - (REPLAY_MAX_DAYS + 2) * 24 * 60 * 60 * 1000).toISOString();
    const res = await POST(
      new Request("http://localhost/api/webhooks/wh_1/replay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ since: tooOld }),
      }),
      { params: Promise.resolve({ id: "wh_1" }) },
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.message).toMatch(/7 days/i);
    expect(eventStore.selectEventsForReplay).not.toHaveBeenCalled();
  });

  it("rejects a count above REPLAY_MAX_COUNT with 400", async () => {
    const res = await POST(
      new Request("http://localhost/api/webhooks/wh_1/replay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: REPLAY_MAX_COUNT + 1 }),
      }),
      { params: Promise.resolve({ id: "wh_1" }) },
    );

    expect(res.status).toBe(400);
    expect(prisma.webhook.findFirst).not.toHaveBeenCalled();
  });

  it("returns the replayBatchId and delivery counts on success", async () => {
    const since = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const until = new Date();
    vi.mocked(prisma.webhook.findFirst).mockResolvedValueOnce({
      id: "wh_1",
      userId: "user_123",
      url: "https://merchant.example/hook",
      secret: "whsec_test",
      isActive: true,
      events: JSON.stringify(["payment.completed"]),
    } as never);
    vi.mocked(eventStore.selectEventsForReplay).mockResolvedValueOnce({
      events: [
        {
          id: "evt_1",
          event: "payment.completed",
          timestamp: since,
          data: JSON.stringify({ amount: "10" }),
        },
      ],
      since,
      until,
      limit: 50,
    });
    vi.mocked(eventStore.toWebhookPayload).mockReturnValueOnce({
      event: "payment.completed",
      timestamp: since.toISOString(),
      data: { amount: "10" },
    });
    vi.mocked(webhookDeliver.deliverWebhook).mockResolvedValueOnce({
      success: true,
      statusCode: 200,
      latencyMs: 15,
      attempts: 1,
    } as never);
    vi.mocked(eventStore.recordWebhookDelivery).mockResolvedValueOnce("del_replay_1");

    const res = await POST(
      new Request("http://localhost/api/webhooks/wh_1/replay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ since: since.toISOString(), limit: 10 }),
      }),
      { params: Promise.resolve({ id: "wh_1" }) },
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.replayBatchId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(body.data.selected).toBe(1);
    expect(body.data.succeeded).toBe(1);
    expect(body.data.failed).toBe(0);
    expect(eventStore.recordWebhookDelivery).toHaveBeenCalledWith(
      "wh_1",
      "evt_1",
      "SUCCESS",
      expect.objectContaining({
        isReplay: true,
        replayBatchId: body.data.replayBatchId,
      }),
    );
  });
});
