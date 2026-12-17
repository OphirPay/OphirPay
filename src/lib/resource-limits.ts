// SPDX-License-Identifier: MIT

import { isRetryableTransactionError } from "@/lib/api-key-limits";
import { conflictError } from "@/lib/api-response";
import {
  MAX_HOOKS_PER_USER,
  MAX_WEBHOOKS_PER_USER,
} from "@/lib/rate-limit";

const MAX_TRANSACTION_ATTEMPTS = 3;

/**
 * Run a serializable transaction, retrying transient serialization failures.
 *
 * A cap enforced as count-then-insert is only safe when both statements share
 * one Serializable transaction: two concurrent creates can otherwise both
 * observe a count below the limit and both insert. If Postgres detects the
 * write conflict it aborts the loser with P2034; retrying re-runs the count so
 * the loser observes the winner's row and hits the cap.
 */
export async function runSerializableTransaction<T>(
  run: () => Promise<T>
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      if (!isRetryableTransactionError(err) || attempt >= MAX_TRANSACTION_ATTEMPTS - 1) {
        throw err;
      }
    }
  }
}

export function webhookLimitError() {
  return conflictError(
    `Maximum of ${MAX_WEBHOOKS_PER_USER} webhooks reached. Delete an existing webhook before creating another.`
  );
}

export function hookLimitError() {
  return conflictError(
    `Maximum of ${MAX_HOOKS_PER_USER} notification hooks reached. Deactivate or delete an existing hook before creating another.`
  );
}
