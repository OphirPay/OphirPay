// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/payment-request-lifecycle", () => ({
  expireDuePaymentRequests: vi.fn(),
}));

import { GET } from "@/app/api/requests/expire/route";
import * as lifecycle from "@/lib/payment-request-lifecycle";

describe("API Route: GET /api/requests/expire", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns 503 when CRON_SECRET is unset", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const res = await GET(new Request("http://localhost/api/requests/expire"));
    expect(res.status).toBe(503);
    expect(lifecycle.expireDuePaymentRequests).not.toHaveBeenCalled();
  });

  it("returns 401 when the provided secret is missing or wrong", async () => {
    vi.stubEnv("CRON_SECRET", "top-secret-cron");

    const missing = await GET(new Request("http://localhost/api/requests/expire"));
    expect(missing.status).toBe(401);

    const wrong = await GET(
      new Request("http://localhost/api/requests/expire", {
        headers: { authorization: "Bearer wrong-secret" },
      }),
    );
    expect(wrong.status).toBe(401);
    expect(lifecycle.expireDuePaymentRequests).not.toHaveBeenCalled();
  });

  it("calls expireDuePaymentRequests and returns the expired count on valid secret", async () => {
    vi.stubEnv("CRON_SECRET", "top-secret-cron");
    vi.mocked(lifecycle.expireDuePaymentRequests).mockResolvedValueOnce(4);

    const res = await GET(
      new Request("http://localhost/api/requests/expire", {
        headers: { authorization: "Bearer top-secret-cron" },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({ expired: 4 });
    expect(lifecycle.expireDuePaymentRequests).toHaveBeenCalledTimes(1);
  });
});
