"use client";
// SPDX-License-Identifier: MIT

import { useCallback, useRef, useState } from "react";

import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { formatAmount, shortenAddress } from "@/lib/utils";

interface BatchRecipient {
  address: string;
  amount: string;
}

interface BatchConfirmDialogProps {
  open: boolean;
  recipients: BatchRecipient[];
  totalAmount: number;
  estimatedFee: string;
  /** True while Soroban RPC simulates transaction execution to compute resource gas fees */
  isSimulating?: boolean;
  /**
   * Why the quoted fee is what it is (e.g. "p90 of recently charged fees ·
   * ledger 62% full (medium congestion)"). Comes from Horizon fee statistics
   * (issue #825); omitted when no recommendation was fetched.
   */
  feeBasis?: string;
  /** True when the quoted fee is cached/fallback rather than freshly fetched. */
  feeStale?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

const MAX_VISIBLE = 5;
/** How long the "Copied!" confirmation stays on screen, in ms. */
const COPIED_FEEDBACK_MS = 2000;

export function BatchConfirmDialog({
  open,
  recipients,
  totalAmount,
  estimatedFee,
  isSimulating = false,
  feeBasis,
  feeStale = false,
  onConfirm,
  onCancel,
}: BatchConfirmDialogProps) {
  const visibleRecipients = recipients.slice(0, MAX_VISIBLE);
  const remainingCount = recipients.length - MAX_VISIBLE;
  const feeXlm = formatAmount(parseFloat(estimatedFee) / 10000000, "XLM");

  // Which address was most recently copied, and for how long the pill is shown.
  // A single piece of state (rather than one per row) keeps the timer
  // bookkeeping to one ref and makes the last click win, which is what a user
  // copying several addresses in a row expects.
  const [copiedAddress, setCopiedAddress] = useState<string | null>(null);
  const [copiedFeedbackVisible, setCopiedFeedbackVisible] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const copyAddress = useCallback(async (address: string) => {
    clearTimeout(copiedTimer.current);

    // The Clipboard API is unavailable outside a secure context and can be
    // denied outright by the browser (permissions policy, Safari's user-gesture
    // rules). A raw rejection here would be an unhandled promise; surface it as
    // a quiet failure instead, per the issue's acceptance criteria.
    const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clipboard || typeof clipboard.writeText !== "function") {
      setCopiedFeedbackVisible(false);
      setCopiedAddress(null);
      setAnnouncement("Could not copy address: clipboard unavailable");
      return;
    }

    try {
      await clipboard.writeText(address);
    } catch {
      setCopiedFeedbackVisible(false);
      setCopiedAddress(null);
      setAnnouncement("Could not copy address: clipboard permission denied");
      return;
    }

    setCopiedAddress(address);
    setCopiedFeedbackVisible(true);
    setAnnouncement("Address copied to clipboard");
    copiedTimer.current = setTimeout(() => {
      setCopiedFeedbackVisible(false);
      setCopiedAddress(null);
      setAnnouncement("");
    }, COPIED_FEEDBACK_MS);
  }, []);

  return (
    <Modal open={open} onClose={onCancel} title="Confirm Batch Payment" size="md">
      <div className="space-y-4">
        {/* Summary */}
        <div className="rounded-lg bg-gray-50 dark:bg-gray-800/50 p-3 sm:p-4 space-y-2">
          <div className="flex justify-between text-sm">
            <span className="text-gray-500 dark:text-gray-400">Recipients</span>
            <span className="font-medium text-gray-900 dark:text-white">{recipients.length}</span>
          </div>
          <div className="flex justify-between text-sm">
            <span className="text-gray-500 dark:text-gray-400">Total Amount</span>
            <span className="font-semibold text-gray-900 dark:text-white">
              {formatAmount(totalAmount, "XLM")}
            </span>
          </div>
          <div className="flex justify-between items-center text-sm">
            <span className="text-gray-500 dark:text-gray-400">Estimated Fee</span>
            {isSimulating ? (
              <span
                data-testid="gas-simulation-spinner"
                className="inline-flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400"
              >
                <svg
                  className="h-3.5 w-3.5 animate-spin"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                </svg>
                <span>Estimating gas...</span>
              </span>
            ) : (
              <span
                data-testid="batch-estimated-fee"
                className="font-medium text-gray-900 dark:text-white"
              >
                {feeXlm}
              </span>
            )}
          </div>
          {feeBasis && (
            <p
              data-testid="batch-fee-basis"
              className="text-xs text-gray-500 dark:text-gray-400 pt-1"
            >
              {feeStale ? "⚠ " : ""}Fee based on {feeBasis}
              {feeStale ? " (may be stale)" : ""}
            </p>
          )}
        </div>

        {/* Recipient list */}
        <div>
          <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Recipients</h3>
          <div className="divide-y divide-gray-100 dark:divide-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
            {visibleRecipients.map((r, i) => (
              <div
                key={i}
                className="flex items-center justify-between px-3 py-2.5 sm:py-2 bg-white dark:bg-gray-900"
              >
                <span className="relative inline-flex items-center">
                  <button
                    type="button"
                    onClick={() => copyAddress(r.address)}
                    title="Copy address"
                    aria-label={`Copy recipient address ${i + 1}: ${r.address}`}
                    data-testid={`batch-recipient-address-${i}`}
                    className="text-xs font-mono text-gray-700 dark:text-gray-300 truncate rounded px-1 -mx-1 hover:bg-gray-100 dark:hover:bg-gray-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:focus-visible:ring-blue-400"
                  >
                    {shortenAddress(r.address, 8)}
                  </button>
                  {copiedFeedbackVisible && copiedAddress === r.address && (
                    <span
                      role="status"
                      data-testid={`batch-recipient-copied-${i}`}
                      className="ml-2 inline-flex items-center rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-medium text-green-800 dark:bg-green-900/40 dark:text-green-300"
                    >
                      Copied!
                    </span>
                  )}
                </span>
                <span className="text-xs font-mono font-semibold text-gray-900 dark:text-white ml-3">
                  {formatAmount(parseFloat(r.amount), "XLM")}
                </span>
              </div>
            ))}
          </div>
          {remainingCount > 0 && (
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-2 text-center">
              …and {remainingCount} more
            </p>
          )}
        </div>

        {/* Polite live region so screen readers hear the copy result without
            moving focus away from the address button. */}
        <div
          aria-live="polite"
          aria-atomic="true"
          className="sr-only"
          data-testid="batch-copy-announcement"
        >
          {announcement}
        </div>

        {/* Actions */}
        <div className="flex flex-col sm:flex-row justify-end gap-3 pt-2">
          <Button variant="outline" onClick={onCancel} className="w-full sm:w-auto min-h-[44px]">
            Back
          </Button>
          <Button
            variant="primary"
            onClick={onConfirm}
            disabled={isSimulating}
            data-testid="batch-confirm-send"
            className="w-full sm:w-auto min-h-[44px]"
          >
            {isSimulating ? "Simulating..." : "Confirm & Sign"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
