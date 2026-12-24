// SPDX-License-Identifier: MIT

import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  default: {
    webhook: {
      findFirst: vi.fn(),
    },
    webhookDelivery: {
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

vi.mock("@/lib/webhook-delivery-service", () => ({
  deliverWebhook: vi.fn(),
  persistDeliveryResult: vi.fn(),
  toWebhookPayload: vi.fn(),
}));

import { POST } from "@/app/api/webhooks/[id]/deliveries/[deliveryId]/redeliver/route";
import * as authSession from "@/lib/auth-session";
import * as csrf from "@/lib/csrf";
import prisma from "@/lib/prisma";
import * as deliveryService from "@/lib/webhook-delivery-service";

const MOCK_AUTH = {
  userId: "user_123",
  publicKey: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};

describe("API Route: POST /api/webhooks/[id]/deliveries/[deliveryId]/redeliver (#2238)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(csrf.verifyCsrf).mockReturnValue(null);
    vi.mocked(authSession.getAuthContext).mockResolvedValue(MOCK_AUTH);
  });

  it("enforces CSRF for session auth before hitting auth or database", async () => {
    vi.mocked(csrf.verifyCsrf).mockReturnValueOnce(
      NextResponse.json({ error: "CSRF validation failed" }, { status: 403 }),
    );

    const res = await POST(
      new Request("http://localhost/api/webhooks/wh_1/deliveries/del_1/redeliver", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "wh_1", deliveryId: "del_1" }) },
    );

    expect(res.status).toBe(403);
    expect(authSession.getAuthContext).not.toHaveBeenCalled();
    expect(prisma.webhook.findFirst).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(null);

    const res = await POST(
      new Request("http://localhost/api/webhooks/wh_1/deliveries/del_1/redeliver", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "wh_1", deliveryId: "del_1" }) },
    );

    expect(res.status).toBe(401);
  });

  it("returns 404 when the webhook is unknown or belongs to another account", async () => {
    vi.mocked(prisma.webhook.findFirst).mockResolvedValueOnce(null);

    const res = await POST(
      new Request("http://localhost/api/webhooks/wh_missing/deliveries/del_1/redeliver", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "wh_missing", deliveryId: "del_1" }) },
    );

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
    expect(body.error.message).toMatch(/webhook not found/i);
  });

  it("returns 404 when the delivery is unknown or belongs to another webhook", async () => {
    vi.mocked(prisma.webhook.findFirst).mockResolvedValueOnce({
      id: "wh_1",
      userId: "user_123",
      url: "https://merchant.example/hook",
      secret: "whsec_test",
      isActive: true,
    } as never);
    vi.mocked(prisma.webhookDelivery.findFirst).mockResolvedValueOnce(null);

    const res = await POST(
      new Request("http://localhost/api/webhooks/wh_1/deliveries/del_missing/redeliver", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "wh_1", deliveryId: "del_missing" }) },
    );

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
    expect(body.error.message).toMatch(/delivery not found/i);
  });

  it("creates a new delivery attempt on success", async () => {
    vi.mocked(prisma.webhook.findFirst).mockResolvedValueOnce({
      id: "wh_1",
      userId: "user_123",
      url: "https://merchant.example/hook",
      secret: "whsec_test",
      isActive: true,
    } as never);
    vi.mocked(prisma.webhookDelivery.findFirst).mockResolvedValueOnce({
      id: "del_1",
      webhookId: "wh_1",
      eventId: "evt_1",
      event: {
        id: "evt_1",
        event: "payment.completed",
        timestamp: new Date("2026-12-18T00:00:00.000Z"),
        data: JSON.stringify({ amount: "10.00" }),
      },
    } as never);
    vi.mocked(deliveryService.toWebhookPayload).mockReturnValueOnce({
      event: "payment.completed",
      timestamp: "2026-12-18T00:00:00.000Z",
      data: { amount: "10.00" },
    });
    vi.mocked(deliveryService.deliverWebhook).mockResolvedValueOnce({
      success: true,
      statusCode: 200,
      latencyMs: 42,
      attempts: 1,
      errorMessage: undefined,
    } as never);
    vi.mocked(deliveryService.persistDeliveryResult).mockResolvedValueOnce("del_2");

    const res = await POST(
      new Request("http://localhost/api/webhooks/wh_1/deliveries/del_1/redeliver", {
        method: "POST",
      }),
      { params: Promise.resolve({ id: "wh_1", deliveryId: "del_1" }) },
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({
      deliveryId: "del_2",
      priorDeliveryId: "del_1",
      status: "SUCCESS",
      responseCode: 200,
      latencyMs: 42,
      attempts: 1,
    });
    expect(deliveryService.deliverWebhook).toHaveBeenCalledWith(
      "https://merchant.example/hook",
      "whsec_test",
      expect.objectContaining({ event: "payment.completed" }),
    );
    expect(deliveryService.persistDeliveryResult).toHaveBeenCalledWith(
      "wh_1",
      "evt_1",
      expect.objectContaining({ success: true, statusCode: 200 }),
    );
  });
});
