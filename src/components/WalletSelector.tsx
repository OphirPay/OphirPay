"use client";
// SPDX-License-Identifier: MIT


import { useState } from "react";

import { Modal } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";
import { WALLET_REGISTRY, type WalletId } from "@/lib/wallets";

interface WalletSelectorProps {
  availableWallets: WalletId[];
  onSelect: (walletId: WalletId) => void;
  isConnecting: boolean;
  connectingWallet?: WalletId | null;
  error?: string | null;
  onClose: () => void;
}

/**
 * Wallet selection modal.
 * Shows all registered wallets, highlighting those that are installed.
 *
 * Rendered through the shared `Modal` component so it inherits the standard
 * dialog behavior: Escape-to-close, focus trap, body scroll lock, and focus
 * restoration to the trigger element on close.
 */
export function WalletSelector({
  availableWallets,
  onSelect,
  isConnecting,
  connectingWallet,
  error,
  onClose,
}: WalletSelectorProps) {
  const [hovered, setHovered] = useState<WalletId | null>(null);

  return (
    <Modal
      open
      onClose={onClose}
      title="Connect Wallet"
      description="Choose your Stellar wallet"
      size="sm"
      footer={
        <div className="w-full text-center space-y-1.5 text-xs text-gray-500 dark:text-gray-400">
          <p>
            Having connection issues?{" "}
            <a
              href="https://github.com/OphirPay/OphirPay/blob/main/docs/STELLAR_101.md#wallet-troubleshooting-faq"
              target="_blank"
              rel="noopener noreferrer"
              className="text-ophir-600 dark:text-ophir-400 hover:underline font-medium"
            >
              Wallet Troubleshooting FAQ →
            </a>
          </p>
          <p className="text-gray-400">
            New to Stellar?{" "}
            <a
              href="https://www.stellar.org/wallets"
              target="_blank"
              rel="noopener noreferrer"
              className="text-ophir-600 dark:text-ophir-400 hover:underline"
            >
              Find a wallet →
            </a>
          </p>
        </div>
      }
    >
      {/* Wallet list */}
      <div className="space-y-1">
        {WALLET_REGISTRY.sort((a, b) => a.priority - b.priority).map((wallet) => {
          const isPending = wallet.status === "pending";
          const isAvailable = !isPending && availableWallets.includes(wallet.id);
          const isConnectingWallet = connectingWallet === wallet.id;

          return (
            <button type="button"
              key={wallet.id}
              onClick={() => isAvailable && onSelect(wallet.id)}
              disabled={!isAvailable || isConnecting}
              onMouseEnter={() => setHovered(wallet.id)}
              onMouseLeave={() => setHovered(null)}
              className={cn(
                "w-full flex items-center gap-4 px-4 py-3.5 rounded-xl text-left transition-all",
                isAvailable
                  ? "hover:bg-gray-50 dark:hover:bg-gray-800 cursor-pointer"
                  : "opacity-50 cursor-not-allowed",
                hovered === wallet.id &&
                isAvailable &&
                "bg-gray-50 dark:bg-gray-800 ring-1 ring-ophir-200 dark:ring-ophir-800",
              )}
            >
              {/* Icon */}
              <span className="text-2xl shrink-0">{wallet.icon}</span>

              {/* Info */}
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-gray-900 dark:text-white">
                  {wallet.name}
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {wallet.description}
                </p>
              </div>

              {/* Status */}
              <span className="shrink-0">
                {isConnectingWallet ? (
                  <svg
                    className="animate-spin h-5 w-5 text-ophir-600"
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
                ) : isPending ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400">
                    Pending
                  </span>
                ) : isAvailable ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400">
                    {wallet.id === "ledger" ? "Available" : "Installed"}
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400">
                    Not found
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <p className="mt-4 text-xs text-gray-500 dark:text-gray-400">
        Ledger requires a USB-connected device with the Stellar app open, and
        WebUSB in a Chromium-based browser over HTTPS or localhost.
      </p>

      {/* Error */}
      {error && (
        <div className="mt-4 p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800">
          <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
          <p className="mt-1.5 text-xs text-red-500 dark:text-red-400">
            Need help? Check our{" "}
            <a
              href="https://github.com/OphirPay/OphirPay/blob/main/docs/STELLAR_101.md#wallet-troubleshooting-faq"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-medium hover:text-red-700 dark:hover:text-red-300"
            >
              Troubleshooting FAQ
            </a>{" "}
            for common fixes.
          </p>
        </div>
      )}
    </Modal>
  );
}
