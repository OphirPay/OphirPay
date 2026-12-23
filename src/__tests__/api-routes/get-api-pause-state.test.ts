// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth-session", () => ({
  getAuthContext: vi.fn(),
}));

vi.mock("@/lib/contracts", () => ({
  DEFAULT_CONTRACT_ID: "CDAVU2XJ7C2Y52GRJZKRG3HDI7AJ2K2FHAFH5FPDTSUQAV7XNBQNNVAN",
  CHAIN_READ_SOURCE: "GACNKEDGJYLLVQDXWYEEPB47Y3JEV5JNZ3RQANTJIVKKEOXX4NC4YWHU",
  simulateContractCall: vi.fn(),
}));

import { GET } from "@/app/api/pause-state/route";
import * as authSession from "@/lib/auth-session";
import * as contracts from "@/lib/contracts";

const MOCK_AUTH = {
  userId: "user_123",
  publicKey: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
};

describe("API Route: GET /api/pause-state (#2230)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(authSession.getAuthContext).mockResolvedValue(MOCK_AUTH);
  });

  it("returns 401 when unauthenticated", async () => {
    vi.mocked(authSession.getAuthContext).mockResolvedValueOnce(null);

    const res = await GET(new Request("http://localhost/api/pause-state"));
    expect(res.status).toBe(401);
  });

  it("returns unknown unavailable state when global simulation fails", async () => {
    vi.mocked(contracts.simulateContractCall).mockResolvedValueOnce({
      status: "SIMULATION_FAILED",
      error: "RPC unreachable",
    } as never);

    const res = await GET(new Request("http://localhost/api/pause-state"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data).toEqual({
      paused: "unknown",
      available: false,
      scopes: [],
      error: "RPC unreachable",
    });
  });

  it("returns paused: true with scopes when contract is paused", async () => {
    vi.mocked(contracts.simulateContractCall)
      .mockResolvedValueOnce({
        status: "SUCCESS",
        returnValue: true,
      } as never)
      .mockResolvedValueOnce({
        status: "SUCCESS",
        returnValue: [1, 3],
      } as never);

    const res = await GET(new Request("http://localhost/api/pause-state"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({
      paused: true,
      available: true,
      scopes: [1, 3],
    });
  });

  it("returns global pause state with empty scopes when scope read fails", async () => {
    vi.mocked(contracts.simulateContractCall)
      .mockResolvedValueOnce({
        status: "SUCCESS",
        returnValue: false,
      } as never)
      .mockRejectedValueOnce(new Error("scope read timeout"));

    const res = await GET(new Request("http://localhost/api/pause-state"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({
      paused: false,
      available: true,
      scopes: [],
    });
  });

  it("filters out non-integer and negative scope values", async () => {
    vi.mocked(contracts.simulateContractCall)
      .mockResolvedValueOnce({
        status: "SUCCESS",
        returnValue: true,
      } as never)
      .mockResolvedValueOnce({
        status: "SUCCESS",
        returnValue: [0, 1.5, -2, "not-a-number", 4],
      } as never);

    const res = await GET(new Request("http://localhost/api/pause-state"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({
      paused: true,
      available: true,
      scopes: [0, 4],
    });
  });
});
