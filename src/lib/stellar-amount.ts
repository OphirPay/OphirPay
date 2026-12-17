// SPDX-License-Identifier: MIT

export const STROOPS_PER_XLM = BigInt(10_000_000);

/** Stellar base reserve: 0.5 XLM per ledger entry, in stroops. */
export const BASE_RESERVE_STROOPS = BigInt(5_000_000);

/** An account always reserves its own entry plus the account's base entry. */
export const BASE_ACCOUNT_RESERVE_ENTRIES = BigInt(2);

function toSafeNonNegativeInt(value: number | string | bigint | null | undefined): bigint {
  if (value === null || value === undefined) return BigInt(0);
  if (typeof value === "bigint") return value > BigInt(0) ? value : BigInt(0);
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return BigInt(0);
  return BigInt(Math.floor(parsed));
}

/**
 * Minimum XLM balance a Stellar account must keep: (2 + subentries) × 0.5 XLM.
 * Trustlines, signers, data entries and offers each count as a subentry.
 */
export function minimumAccountReserveStroops(
  subentryCount: number | null | undefined = 0,
): bigint {
  return (
    BASE_ACCOUNT_RESERVE_ENTRIES + toSafeNonNegativeInt(subentryCount)
  ) * BASE_RESERVE_STROOPS;
}

/** Total transaction fee in stroops for a given number of operations. */
export function estimateTransactionFeeStroops(
  feePerOperationStroops: number | string | bigint | null | undefined,
  operations: number = 1,
): bigint {
  return (
    toSafeNonNegativeInt(feePerOperationStroops) *
    toSafeNonNegativeInt(operations || 1)
  );
}

export interface SpendableXlmParams {
  balance: string | number | bigint;
  subentryCount?: number | null;
  feePerOperationStroops?: number | string | bigint | null;
  operations?: number;
}

/**
 * XLM that can actually be sent without dropping the account below its
 * minimum reserve or failing to cover the transaction fee:
 * balance − (2 + subentries) × 0.5 XLM − fee. Clamped at zero.
 */
export function calculateSpendableXlmStroops({
  balance,
  subentryCount = 0,
  feePerOperationStroops = 100,
  operations = 1,
}: SpendableXlmParams): bigint {
  const balanceStroops =
    typeof balance === "bigint"
      ? balance
      : parseXlmAmount(String(balance));
  if (balanceStroops === null || balanceStroops < BigInt(0)) return BigInt(0);

  const reserve = minimumAccountReserveStroops(subentryCount);
  const fee = estimateTransactionFeeStroops(feePerOperationStroops, operations);
  const remaining = balanceStroops - reserve - fee;
  return remaining > BigInt(0) ? remaining : BigInt(0);
}

export interface SpendableBalanceCheck {
  sufficient: boolean;
  balanceStroops: bigint;
  amountStroops: bigint;
  feeStroops: bigint;
  reserveStroops: bigint;
  requiredStroops: bigint;
  spendableStroops: bigint;
  shortfallStroops: bigint;
}

/**
 * Check whether `amount + fee + reserve` fits in the balance and return the
 * full breakdown for user-facing errors. The reserve defaults to the minimum
 * for an account with no subentries (1 XLM).
 */
export function evaluateSpendableBalance(
  balanceStroops: bigint,
  amountStroops: bigint,
  feeStroops: bigint = BigInt(0),
  reserveStroops: bigint = minimumAccountReserveStroops()
): SpendableBalanceCheck {
  const requiredStroops = amountStroops + feeStroops + reserveStroops;
  const remaining = balanceStroops - feeStroops - reserveStroops;
  const spendableStroops = remaining > BigInt(0) ? remaining : BigInt(0);
  const shortfallStroops =
    requiredStroops > balanceStroops
      ? requiredStroops - balanceStroops
      : BigInt(0);
  return {
    sufficient: shortfallStroops === BigInt(0),
    balanceStroops,
    amountStroops,
    feeStroops,
    reserveStroops,
    requiredStroops,
    spendableStroops,
    shortfallStroops,
  };
}

export function parseXlmAmount(value: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{0,7}))?$/.exec(value.trim());
  if (!match) return null;
  return BigInt(match[1]) * STROOPS_PER_XLM +
    BigInt((match[2] ?? "").padEnd(7, "0") || "0");
}

/**
 * Format a stroop count as an exact, locale-independent XLM decimal string
 * (`"12500000"` → `"1.25"`, `"1"` → `"0.0000001"`).
 *
 * This is the inverse of {@link parseXlmAmount}: the output never uses
 * grouping, a unit suffix, scientific notation or rounding, so
 * `parseXlmAmount(formatXlmAmount(s)) === s` holds exactly for every
 * non-negative stroop count. Building the string from a `bigint` (never a
 * float) is what keeps that round-trip lossless for amounts above 2^53.
 */
export function formatXlmAmount(value: number | string | bigint): string {
  const stroops = BigInt(value);
  const negative = stroops < BigInt(0);
  const magnitude = negative ? -stroops : stroops;

  const whole = magnitude / STROOPS_PER_XLM;
  const fractional = (magnitude % STROOPS_PER_XLM)
    .toString()
    .padStart(7, "0")
    .replace(/0+$/, "");

  const body = fractional ? `${whole}.${fractional}` : `${whole}`;
  return negative ? `-${body}` : body;
}

/**
 * Format a stroop amount for display with thousands grouping and a unit
 * (`"1,234,567,890,123,456,789.00 XLM"`), keeping a minimum of two decimals.
 *
 * Delegates the exact decimal to {@link formatXlmAmount} so the two formatters
 * can never disagree about precision.
 */
export function formatXlmStroops(value: number | string | bigint): string {
  const amount = formatXlmAmount(value);
  const [whole, fractional = ""] = amount.split(".");
  return `${new Intl.NumberFormat().format(BigInt(whole))}.${fractional.padEnd(2, "0")} XLM`;
}
