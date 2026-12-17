// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";

import {
  calculateSpendableXlmStroops,
  estimateTransactionFeeStroops,
  formatXlmAmount,
  formatXlmStroops,
  minimumAccountReserveStroops,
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

  it("calculates the minimum reserve from subentries", () => {
    // Base account = 2 entries × 0.5 XLM = 1 XLM.
    expect(minimumAccountReserveStroops(0)).toBe(BigInt(10_000_000));
    expect(minimumAccountReserveStroops(3)).toBe(BigInt(25_000_000));
    expect(minimumAccountReserveStroops()).toBe(BigInt(10_000_000));
  });

  it("computes spendable XLM after reserve and per-operation fees", () => {
    const spendable = calculateSpendableXlmStroops({
      balance: "100.0000000",
      subentryCount: 0,
      feePerOperationStroops: 100,
      operations: 1,
    });
    expect(spendable).toBe(BigInt(989_999_900));
    expect(formatXlmAmount(spendable)).toBe("98.99999");

    const withSubentries = calculateSpendableXlmStroops({
      balance: "100",
      subentryCount: 3,
      feePerOperationStroops: "1000",
      operations: 2,
    });
    // 100 - (2 + 3) * 0.5 - 0.0002 = 97.4998
    expect(formatXlmAmount(withSubentries)).toBe("97.4998");
    expect(estimateTransactionFeeStroops(1000, 2)).toBe(BigInt(2000));
  });

  it("clamps spendable XLM at zero when the reserve and fee exceed the balance", () => {
    expect(
      calculateSpendableXlmStroops({
        balance: "1.0000000",
        subentryCount: 0,
        feePerOperationStroops: 100,
        operations: 1,
      })
    ).toBe(BigInt(0));
    expect(
      calculateSpendableXlmStroops({
        balance: "not-a-number",
        subentryCount: 0,
      })
    ).toBe(BigInt(0));
  });
});
