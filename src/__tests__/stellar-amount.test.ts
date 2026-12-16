// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";

import {
  evaluateSpendableBalance,
  formatXlmStroops,
  getSpendableBalance,
  MINIMUM_XLM_RESERVE_STROOPS,
  parseXlmAmount,
} from "@/lib/stellar-amount";

describe("XLM amount helpers", () => {
  it("parses decimal XLM amounts into exact stroops", () => {
    expect(parseXlmAmount("12.0000001")).toBe(BigInt(120_000_001));
    expect(parseXlmAmount("0.0000001")).toBe(BigInt(1));
    expect(parseXlmAmount("1.")).toBe(BigInt(10_000_000));
  });

  it("rejects unsupported precision and non-decimal forms", () => {
    expect(parseXlmAmount("1.00000001")).toBeNull();
    expect(parseXlmAmount("1e3")).toBeNull();
    expect(parseXlmAmount("-1")).toBeNull();
  });

  it("formats large amounts without converting through floating point", () => {
    expect(formatXlmStroops("12345678901234567890000000")).toBe("1,234,567,890,123,456,789.00 XLM");
    expect(formatXlmStroops(1)).toBe("0.0000001 XLM");
  });

  it("subtracts the reserve and fee from the spendable balance", () => {
    const balance = parseXlmAmount("100")!;
    expect(getSpendableBalance(balance, BigInt(100))).toBe(
      balance - BigInt(100) - MINIMUM_XLM_RESERVE_STROOPS
    );
    expect(getSpendableBalance(BigInt(5_000_000))).toBe(BigInt(0));
  });

  it("checks the exact amount + fee + reserve boundary", () => {
    const amount = parseXlmAmount("99")!;
    const fee = BigInt(100); // 100 stroops = 0.00001 XLM
    const exactBalance = amount + fee + MINIMUM_XLM_RESERVE_STROOPS;

    const exact = evaluateSpendableBalance(exactBalance, amount, fee);
    expect(exact.sufficient).toBe(true);
    expect(exact.shortfallStroops).toBe(BigInt(0));
    expect(exact.requiredStroops).toBe(exactBalance);

    const oneStroopShort = evaluateSpendableBalance(
      exactBalance - BigInt(1),
      amount,
      fee
    );
    expect(oneStroopShort.sufficient).toBe(false);
    expect(oneStroopShort.shortfallStroops).toBe(BigInt(1));
  });
});
