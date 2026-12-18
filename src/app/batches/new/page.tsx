"use client";
// SPDX-License-Identifier: MIT


import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";

import { MemoByteCounter } from "@/components/batch/MemoByteCounter";
import { AddressBookMultiSelect } from "@/components/batches/AddressBookMultiSelect";
import { CsvBatchImport, type CsvRecipientRow } from "@/components/CsvBatchImport";
import { CopyButton } from "@/components/ui/CopyButton";
import { useWallet } from "@/hooks/useMultiWallet";
import { usePageTitle } from "@/hooks/usePageTitle";
import type { AddressEntry } from "@/lib/address-book";
import { mergeAddressBookSelections } from "@/lib/address-book";
import { downloadCsvTemplate,parseRecipientsCsvToRows } from "@/lib/csv-import";
import { estimateBatchFee, estimateTransactionFee } from "@/lib/fee-estimator";
import { PAGE_TITLES } from "@/lib/page-titles";
import {
  resetPendingWork,
  setInFlightTransactions,
  setUnsavedDrafts,
} from "@/lib/session-lifecycle";
import {
  buildBatchPaymentTx,
  getStellarExplorerUrl,
  isValidStellarAddress,
  NETWORK_PASSPHRASE,
  submitSignedTx,
} from "@/lib/stellar";
import {
  evaluateSpendableBalance,
  formatXlmAmount,
  formatXlmStroops,
  parseXlmAmount,
} from "@/lib/stellar-amount";
import { formatAmount, shortenAddress } from "@/lib/utils";
import { validateMemo } from "@/lib/validation-helpers";
import { getWalletConnector } from "@/lib/wallets";

// The confirmation dialog is only rendered after the user hits "Send", so it is
// lazy-loaded to keep it out of the initial batch creation bundle.
const BatchConfirmDialog = dynamic(
  () =>
    import("@/components/BatchConfirmDialog").then(
      (mod) => mod.BatchConfirmDialog
    ),
  { ssr: false }
);
import Link from "next/link";

import type { BatchRecipientInput } from "@/lib/stellar";

// ── Types ─────────────────────────────────────────────────────

interface RecipientRow {
  id: number;
  address: string;
  amount: string;
  memo: string;
}

type EntryMode = "manual" | "csv";

type TxStep = "idle" | "building" | "signing" | "submitting" | "done";

interface TxResultItem {
  address: string;
  amount: string;
  status: "success" | "error";
  message?: string;
}

interface TxResult {
  type: "success" | "error";
  txHash?: string;
  message?: string;
  items?: TxResultItem[];
}

// ── Page ──────────────────────────────────────────────────────

let nextId = 0;

