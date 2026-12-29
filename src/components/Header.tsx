"use client";
// SPDX-License-Identifier: MIT


import { useEffect,useState } from "react";

import { useTheme } from "@/hooks/useTheme";
import {
  getPreferredStellarExplorer,
  setPreferredStellarExplorer,
  STELLAR_EXPLORER_OPTIONS,
  type StellarExplorerId,
} from "@/lib/stellar";
import { cn } from "@/lib/utils";

import { KeyboardShortcutsHelp } from "./KeyboardShortcutsHelp";
import { NotificationCenter } from "./NotificationCenter";
import { WalletButton } from "./WalletButton";

export function Header() {
  const { toggle, resolved } = useTheme();
  const [mounted, setMounted] = useState(false);
  const [explorer, setExplorer] = useState<StellarExplorerId>("stellar.expert");

  useEffect(() => {
    setMounted(true);
    setExplorer(getPreferredStellarExplorer());
  }, []);

  const handleExplorerChange = (next: StellarExplorerId) => {
    setExplorer(next);
    setPreferredStellarExplorer(next);
  };

  const isDark = mounted ? resolved === "dark" : false;

  return (
    <header aria-label="Application header" className="sticky top-0 z-30 h-16 bg-white/80 dark:bg-gray-950/80 backdrop-blur-md border-b border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between h-full px-4 md:px-6">
        {/* Left: Page title / breadcrumb area */}
        <div className="flex items-center gap-4">
          <h2 className="text-sm font-medium text-gray-500 dark:text-gray-400 hidden md:block">
            Financial Operations Platform
          </h2>
        </div>

        {/* Right: Explorer preference + Notifications + Theme toggle + Wallet button */}
        <div className="flex items-center gap-2 md:gap-3">
          <label className="hidden sm:flex items-center">
            <span className="sr-only">Preferred block explorer</span>
            <select
              aria-label="Preferred block explorer"
              data-testid="explorer-selector"
              value={explorer}
              onChange={(e) =>
                handleExplorerChange(e.target.value as StellarExplorerId)
              }
              className="px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 text-xs font-medium text-gray-700 dark:text-gray-300 focus:outline-none focus:ring-2 focus:ring-ophir-500/40"
            >
              {STELLAR_EXPLORER_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <div className="hidden sm:block">
            <KeyboardShortcutsHelp />
          </div>
          <NotificationCenter />
          {/* Dark mode toggle */}
          <button type="button"
            onClick={toggle}
            aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
            title={isDark ? "Switch to light mode" : "Switch to dark mode"}
            suppressHydrationWarning
            className="p-2 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
          >
            {/* Sun icon (visible in dark mode) */}
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className={cn("w-5 h-5", mounted ? (resolved === "dark" ? "block" : "hidden") : "hidden dark:block")}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z" />
            </svg>
            {/* Moon icon (visible in light mode) */}
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className={cn("w-5 h-5", mounted ? (resolved === "light" ? "block" : "hidden") : "block dark:hidden")}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M21.752 15.002A9.718 9.718 0 0118 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 003 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 009.002-5.998z" />
            </svg>
          </button>
          <WalletButton />
        </div>
      </div>
    </header>
  );
}
