// SPDX-License-Identifier: MIT

import { beforeEach,describe, expect, it, vi } from "vitest";

// Mock dependencies
vi.mock("@/lib/prisma", () => {
  const webhook = {
    findMany: vi.fn(),
    create: vi.fn(),
    count: vi.fn().mockResolvedValue(0),
    deleteMany: vi.fn(),
  };
  const notificationHook = {
    findMany: vi.fn(),
    create: vi.fn(),
    count: vi.fn().mockResolvedValue(0),
    updateMany: vi.fn(),
  };
  return {
    default: {
      webhook,
      notificationHook,
      $transaction: vi.fn(
        async (callback: (tx: { webhook: typeof webhook; notificationHook: typeof notificationHook }) => Promise<unknown>) =>
          callback({ webhook, notificationHook })
      ),
    },
  };
});

vi.mock("@/lib/auth-session", () => ({
  getAuthContext: vi.fn(),
}));

vi.mock("@/lib/csrf", () => ({
  verifyCsrf: vi.fn().mockReturnValue(null),
}));

vi.mock("@/lib/contracts", () => ({
  EMITTER_CONTRACT_ID: "CBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  CHAIN_READ_SOURCE: "GACNKEDGJYLLVQDXWYEEPB47Y3JEV5JNZ3RQANTJIVKKEOXX4NC4YWHU",
  fetchOnChainPayments: vi.fn(),
}));

import { GET as getEventsHistory } from "@/app/api/events/history/route";
import { GET as getEvents } from "@/app/api/events/route";
import { PATCH as patchHookById } from "@/app/api/hooks/[id]/route";
import { GET as getHooks, POST as postHooks } from "@/app/api/hooks/route";
import {
  DELETE as deleteWebhooks,
  GET as getWebhooks,
  POST as postWebhooks,
} from "@/app/api/webhooks/route";
import * as authSession from "@/lib/auth-session";
import * as contracts from "@/lib/contracts";
import * as csrf from "@/lib/csrf";
import { HOOK_PAGE_LIMIT } from "@/lib/hooks-pagination";
import prisma from "@/lib/prisma";
import { MAX_HOOKS_PER_USER, MAX_WEBHOOKS_PER_USER } from "@/lib/rate-limit";

function webhookPostRequest() {
  return new Request("http://localhost/api/webhooks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: "https://example.com/webhook",
      events: ["payment.created"],
    }),
  });
}

function hookPostRequest() {
  return new Request("http://localhost/api/hooks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      eventType: "payment.created",
      webhookUrl: "https://example.com/hook",
      onChainId: 10,
    }),
  });
}

const MOCK_AUTH = {
  userId: "user_123",
  publicKey: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};

