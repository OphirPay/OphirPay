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

import { POST as postAuthSession } from "@/app/api/auth/session/route";
import { POST as postEscrows } from "@/app/api/escrows/route";
import { POST as postFeeConfig } from "@/app/api/fee-config/route";
import { PATCH as patchKeys,POST as postKeys } from "@/app/api/keys/route";
import { POST as postRbac } from "@/app/api/rbac/route";
import { POST as postRequestPaid } from "@/app/api/requests/[id]/paid/route";
import { POST as postRequests } from "@/app/api/requests/route";
import { POST as postStreams } from "@/app/api/streams/route";

describe("requireJsonContentType on JSON mutation routes (#2219, #2220)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const cases: Array<{
    name: string;
    call: (contentType: string) => Promise<Response>;
  }> = [
    {
      name: "POST /api/escrows",
      call: (ct) =>
        postEscrows(
          new Request("http://localhost/api/escrows", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/streams",
      call: (ct) =>
        postStreams(
          new Request("http://localhost/api/streams", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/requests",
      call: (ct) =>
        postRequests(
          new Request("http://localhost/api/requests", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/requests/[id]/paid",
      call: (ct) =>
        postRequestPaid(
          new Request("http://localhost/api/requests/req_1/paid", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
          { params: Promise.resolve({ id: "req_1" }) },
        ),
    },
    {
      name: "POST /api/keys",
      call: (ct) =>
        postKeys(
          new Request("http://localhost/api/keys", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "PATCH /api/keys",
      call: (ct) =>
        patchKeys(
          new Request("http://localhost/api/keys", {
            method: "PATCH",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/rbac",
      call: (ct) =>
        postRbac(
          new Request("http://localhost/api/rbac", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/fee-config",
      call: (ct) =>
        postFeeConfig(
          new Request("http://localhost/api/fee-config", {
            method: "POST",
            headers: { "Content-Type": ct },
            body: "{}",
          }),
        ),
    },
    {
      name: "POST /api/auth/session",
      call: (ct) =>
        postAuthSession(
          new Request("http://localhost/api/auth/session", {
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
