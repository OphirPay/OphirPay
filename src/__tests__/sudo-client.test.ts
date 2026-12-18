// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  authorizeAdminAction,
  SudoDeclinedError,
  SudoRequiredError,
} from "@/lib/sudo-client";

describe("sudo-client authorizeAdminAction (#2241)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns data on a 2xx first response without re-auth and sends CSRF token", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ token: "csrf-1" }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ success: true, data: { authorized: true, updated: 1 } }),
          { status: 200 },
        ),
      );

    const result = await authorizeAdminAction<{ authorized: boolean; updated: number }>(
      "/api/rbac",
      { role: "ADMIN" },
    );

    expect(result).toEqual({ authorized: true, updated: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const postInit = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect(new Headers(postInit.headers).get("x-csrf-token")).toBe("csrf-1");
  });

  it("throws SudoRequiredError on 403 SUDO_REQUIRED when signMessage is not provided", async () => {
    const details = {
      challenge: "chal-abc",
      message: "Sign me",
      expiresInSeconds: 120,
    };
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ token: "csrf-1" }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            error: {
              code: "SUDO_REQUIRED",
              message: "Step-up required",
              details,
            },
          }),
          { status: 403 },
        ),
      );

    await expect(
      authorizeAdminAction("/api/fee-config", { feeBps: 50 }),
    ).rejects.toThrowError(SudoRequiredError);
  });

  it("retries once with challenge and signature and sends CSRF token on both requests", async () => {
    const details = {
      challenge: "chal-xyz",
      message: "Sign sudo challenge",
      expiresInSeconds: 300,
    };
    const signMessage = vi.fn().mockResolvedValue("sig-deadbeef");
    const requestReauth = vi.fn().mockResolvedValue(true);

    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ token: "csrf-1" }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { code: "SUDO_REQUIRED", message: "Step-up", details },
          }),
          { status: 403 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ token: "csrf-2" }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: { authorized: true } }),
          { status: 200 },
        ),
      );

    const result = await authorizeAdminAction(
      "/api/rbac",
      { target: "GABC", role: "OPERATOR" },
      { signMessage, requestReauth },
    );

    expect(result).toEqual({ authorized: true });
    expect(requestReauth).toHaveBeenCalledWith(details);
    expect(signMessage).toHaveBeenCalledWith("Sign sudo challenge");
    expect(fetchMock).toHaveBeenCalledTimes(4);

    const firstPostInit = fetchMock.mock.calls[1]?.[1] as RequestInit;
    const secondPostInit = fetchMock.mock.calls[3]?.[1] as RequestInit;
    expect(new Headers(firstPostInit.headers).get("x-csrf-token")).toBe("csrf-1");
    expect(new Headers(secondPostInit.headers).get("x-csrf-token")).toBe("csrf-2");
    expect(JSON.parse(secondPostInit.body as string)).toEqual({
      target: "GABC",
      role: "OPERATOR",
      challenge: "chal-xyz",
      signature: "sig-deadbeef",
    });
  });

  it("throws SudoDeclinedError when requestReauth returns false", async () => {
    const details = {
      challenge: "chal-1",
      message: "Sign",
      expiresInSeconds: 60,
    };
    const signMessage = vi.fn();
    const requestReauth = vi.fn().mockResolvedValue(false);

    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: "csrf-1" }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { code: "SUDO_REQUIRED", details } }),
          { status: 403 },
        ),
      );

    await expect(
      authorizeAdminAction("/api/rbac", { role: "ADMIN" }, { signMessage, requestReauth }),
    ).rejects.toThrowError(SudoDeclinedError);
    expect(signMessage).not.toHaveBeenCalled();
  });

  it("throws error when retry fails or initial non-403 request fails, even if /api/csrf fails", async () => {
    // Initial non-403 failure with /api/csrf network failure
    fetchMock
      .mockRejectedValueOnce(new Error("csrf down"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "Forbidden" } }), { status: 403 }),
      );

    await expect(
      authorizeAdminAction("/api/rbac", { role: "ADMIN" }),
    ).rejects.toThrow("Forbidden");

    // Retry failure
    const details = { challenge: "c", message: "m", expiresInSeconds: 60 };
    fetchMock
      .mockResolvedValueOnce(new Response("bad", { status: 500 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: "SUDO_REQUIRED", details } }), {
          status: 403,
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: "csrf-2" }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "Invalid signature" } }), {
          status: 401,
        }),
      );

    await expect(
      authorizeAdminAction(
        "/api/rbac",
        { role: "ADMIN" },
        { signMessage: vi.fn().mockResolvedValue("bad-sig") },
      ),
    ).rejects.toThrow("Invalid signature");
  });

  it("handles non-JSON error responses and 2xx responses without a data envelope", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: "csrf-1" }), { status: 200 }))
      .mockResolvedValueOnce(new Response("not-json", { status: 502 }));

    await expect(
      authorizeAdminAction("/api/rbac", { role: "ADMIN" }),
    ).rejects.toThrow("Request failed with status 502");

    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: "csrf-2" }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ authorized: true }), { status: 200 }),
      );

    await expect(
      authorizeAdminAction("/api/rbac", { role: "ADMIN" }),
    ).resolves.toEqual({ authorized: true });
  });
});