describe("API Routes: Webhooks, Hooks & Events", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(csrf.verifyCsrf).mockReturnValue(null);
    vi.mocked(prisma.webhook.count).mockResolvedValue(0);
    vi.mocked(prisma.notificationHook.count).mockResolvedValue(0);
    vi.mocked(prisma.$transaction).mockImplementation((async (
      callback: (tx: {
        webhook: typeof prisma.webhook;
        notificationHook: typeof prisma.notificationHook;
      }) => Promise<unknown>
    ) =>
      callback({
        webhook: prisma.webhook,
        notificationHook: prisma.notificationHook,
      })) as unknown as typeof prisma.$transaction);
  });

  describe("/api/webhooks", () => {
    it("GET returns 401 when unauthenticated", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(null);
      const res = await getWebhooks(new Request("http://localhost/api/webhooks"));
      expect(res.status).toBe(401);
    });

    it("GET returns list of webhooks with masked secret", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      vi.mocked(prisma.webhook.findMany).mockResolvedValueOnce([
        {
          id: "wh_1",
          url: "https://example.com/wh",
          secret: "supersecret",
          events: "[]",
          isActive: true,
        },
      ] as never);

      const res = await getWebhooks(new Request("http://localhost/api/webhooks"));
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data).toHaveLength(1);
      expect(data.data[0].hasSecret).toBe(true);
      expect(data.data[0].secret).toBeUndefined();
    });

    it("POST returns 403 on CSRF failure", async () => {
      vi.mocked(csrf.verifyCsrf).mockReturnValueOnce(
        new Response(JSON.stringify({ success: false, error: { message: "CSRF token invalid" } }), {
          status: 403,
        })
      );
      const res = await postWebhooks(
        new Request("http://localhost/api/webhooks", { method: "POST", headers: { "Content-Type": "application/json" } })
      );
      expect(res.status).toBe(403);
    });

    it("POST returns 401 when unauthenticated", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(null);
      const res = await postWebhooks(
        new Request("http://localhost/api/webhooks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: "https://example.com/webhook", events: ["payment.created"] }),
        })
      );
      expect(res.status).toBe(401);
    });

    it("POST returns 400 when body fails schema validation", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      const res = await postWebhooks(
        new Request("http://localhost/api/webhooks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: "invalid-url", events: [] }),
        })
      );
      expect(res.status).toBe(400);
    });

    it("POST returns 400 when webhook URL is not safe (e.g. localhost)", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      const res = await postWebhooks(
        new Request("http://localhost/api/webhooks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: "https://localhost:3000/hook", events: ["payment.created"] }),
        })
      );
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error.message).toContain("public http(s) endpoint");
    });

    it("POST creates a webhook successfully", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      const mockCreated = {
        id: "wh_new",
        url: "https://example.com/webhook",
        events: '["payment.created"]',
        isActive: true,
      };
      vi.mocked(prisma.webhook.create).mockResolvedValueOnce(mockCreated as never);

      const res = await postWebhooks(
        new Request("http://localhost/api/webhooks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: "https://example.com/webhook", events: ["payment.created"] }),
        })
      );
      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.data.id).toBe("wh_new");
      expect(data.data.secret).toBeDefined();
    });

    it("POST returns 409 when the account is at the webhook cap", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      vi.mocked(prisma.webhook.count).mockResolvedValueOnce(MAX_WEBHOOKS_PER_USER);

      const res = await postWebhooks(webhookPostRequest());
      expect(res.status).toBe(409);
      const data = await res.json();
      expect(data.error.code).toBe("CONFLICT");
      expect(data.error.message).toContain(String(MAX_WEBHOOKS_PER_USER));
      expect(prisma.webhook.create).not.toHaveBeenCalled();
    });

    it("POST retries a serialization failure and re-counts before inserting", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      vi.mocked(prisma.webhook.create).mockResolvedValueOnce({
        id: "wh_retry",
        url: "https://example.com/webhook",
        events: '["payment.created"]',
        isActive: true,
        secret: "s",
        userId: MOCK_AUTH.userId,
      } as never);
      let attempts = 0;
      let countCalls = 0;
      const txMock = prisma.$transaction as unknown as {
        mockImplementation: (fn: (callback: (tx: unknown) => Promise<unknown>) => Promise<unknown>) => void;
      };
      txMock.mockImplementation(async (callback) => {
        attempts += 1;
        return callback({
          webhook: {
            count: async () => {
              countCalls += 1;
              if (attempts === 1) {
                throw Object.assign(new Error("serialization failure"), { code: "P2034" });
              }
              return 0;
            },
            create: prisma.webhook.create,
          },
        });
      });

      const res = await postWebhooks(webhookPostRequest());
      expect(res.status).toBe(201);
      expect(attempts).toBe(2);
      expect(countCalls).toBe(2);
      expect(prisma.webhook.create).toHaveBeenCalledTimes(1);
    });

    it("POST enforces the cap when two creates run concurrently", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValue(MOCK_AUTH);
      let stored = MAX_WEBHOOKS_PER_USER - 1;
      vi.mocked(prisma.webhook.create).mockResolvedValue({
        id: "wh_parallel",
        url: "https://example.com/webhook",
        events: '["payment.created"]',
        isActive: true,
        secret: "s",
        userId: MOCK_AUTH.userId,
      } as never);

      // Serialize the mocked transactions, mirroring Serializable isolation.
      let queue: Promise<unknown> = Promise.resolve();
      const txMock = prisma.$transaction as unknown as {
        mockImplementation: (fn: (callback: (tx: unknown) => Promise<unknown>) => Promise<unknown>) => void;
      };
      txMock.mockImplementation((callback) => {
        const run = queue.then(async () =>
          callback({
            webhook: {
              count: async () => stored,
              create: async (args: unknown) => {
                stored += 1;
                return (prisma.webhook.create as unknown as (a: unknown) => Promise<unknown>)(args);
              },
            },
          })
        );
        queue = run.catch(() => undefined);
        return run;
      });

      const [first, second] = await Promise.all([
        postWebhooks(webhookPostRequest()),
        postWebhooks(webhookPostRequest()),
      ]);
      const statuses = [first.status, second.status].sort();
      expect(statuses).toEqual([201, 409]);
      expect(stored).toBe(MAX_WEBHOOKS_PER_USER);
      expect(prisma.webhook.create).toHaveBeenCalledTimes(1);
    });

    it("DELETE returns 403 on CSRF failure", async () => {
      vi.mocked(csrf.verifyCsrf).mockReturnValueOnce(
        new Response(JSON.stringify({ success: false, error: { message: "CSRF token invalid" } }), {
          status: 403,
        })
      );
      const res = await deleteWebhooks(
        new Request("http://localhost/api/webhooks?id=wh_1", { method: "DELETE" })
      );
      expect(res.status).toBe(403);
    });

    it("DELETE returns 401 when unauthenticated", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(null);
      const res = await deleteWebhooks(
        new Request("http://localhost/api/webhooks?id=wh_1", { method: "DELETE" })
      );
      expect(res.status).toBe(401);
    });

    it("DELETE returns 400 when id param is missing", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      const res = await deleteWebhooks(
        new Request("http://localhost/api/webhooks", { method: "DELETE" })
      );
      expect(res.status).toBe(400);
    });

    it("DELETE returns 400 when webhook is not found", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      vi.mocked(prisma.webhook.deleteMany).mockResolvedValueOnce({ count: 0 });

      const res = await deleteWebhooks(
        new Request("http://localhost/api/webhooks?id=wh_none", { method: "DELETE" })
      );
      expect(res.status).toBe(400);
    });

    it("DELETE deletes webhook successfully", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      vi.mocked(prisma.webhook.deleteMany).mockResolvedValueOnce({ count: 1 });

      const res = await deleteWebhooks(
        new Request("http://localhost/api/webhooks?id=wh_1", { method: "DELETE" })
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.deleted).toBe(true);
    });
  });

  describe("/api/hooks", () => {
    it("GET returns 401 when unauthenticated", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(null);
      const res = await getHooks(new Request("http://localhost/api/hooks"));
      expect(res.status).toBe(401);
    });

    it("GET returns filtered active hooks list", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      vi.mocked(prisma.notificationHook.findMany).mockResolvedValueOnce([
        {
          id: "hk_1",
          eventType: "payment.created",
          webhookUrl: "https://example.com/wh",
          active: true,
        },
      ] as never);

      const res = await getHooks(
        new Request("http://localhost/api/hooks?event_type=payment.created")
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data).toHaveLength(1);
      // Below the cap → a complete list. (#742)
      expect(data.meta.truncated).toBe(false);
      expect(data.meta.limit).toBe(HOOK_PAGE_LIMIT);
    });

    it("GET flags truncation when the user has more hooks than the cap (#742)", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      // The route asks for limit + 1 rows precisely to detect this case.
      vi.mocked(prisma.notificationHook.findMany).mockResolvedValueOnce(
        Array.from({ length: HOOK_PAGE_LIMIT + 1 }, (_, i) => ({
          id: `hk_${i}`,
          eventType: "payment.created",
          webhookUrl: "https://example.com/wh",
          active: true,
        })) as never
      );

      const res = await getHooks(new Request("http://localhost/api/hooks"));
      expect(res.status).toBe(200);
      const data = await res.json();

      // Capped to the limit, with the overflow counted as a truncated result
      // rather than silently dropped.
      expect(data.data).toHaveLength(HOOK_PAGE_LIMIT);
      expect(data.meta.truncated).toBe(true);
      expect(vi.mocked(prisma.notificationHook.findMany)).toHaveBeenCalledWith(
        expect.objectContaining({ take: HOOK_PAGE_LIMIT + 1 })
      );
    });

    it("POST returns 403 on CSRF failure", async () => {
      vi.mocked(csrf.verifyCsrf).mockReturnValueOnce(
        new Response(JSON.stringify({ success: false, error: { message: "CSRF token invalid" } }), {
          status: 403,
        })
      );
      const res = await postHooks(new Request("http://localhost/api/hooks", { method: "POST", headers: { "Content-Type": "application/json" } }));
      expect(res.status).toBe(403);
    });

    it("POST returns 400 when webhook URL is unsafe", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      const res = await postHooks(
        new Request("http://localhost/api/hooks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            eventType: "payment.created",
            webhookUrl: "http://127.0.0.1/hook",
          }),
        })
      );
      expect(res.status).toBe(400);
    });

    it("POST creates notification hook successfully", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      vi.mocked(prisma.notificationHook.create).mockResolvedValueOnce({
        id: "hk_new",
        eventType: "payment.created",
        webhookUrl: "https://example.com/hook",
        onChainId: 10,
        userId: "user_123",
      } as never);

      const res = await postHooks(
        new Request("http://localhost/api/hooks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            eventType: "payment.created",
            webhookUrl: "https://example.com/hook",
            onChainId: 10,
          }),
        })
      );
      expect(res.status).toBe(201);
      const data = await res.json();
      expect(data.data.id).toBe("hk_new");
    });

    it("POST returns 409 when the account is at the hook cap", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      vi.mocked(prisma.notificationHook.count).mockResolvedValueOnce(MAX_HOOKS_PER_USER);

      const res = await postHooks(hookPostRequest());
      expect(res.status).toBe(409);
      const data = await res.json();
      expect(data.error.code).toBe("CONFLICT");
      expect(data.error.message).toContain(String(MAX_HOOKS_PER_USER));
      expect(prisma.notificationHook.create).not.toHaveBeenCalled();
    });

    it("POST enforces the hook cap when two creates run concurrently", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValue(MOCK_AUTH);
      let stored = MAX_HOOKS_PER_USER - 1;
      vi.mocked(prisma.notificationHook.create).mockResolvedValue({
        id: "hk_parallel",
        eventType: "payment.created",
        webhookUrl: "https://example.com/hook",
        onChainId: 10,
        userId: MOCK_AUTH.userId,
      } as never);

      let queue: Promise<unknown> = Promise.resolve();
      const txMock = prisma.$transaction as unknown as {
        mockImplementation: (fn: (callback: (tx: unknown) => Promise<unknown>) => Promise<unknown>) => void;
      };
      txMock.mockImplementation((callback) => {
        const run = queue.then(async () =>
          callback({
            notificationHook: {
              count: async () => stored,
              create: async (args: unknown) => {
                stored += 1;
                return (
                  prisma.notificationHook.create as unknown as (a: unknown) => Promise<unknown>
                )(args);
              },
            },
          })
        );
        queue = run.catch(() => undefined);
        return run;
      });

      const [first, second] = await Promise.all([
        postHooks(hookPostRequest()),
        postHooks(hookPostRequest()),
      ]);
      const statuses = [first.status, second.status].sort();
      expect(statuses).toEqual([201, 409]);
      expect(stored).toBe(MAX_HOOKS_PER_USER);
      expect(prisma.notificationHook.create).toHaveBeenCalledTimes(1);
    });
  });

  describe("PATCH /api/hooks/[id]", () => {
    it("returns 403 on CSRF failure", async () => {
      vi.mocked(csrf.verifyCsrf).mockReturnValueOnce(
        new Response(JSON.stringify({ success: false, error: { message: "CSRF token invalid" } }), {
          status: 403,
        })
      );
      const res = await patchHookById(
        new Request("http://localhost/api/hooks/hk_1", { method: "PATCH", headers: { "Content-Type": "application/json" } }),
        {
          params: Promise.resolve({ id: "hk_1" }),
        }
      );
      expect(res.status).toBe(403);
    });

    it("returns 401 when unauthenticated", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(null);
      const res = await patchHookById(
        new Request("http://localhost/api/hooks/hk_1", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ active: false }),
        }),
        { params: Promise.resolve({ id: "hk_1" }) }
      );
      expect(res.status).toBe(401);
    });

    it("returns 404 when hook is not found", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      vi.mocked(prisma.notificationHook.updateMany).mockResolvedValueOnce({ count: 0 });

      const res = await patchHookById(
        new Request("http://localhost/api/hooks/hk_none", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ active: false }),
        }),
        { params: Promise.resolve({ id: "hk_none" }) }
      );
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error.code).toBe("NOT_FOUND");
      expect(body.error.message).toBe("Hook not found");
    });

    it("updates hook status successfully", async () => {
      vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(MOCK_AUTH);
      vi.mocked(prisma.notificationHook.updateMany).mockResolvedValueOnce({ count: 1 });

      const res = await patchHookById(
        new Request("http://localhost/api/hooks/hk_1", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ active: false }),
        }),
        { params: Promise.resolve({ id: "hk_1" }) }
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.updated).toBe(true);
    });
  });

  describe("GET /api/events", () => {
    it("returns SSE response with event-stream content type", async () => {
      const res = await getEvents(new Request("http://localhost/api/events"));
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/event-stream");
      if (res.body) {
        await res.body.cancel();
      }
    });
  });

  describe("GET /api/events/history", () => {
    it("returns on-chain payment history list", async () => {
      vi.mocked(contracts.fetchOnChainPayments).mockResolvedValueOnce({
        payments: [
          {
            id: "1",
            payer: "G_PAYER",
            payee: "G_PAYEE",
            amountStroops: "10000000",
            txHash: "tx_123",
            timestamp: 1700000000,
            metadata: "test",
          },
        ],
        total: 1,
      } as never);

      const res = await getEventsHistory(
        new Request("http://localhost/api/events/history?limit=10")
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.data.events).toHaveLength(1);
      expect(data.data.events[0].id).toBe("evt_1");
    });

    it("returns 500 when fetchOnChainPayments throws", async () => {
      vi.mocked(contracts.fetchOnChainPayments).mockRejectedValueOnce(new Error("RPC failed"));

      const res = await getEventsHistory(new Request("http://localhost/api/events/history"));
      expect(res.status).toBe(500);
    });
  });
});