export default function NewBatchPage() {
  usePageTitle(PAGE_TITLES.NEW_BATCH);
  const { wallet } = useWallet();

  const [recipients, setRecipients] = useState<RecipientRow[]>([
    { id: nextId++, address: "", amount: "", memo: "" },
  ]);
  const [step, setStep] = useState<TxStep>("idle");
  const [result, setResult] = useState<TxResult | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  // Fee recommendation from Horizon fee statistics (issue #825). The quoted
  // batch fee uses the same per-operation value the builder will bake in, so
  // the confirmation matches what gets signed.
  const [feeRecommendation, setFeeRecommendation] = useState<{
    perOpFee: number;
    basis: string;
    stale: boolean;
  } | null>(null);

  useEffect(() => {
    estimateTransactionFee(1)
      .then((fee) =>
        setFeeRecommendation({
          perOpFee: Number(fee.recommendedFee) || 100,
          basis: fee.basis,
          stale: fee.stale,
        })
      )
      .catch(() => {});
  }, []);
  const [showConfirm, setShowConfirm] = useState(false);
  const [mode, setMode] = useState<EntryMode>("manual");
  const [csvValid, setCsvValid] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [csvError, setCsvError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Session-lifecycle reporting (issue #1379) ─────────────
  // Publish this page's unsaved drafts / in-flight transaction so the wallet
  // disconnect dialog can warn the user before throwing the work away.
  useEffect(() => {
    const draftCount = recipients.filter(
      (r) => r.address.trim() !== "" || r.amount.trim() !== ""
    ).length;
    setUnsavedDrafts(step === "done" ? 0 : draftCount);
  }, [recipients, step]);

  useEffect(() => {
    const inFlight =
      step === "building" || step === "signing" || step === "submitting";
    setInFlightTransactions(inFlight ? 1 : 0);
  }, [step]);

  useEffect(
    () => () => {
      resetPendingWork();
    },
    []
  );

  // ── CSV import wiring ────────────────────────────────────

  const handleCsvRows = useCallback((validRows: CsvRecipientRow[]) => {
    setRecipients(
      validRows.map((r) => ({
        id: nextId++,
        address: r.address,
        amount: r.amount,
        memo: r.memo ?? "",
      }))
    );
  }, []);

  const handleCsvValidity = useCallback((valid: boolean) => {
    setCsvValid(valid);
  }, []);

  // ── CSV dropzone (legacy quick-import entry point) ──────────
  // Parses with the same shared parser as the CSV tab and feeds the send
  // flow through the exact same `handleCsvRows` path.
  const handleCsvFile = useCallback(async (file: File) => {
    try {
      const { rows, fileErrors } = await parseRecipientsCsvToRows(file, {
        selfAddress: wallet.publicKey ?? null,
      });
      if (fileErrors.length > 0) {
        setCsvError(fileErrors.join("\n"));
        setCsvValid(false);
        handleCsvValidity(false);
        return;
      }
      const invalidCount = rows.filter((r) => Object.keys(r.errors).length > 0).length;
      const validRows: CsvRecipientRow[] = rows
        .filter((r) => Object.keys(r.errors).length === 0)
        .map((r) => ({
          address: r.values.address,
          amount: r.values.amount,
          memo: r.values.memo || undefined,
        }));
      // A dropped file replaces the manual list only when it parses cleanly.
      if (invalidCount === 0 && validRows.length > 0) {
        setCsvError(null);
        setCsvValid(true);
        handleCsvValidity(true);
        handleCsvRows(validRows);
        setMode("csv");
      } else {
        setCsvError(
          `${invalidCount} row(s) contain errors — fix the CSV and re-upload, or use the Upload CSV tab for a detailed preview.`
        );
        setCsvValid(false);
        handleCsvValidity(false);
      }
    } catch {
      setCsvError("Could not read the CSV file. Please check the format.");
      setCsvValid(false);
      handleCsvValidity(false);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }, [handleCsvRows, handleCsvValidity, wallet.publicKey]);

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsDragging(false);
      const file = e.dataTransfer.files?.[0];
      if (file) handleCsvFile(file);
    },
    [handleCsvFile]
  );

  const handleDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback(() => {
    setIsDragging(false);
  }, []);

  // Switching modes remounts CsvBatchImport (its parsed state is reset), so
  // always start CSV mode with the submit button disabled until a file is
  // parsed and validated again.
  const switchMode = (next: EntryMode) => {
    setMode(next);
    if (next === "csv") setCsvValid(false);
  };

  const handleDownloadTemplate = () => {
    downloadCsvTemplate();
  };

  // ── Recipient management ──────────────────────────────────

  const addRecipient = () => {
    if (recipients.length >= 50) return;
    setRecipients([
      ...recipients,
      { id: nextId++, address: "", amount: "", memo: "" },
    ]);
  };

  const removeRecipient = (id: number) => {
    if (recipients.length <= 1) return;
    setRecipients(recipients.filter((r) => r.id !== id));
  };

  const addFromAddressBook = (entries: AddressEntry[], defaultAmount: string) => {
    setRecipients((prev) => {
      // Merge without duplicating manually added or CSV rows.
      const toAdd = mergeAddressBookSelections(
        entries,
        prev.map((r) => r.address)
      );
      const room = 50 - prev.length;
      const added = toAdd.slice(0, room).map((e) => ({
        id: nextId++,
        address: e.publicKey,
        amount: defaultAmount,
        memo: e.memo ?? "",
      }));
      return [...prev, ...added];
    });
  };

  const updateRecipient = (
    id: number,
    field: keyof RecipientRow,
    value: string
  ) => {
    setRecipients(
      recipients.map((r) => (r.id === id ? { ...r, [field]: value } : r))
    );
  };

  // ── Validation ───────────────────────────────────────────

  const validate = (): boolean => {
    setValidationError(null);

    let totalAmountStroops = BigInt(0);
    for (let i = 0; i < recipients.length; i++) {
      const r = recipients[i];
      if (!r.address) {
        setValidationError(`Recipient #${i + 1}: address is required.`);
        return false;
      }
      if (!isValidStellarAddress(r.address)) {
        setValidationError(
          `Recipient #${i + 1}: invalid Stellar address "${shortenAddress(r.address)}".`
        );
        return false;
      }
      if (r.address === wallet.publicKey) {
        setValidationError(
          `Recipient #${i + 1}: cannot send to your own address.`
        );
        return false;
      }
      const trimmedAmount = r.amount.trim();
      const amountStroops = parseXlmAmount(trimmedAmount);
      if (amountStroops === null) {
        if (/^\d+\.\d{8,}$/.test(trimmedAmount)) {
          setValidationError(
            `Recipient #${i + 1}: amount can have at most 7 decimal places.`
          );
        } else {
          setValidationError(
            `Recipient #${i + 1}: please enter a valid amount greater than 0 (plain decimal with up to 7 decimal places).`
          );
        }
        return false;
      }
      if (amountStroops <= BigInt(0)) {
        setValidationError(`Recipient #${i + 1}: amount must be greater than 0.`);
        return false;
      }
      const memoError = validateMemo(r.memo);
      if (memoError) {
        setValidationError(`Recipient #${i + 1}: ${memoError}.`);
        return false;
      }
      totalAmountStroops += amountStroops;
    }

    const feeStroops = BigInt(
      estimateBatchFee(recipients.length, feeRecommendation?.perOpFee ?? 100)
    );
    const balanceStroops = wallet.balance
      ? (parseXlmAmount(wallet.balance) ?? BigInt(0))
      : BigInt(0);
    const balanceCheck = evaluateSpendableBalance(
      balanceStroops,
      totalAmountStroops,
      feeStroops
    );
    if (!balanceCheck.sufficient) {
      setValidationError(
        `Insufficient balance. Amount: ${formatXlmStroops(balanceCheck.amountStroops)}, fees: ${formatXlmStroops(balanceCheck.feeStroops)}, minimum reserve: ${formatXlmStroops(balanceCheck.reserveStroops)}. Total needed: ${formatXlmStroops(balanceCheck.requiredStroops)}; available: ${formatXlmStroops(balanceCheck.balanceStroops)} (spendable: ${formatXlmStroops(balanceCheck.spendableStroops)}).`
      );
      return false;
    }

    const addresses = recipients.map((r) => r.address.trim());
    const unique = new Set(addresses);
    if (unique.size !== addresses.length) {
      setValidationError("Duplicate recipient addresses detected.");
      return false;
    }

    return true;
  };

  // ── Send Flow ────────────────────────────────────────────

  const handleSend = async () => {
    if (!wallet.publicKey) return;
    if (!validate()) return;
    setShowConfirm(true);
  };

  const handleConfirmSend = async () => {
    if (!wallet.publicKey) return;

    setShowConfirm(false);
    setResult(null);
    setStep("building");

    try {
      const batchRecipients: BatchRecipientInput[] = recipients.map((r) => ({
        address: r.address.trim(),
        amount: r.amount,
        memo: r.memo.trim() || undefined,
      }));

      const { xdr } = await buildBatchPaymentTx({
        sourcePublicKey: wallet.publicKey,
        recipients: batchRecipients,
      });

      setStep("signing");

      if (!wallet.activeWalletId) {
        throw new Error("No wallet connected. Please connect a wallet first.");
      }

      const connector = getWalletConnector(wallet.activeWalletId);
      const signedXdr = await connector.signTransaction(xdr, {
        network: "TESTNET",
        networkPassphrase: NETWORK_PASSPHRASE,
      });

      setStep("submitting");
      const response = await submitSignedTx(signedXdr);

      setStep("done");
      setResult({
        type: "success",
        txHash: response.hash,
        items: batchRecipients.map((r) => ({
          address: r.address,
          amount: r.amount,
          status: "success" as const,
        })),
      });
    } catch (err) {
      setStep("done");
      const message =
        err instanceof Error ? err.message : "Batch transaction failed.";
      setResult({ type: "error", message });
    }
  };

  const reset = () => {
    setStep("idle");
    setResult(null);
    setRecipients([{ id: nextId++, address: "", amount: "", memo: "" }]);
    setValidationError(null);
    setMode("manual");
    setCsvValid(false);
  };

  // ── Total ────────────────────────────────────────────────

  const totalAmount = recipients.reduce<bigint>((sum, r) => {
    const stroops = parseXlmAmount(r.amount);
    return sum + (stroops ?? BigInt(0));
  }, BigInt(0));
  const hasInvalidMemo = recipients.some((r) => validateMemo(r.memo) !== null);

  // ── Not connected ───────────────────────────────────────

  if (!wallet.connected) {
    return (
      <div className="max-w-2xl mx-auto mt-8 sm:mt-12 animate-fade-in px-1">
        <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 p-6 sm:p-10 text-center">
          <div className="h-16 w-16 mx-auto rounded-full bg-gray-100 dark:bg-gray-800 flex items-center justify-center mb-4">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className="w-8 h-8 text-gray-400"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M21 12a2.25 2.25 0 00-2.25-2.25H15a3 3 0 11-6 0H5.25A2.25 2.25 0 003 12m18 0v6a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 18v-6m18 0V9M3 12V9m18 0a2.25 2.25 0 00-2.25-2.25H5.25A2.25 2.25 0 003 9m18 0V6a2.25 2.25 0 00-2.25-2.25H5.25A2.25 2.25 0 003 6v3"
              />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-gray-700 dark:text-gray-300 mb-2">
            Connect Your Wallet
          </h2>
          <p className="text-sm text-gray-500 dark:text-gray-400 mb-2">
            Connect your Stellar wallet to create batch payments.
          </p>
          <Link
            href="/"
            className="inline-flex items-center justify-center min-h-[44px] px-2 text-sm text-ophir-600 dark:text-ophir-400 hover:underline"
          >
            ← Back to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  // ── Success ──────────────────────────────────────────────

  if (result?.type === "success") {
    return (
      <div className="max-w-2xl mx-auto mt-8 sm:mt-12 animate-fade-in px-1">
        <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 p-5 sm:p-8">
          <div className="text-center mb-6">
            <div className="h-16 w-16 mx-auto rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center mb-4">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth={2}
                stroke="currentColor"
                className="w-8 h-8 text-green-600 dark:text-green-400"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M4.5 12.75l6 6 9-13.5"
                />
              </svg>
            </div>
            <h2 className="text-xl font-bold text-gray-900 dark:text-white">
              Batch Payment Sent!
            </h2>
            <p className="text-gray-500 dark:text-gray-400 mt-1">
              {result.items?.length} payments processed in a single transaction
            </p>
          </div>

          {result.txHash && (
            <div className="bg-gray-50 dark:bg-gray-800/50 rounded-lg p-4 mb-6 flex items-center justify-between">
              <div>
                <span className="text-sm text-gray-500 dark:text-gray-400">TX Hash</span>
                <div className="flex items-center gap-2 mt-0.5">
                  <p className="text-sm font-mono text-gray-900 dark:text-white">
                    {shortenAddress(result.txHash, 10)}
                  </p>
                  <CopyButton value={result.txHash} label="Hash" />
                </div>
              </div>
              <a
                href={getStellarExplorerUrl(result.txHash)}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-ophir-600 dark:text-ophir-400 hover:underline"
              >
                View on Explorer ↗
              </a>
            </div>
          )}

          <div className="space-y-2 mb-6">
            <h3 className="text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wide">
              Recipients
            </h3>
            <div className="divide-y divide-gray-100 dark:divide-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
              {result.items?.map((item, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between px-4 py-3 bg-white dark:bg-gray-900"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-6 h-6 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center flex-shrink-0">
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        fill="none"
                        viewBox="0 0 24 24"
                        strokeWidth={2.5}
                        stroke="currentColor"
                        className="w-3.5 h-3.5 text-green-600 dark:text-green-400"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M4.5 12.75l6 6 9-13.5"
                        />
                      </svg>
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-mono text-gray-900 dark:text-white truncate">
                        {shortenAddress(item.address, 6)}
                      </p>
                    </div>
                  </div>
                  <p className="text-sm font-mono font-semibold text-gray-900 dark:text-white ml-4">
                    {formatAmount(parseFloat(item.amount), "XLM")}
                  </p>
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <button type="button"
              onClick={reset}
              className="px-5 py-2.5 rounded-lg bg-ophir-600 text-white text-sm font-medium hover:bg-ophir-700 transition-colors min-h-[44px]"
            >
              Create Another Batch
            </button>
            <Link
              href="/batches"
              className="px-5 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 text-sm font-medium hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors min-h-[44px] flex items-center justify-center"
            >
              View All Batches
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // ── Error ────────────────────────────────────────────────

  if (result?.type === "error") {
    return (
      <div className="max-w-2xl mx-auto mt-8 sm:mt-12 animate-fade-in px-1">
        <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 p-5 sm:p-8 text-center">
          <div className="h-16 w-16 mx-auto rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center mb-4">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={2}
              stroke="currentColor"
              className="w-8 h-8 text-red-600 dark:text-red-400"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z"
              />
            </svg>
          </div>
          <h2 className="text-xl font-bold text-gray-900 dark:text-white mb-1">
            Batch Failed
          </h2>
          <p className="text-sm text-red-600 dark:text-red-400 mb-6 max-w-sm mx-auto">
            {result.message}
          </p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <button type="button"
              onClick={reset}
              className="px-5 py-2.5 rounded-lg bg-ophir-600 text-white text-sm font-medium hover:bg-ophir-700 transition-colors min-h-[44px]"
            >
              Try Again
            </button>
            <Link
              href="/batches"
              className="px-5 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 text-sm font-medium hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors min-h-[44px] flex items-center justify-center"
            >
              View All Batches
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // ── Form ─────────────────────────────────────────────────

  const isSubmitting = step !== "idle" && step !== "done";

  return (
    <div className="max-w-2xl mx-auto mt-6 sm:mt-8 animate-fade-in px-1">
      {/* Breadcrumb */}
      <div className="mb-6">
        <Link
          href="/batches"
          className="text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 transition-colors"
        >
          ← All Batches
        </Link>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white mt-2">
          New Batch Payment
        </h1>
        <p className="text-gray-500 dark:text-gray-400 mt-1">
          Send XLM to multiple recipients in a single transaction
        </p>
      </div>

      {/* CSV Import Dropzone — prefill bridge for manual entry; the dedicated
          CSV mode renders CsvBatchImport's own dropzone instead. */}
      {mode === "manual" && (
      <div
        className={`bg-white dark:bg-gray-900 rounded-xl border-2 border-dashed p-4 sm:p-6 mb-4 transition-colors ${
          isDragging
            ? "border-ophir-500 bg-ophir-50 dark:bg-ophir-950/30"
            : "border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600"
        }`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        data-testid="csv-dropzone"
      >
        <div className="flex flex-col items-center text-center">
          <div className="h-12 w-12 rounded-full bg-gray-100 dark:bg-gray-800 flex items-center justify-center mb-3">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className="w-6 h-6 text-gray-400"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5"
              />
            </svg>
          </div>
          <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            Import recipients from CSV
          </p>
          <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">
            Drag and drop a .csv file here, or click to select
          </p>
          <div className="flex flex-col sm:flex-row gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-4 py-2.5 rounded-lg bg-ophir-600 text-white text-sm font-medium hover:bg-ophir-700 transition-colors min-h-[44px]"
            >
              Choose CSV File
            </button>
            <button
              type="button"
              onClick={downloadCsvTemplate}
              className="px-4 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 text-sm font-medium hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors min-h-[44px]"
            >
              Download Template
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleCsvFile(file);
            }}
            className="hidden"
            aria-label="Upload CSV file"
          />
        </div>
        {csvError && (
          <div className="mt-3 p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800">
            <p className="text-sm text-red-600 dark:text-red-400 whitespace-pre-line">
              {csvError}
            </p>
          </div>
        )}
      </div>
      )}

      {/* Wallet info */}
      <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 p-4 sm:p-5 mb-4">
        <div className="flex items-center justify-between">
          <div className="min-w-0">
            <p className="text-sm text-gray-500 dark:text-gray-400">From</p>
            <p className="text-sm font-mono font-medium text-gray-900 dark:text-white truncate">
              {shortenAddress(wallet.publicKey!, 6)}
            </p>
          </div>
          <div className="text-right ml-4">
            <p className="text-sm text-gray-500 dark:text-gray-400">Balance</p>
            <p className="text-sm font-mono font-semibold text-gray-900 dark:text-white">
              {wallet.balance !== null
                ? formatAmount(parseFloat(wallet.balance), "XLM")
                : "Loading..."}
            </p>
          </div>
        </div>
      </div>

      {/* Recipients form */}
      <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 p-5 space-y-4">
        {/* Entry mode toggle */}
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Recipients
          </h2>
          <div
            className="flex items-center p-0.5 rounded-lg bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700"
            role="tablist"
            aria-label="Recipient entry mode"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "manual"}
              onClick={() => switchMode("manual")}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                mode === "manual"
                  ? "bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-sm"
                  : "text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300"
              }`}
            >
              Manual entry
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "csv"}
              onClick={() => switchMode("csv")}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                mode === "csv"
                  ? "bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-sm"
                  : "text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300"
              }`}
            >
              Upload CSV
            </button>
          </div>
        </div>

        {mode === "csv" ? (
          <>
            <button
              type="button"
              onClick={handleDownloadTemplate}
              disabled={isSubmitting}
              className="inline-flex items-center gap-1.5 text-sm text-ophir-600 dark:text-ophir-400 hover:text-ophir-700 dark:hover:text-ophir-300 font-medium disabled:opacity-50 transition-colors"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth={2}
                stroke="currentColor"
                className="w-4 h-4"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
              </svg>
              Download template
            </button>
            <CsvBatchImport
              selfAddress={wallet.publicKey}
              onRowsChange={handleCsvRows}
              onValidityChange={handleCsvValidity}
            />
          </>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Enter recipients manually
              </p>
              <button type="button"
                onClick={addRecipient}
                disabled={isSubmitting || recipients.length >= 50}
                className="inline-flex items-center gap-1.5 text-sm text-ophir-600 dark:text-ophir-400 hover:text-ophir-700 dark:hover:text-ophir-300 font-medium disabled:opacity-50 transition-colors min-h-[44px]"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  strokeWidth={2}
                  stroke="currentColor"
                  className="w-4 h-4"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                </svg>
                Add Recipient
              </button>
            </div>

            <div className="space-y-3">
              {recipients.map((r, i) => (
                <RecipientRow
                  key={r.id}
                  index={i}
                  recipient={r}
                  onChange={updateRecipient}
                  onRemove={removeRecipient}
                  disabled={isSubmitting}
                  canRemove={recipients.length > 1}
                />
              ))}
            </div>
          </>
        )}

        {/* Add from address book */}
        <div className="pt-3 border-t border-gray-200 dark:border-gray-700 space-y-2">
          <div className="flex items-center gap-2">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className="w-4 h-4 text-gray-400"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z"
              />
            </svg>
            <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">
              Add from Address Book
            </h3>
          </div>
          <AddressBookMultiSelect
            onAdd={addFromAddressBook}
            existingAddresses={recipients.map((r) => r.address)}
            disabled={isSubmitting}
          />
        </div>

        {/* Total */}
        <div className="flex items-center justify-between pt-3 border-t border-gray-200 dark:border-gray-700">
          <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
            Total ({recipients.length} recipient{recipients.length !== 1 ? "s" : ""})
          </span>
          <span
            data-testid="batch-total"
            className="text-lg font-bold font-mono text-gray-900 dark:text-white"
          >
            {formatXlmAmount(totalAmount)} XLM
          </span>
        </div>

        {/* Validation error */}
        {validationError && (
          <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800">
            <p className="text-sm text-red-600 dark:text-red-400">
              {validationError}
            </p>
          </div>
        )}

        {/* Submit */}
        <button type="button"
          onClick={handleSend}
          disabled={isSubmitting || (mode === "csv" ? !csvValid : hasInvalidMemo)}
          className="w-full py-3 rounded-lg bg-gradient-to-r from-ophir-600 to-stellar-dark text-white font-medium text-sm hover:from-ophir-700 hover:to-stellar disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-300 shadow-lg shadow-ophir-500/25 active:scale-[0.98] flex items-center justify-center gap-2"
        >
          {isSubmitting ? (
            <>
              <svg
                className="animate-spin h-4 w-4"
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
              >
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                />
              </svg>
              {step === "building"
                ? "Building batch transaction..."
                : step === "signing"
                  ? "Waiting for signature..."
                  : "Submitting to Stellar..."}
            </>
          ) : (
            <>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth={2}
                stroke="currentColor"
                className="w-5 h-5"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M3.75 12h16.5m-16.5 3.75h16.5M3.75 19.5h16.5M5.625 4.5h12.75a1.875 1.875 0 010 3.75H5.625a1.875 1.875 0 010-3.75z"
                />
              </svg>
              Send Batch Payment
            </>
          )}
        </button>

        {isSubmitting && (
          <p className="text-xs text-center text-gray-500 dark:text-gray-400 mt-2">
            {step === "signing"
              ? "Check your wallet to approve..."
              : step === "submitting"
                ? `Sending ${recipients.length} payments to Stellar testnet...`
                : ""}
          </p>
        )}
      </div>

      {/* Confirmation dialog */}
      <BatchConfirmDialog
        open={showConfirm}
        recipients={recipients.map((r) => ({
          address: r.address,
          amount: r.amount,
        }))}
        totalAmount={totalAmount}
        estimatedFee={estimateBatchFee(
          recipients.length,
          feeRecommendation?.perOpFee ?? 100
        )}
        feeBasis={feeRecommendation?.basis}
        feeStale={feeRecommendation?.stale}
        onConfirm={handleConfirmSend}
        onCancel={() => setShowConfirm(false)}
      />
    </div>
  );
}

// ── Recipient Row ─────────────────────────────────────────────

function RecipientRow({
  index,
  recipient,
  onChange,
  onRemove,
  disabled,
  canRemove,
}: {
  index: number;
  recipient: RecipientRow;
  onChange: (id: number, field: keyof RecipientRow, value: string) => void;
  onRemove: (id: number) => void;
  disabled: boolean;
  canRemove: boolean;
}) {
  const memoError = validateMemo(recipient.memo);
  return (
    <div className="p-3 sm:p-4 rounded-lg bg-gray-50 dark:bg-gray-800/50 border border-gray-100 dark:border-gray-800 space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide">
          Recipient #{index + 1}
        </span>
        {canRemove && (
          <button type="button"
            onClick={() => onRemove(recipient.id)}
            disabled={disabled}
            className="px-3 py-2 text-xs text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 disabled:opacity-50 transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center"
          >
            Remove
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="sm:col-span-2">
          <input
            type="text"
            value={recipient.address}
            onChange={(e) =>
              onChange(recipient.id, "address", e.target.value)
            }
            disabled={disabled}
            placeholder="G... destination address"
            className="w-full px-3 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder-gray-400 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ophir-500 focus:border-transparent disabled:opacity-50 disabled:cursor-not-allowed overflow-hidden text-ellipsis"
          />
        </div>

        <div className="relative">
          <input
            type="text"
            inputMode="decimal"
            value={recipient.amount}
            onChange={(e) =>
              onChange(recipient.id, "amount", e.target.value)
            }
            disabled={disabled}
            placeholder="0.00"
            className="w-full px-3 py-2.5 pr-14 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder-gray-400 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ophir-500 focus:border-transparent disabled:opacity-50 disabled:cursor-not-allowed"
          />
          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-gray-400 font-medium">
            XLM
          </span>
        </div>

        <div>
          <input
            type="text"
            value={recipient.memo}
            onChange={(e) =>
              onChange(recipient.id, "memo", e.target.value)
            }
            disabled={disabled}
            placeholder="Memo (optional)"
            aria-invalid={!!memoError}
            className={`w-full px-3 py-2.5 rounded-lg border bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder-gray-400 text-sm focus:outline-none focus:ring-2 disabled:opacity-50 disabled:cursor-not-allowed ${
              memoError
                ? "border-red-500 dark:border-red-500 focus:ring-red-500/30 focus:border-transparent"
                : "border-gray-200 dark:border-gray-700 focus:ring-ophir-500 focus:border-transparent"
            }`}
          />
          <MemoByteCounter
            value={recipient.memo}
            testId={`manual-memo-counter-${index + 1}`}
          />
        </div>
      </div>
    </div>
  );
}