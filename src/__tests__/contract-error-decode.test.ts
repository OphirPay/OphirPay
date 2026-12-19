// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";

import { classifyContractError, ContractErrorType } from "@/lib/contracts";

describe("classifyContractError decoding", () => {
  it("shows the readable message for a known contract code", () => {
    const err = classifyContractError(new Error("HostError: Error(Contract, #4)"));
    expect(err.type).toBe(ContractErrorType.CONTRACT);
    expect(err.message).toBe("Unauthorized: caller does not have permission");
  });

  it("keeps the raw message for logs", () => {
    const err = classifyContractError(new Error("HostError: Error(Contract, #4)"));
    expect(err.raw).toBe("HostError: Error(Contract, #4)");
  });

  it("falls back to the current message for an unknown code", () => {
    const err = classifyContractError(new Error("HostError: Error(Contract, #9999)"));
    expect(err.message).toBe("Smart contract execution failed: HostError: Error(Contract, #9999)");
  });

  it("leaves non-contract errors alone", () => {
    const err = classifyContractError(new Error("network timeout fetching RPC"));
    expect(err.type).toBe(ContractErrorType.NETWORK);
    expect(err.message).toContain("Network error connecting to Soroban RPC");
  });
});
