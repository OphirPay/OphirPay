"use client";
// SPDX-License-Identifier: MIT

import { MEMO_TEXT_MAX_BYTES, utf8ByteLength } from "@/lib/validation/stellar";

/**
 * Live character/UTF-8 byte counter for Stellar MEMO_TEXT inputs.
 *
 * Stellar caps text memos at 28 encoded bytes, not 28 characters: a handful of
 * accented letters or emoji can exceed the on-chain limit while looking short.
 * Showing the encoded size as the user types keeps that failure from surfacing
 * only when the transaction is assembled.
 */
export function MemoByteCounter({
  value,
  testId,
}: {
  value: string;
  testId?: string;
}) {
  const characters = Array.from(value).length;
  const bytes = utf8ByteLength(value);
  const remaining = MEMO_TEXT_MAX_BYTES - bytes;
  const overLimit = remaining < 0;
  const nearLimit = !overLimit && remaining <= 4;

  return (
    <div
      data-testid={testId}
      className={`mt-1 flex flex-wrap items-center gap-1.5 text-xs ${
        overLimit
          ? "text-red-600 dark:text-red-400"
          : nearLimit
          ? "text-amber-600 dark:text-amber-400"
          : "text-gray-500 dark:text-gray-400"
      }`}
    >
      <span className="font-mono">
        {`${characters} ${characters === 1 ? "char" : "chars"} · ${bytes}/${MEMO_TEXT_MAX_BYTES} bytes · ${
          overLimit
            ? `${Math.abs(remaining)} ${Math.abs(remaining) === 1 ? "byte" : "bytes"} over limit`
            : `${remaining} ${remaining === 1 ? "byte" : "bytes"} remaining`
        }`}
      </span>
      {overLimit ? (
        <span
          role="status"
          data-testid={testId ? `${testId}-badge` : undefined}
          className="inline-flex items-center rounded bg-red-100 px-1.5 py-0.5 font-medium text-red-700 dark:bg-red-950/40 dark:text-red-400"
        >
          Over limit
        </span>
      ) : nearLimit ? (
        <span
          role="status"
          data-testid={testId ? `${testId}-badge` : undefined}
          className="inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-700 dark:bg-amber-950/40 dark:text-amber-400"
        >
          Approaching limit
        </span>
      ) : null}
    </div>
  );
}
