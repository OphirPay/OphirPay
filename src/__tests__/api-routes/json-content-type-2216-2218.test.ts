// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth-session", () => ({
  getAuthContext: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/csrf", () => ({
  verifyCsrf: vi.fn().mockReturnValue(null),
}));

vi.mock("@/lib/prisma", () => ({
  default: {},
}));

import { POST as postBatch } from "@/app/api/batches/route";
import { POST as postGovernanceExecute } from "@/app/api/governance/execute/route";
import { POST as postGovernanceProposal } from "@/app/api/governance/proposals/route";
import { POST as postGovernanceVote } from "@/app/api/governance/vote/route";
import { PATCH as patchHook } from "@/app/api/hooks/[id]/route";
import { POST as postHook } from "@/app/api/hooks/route";
import { POST as postMultisig } from "@/app/api/multisig/route";
import { POST as postMultisigApprove } from "@/app/api/multisig/approve/route";
import { POST as postMultisigExecute } from "@/app/api/multisig/execute/route";
import { POST as postMultisigPropose } from "@/app/api/multisig/propose/route";
import { POST as postPaymentCancel } from "@/app/api/payments/cancel/route";
import { POST as postPaymentRetry } from "@/app/api/payments/retry/route";
import { PATCH as patchRecurring } from "@/app/api/recurring/route";
import { POST as postRecurring } from "@/app/api/recurring/route";
import { PATCH as patchRefund } from "@/app/api/refunds/[id]/route";
import { POST as postRefund } from "@/app/api/refunds/route";
import { POST as postWebhook } from "@/app/api/webhooks/route";
import { POST as postWebhookReplay } from "@/app/api/webhooks/[id]/replay/route";
import { POST as postWebhookRequeue } from "@/app/api/webhooks/[id]/deliveries/requeue/route";
import { POST as postWebhookTest } from "@/app/api/webhooks/[id]/test/route";

describe("requireJsonContentType on webhook, payment, batch, refund, multisig and governance routes (#2216, #2217, #2218)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const cases: Array<{
    name: string;
    call: (contentType: string) => Promise<Response>;
  }> = [
    {
      name: "POST /api/webhooks",
      call: (ct) =>
        postWebhook(
          new Request("http://localhost/api/webhooks", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/webhooks/[id]/test",
      call: (ct) =>
        postWebhookTest(
          new Request("http://localhost/api/webhooks/wh_1/test", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
          { params: Promise.resolve({ id: "wh_1" }) },
        ),
    },
    {
      name: "POST /api/webhooks/[id]/replay",
      call: (ct) =>
        postWebhookReplay(
          new Request("http://localhost/api/webhooks/wh_1/replay", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
          { params: Promise.resolve({ id: "wh_1" }) },
        ),
    },
    {
      name: "POST /api/webhooks/[id]/deliveries/requeue",
      call: (ct) =>
        postWebhookRequeue(
          new Request("http://localhost/api/webhooks/wh_1/deliveries/requeue", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
          { params: Promise.resolve({ id: "wh_1" }) },
        ),
    },
    {
      name: "POST /api/hooks",
      call: (ct) =>
        postHook(
          new Request("http://localhost/api/hooks", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "PATCH /api/hooks/[id]",
      call: (ct) =>
        patchHook(
          new Request("http://localhost/api/hooks/hk_1", {
            method: "PATCH",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
          { params: Promise.resolve({ id: "hk_1" }) },
        ),
    },
    {
      name: "POST /api/batches",
      call: (ct) =>
        postBatch(
          new Request("http://localhost/api/batches", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/payments/cancel",
      call: (ct) =>
        postPaymentCancel(
          new Request("http://localhost/api/payments/cancel", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/payments/retry",
      call: (ct) =>
        postPaymentRetry(
          new Request("http://localhost/api/payments/retry", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/refunds",
      call: (ct) =>
        postRefund(
          new Request("http://localhost/api/refunds", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "PATCH /api/refunds/[id]",
      call: (ct) =>
        patchRefund(
          new Request("http://localhost/api/refunds/ref_1", {
            method: "PATCH",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
          { params: Promise.resolve({ id: "ref_1" }) },
        ),
    },
    {
      name: "POST /api/recurring",
      call: (ct) =>
        postRecurring(
          new Request("http://localhost/api/recurring", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "PATCH /api/recurring",
      call: (ct) =>
        patchRecurring(
          new Request("http://localhost/api/recurring", {
            method: "PATCH",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/multisig",
      call: (ct) =>
        postMultisig(
          new Request("http://localhost/api/multisig", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/multisig/approve",
      call: (ct) =>
        postMultisigApprove(
          new Request("http://localhost/api/multisig/approve", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/multisig/execute",
      call: (ct) =>
        postMultisigExecute(
          new Request("http://localhost/api/multisig/execute", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/multisig/propose",
      call: (ct) =>
        postMultisigPropose(
          new Request("http://localhost/api/multisig/propose", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/governance/execute",
      call: (ct) =>
        postGovernanceExecute(
          new Request("http://localhost/api/governance/execute", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/governance/proposals",
      call: (ct) =>
        postGovernanceProposal(
          new Request("http://localhost/api/governance/proposals", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/governance/vote",
      call: (ct) =>
        postGovernanceVote(
          new Request("http://localhost/api/governance/vote", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
  ];

  for (const c of cases) {
    it(`${c.name} returns 415 for Content-Type: text/plain and accepts application/json; charset=utf-8`, async () => {
      const rejected = await c.call("text/plain");
      expect(rejected.status).toBe(415);

      const allowed = await c.call("application/json; charset=utf-8");
      expect(allowed.status).not.toBe(415);
    });
  }
});
