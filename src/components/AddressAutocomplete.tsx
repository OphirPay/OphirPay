"use client";
// SPDX-License-Identifier: MIT

import { useEffect, useMemo, useRef, useState } from "react";

import { useToast } from "@/components/ui/Toast";
import {
  ADDRESS_BOOK_STORAGE_KEY,
  saveAddress,
  searchAddressBook,
} from "@/lib/address-book";
import { isValidStellarAddress } from "@/lib/stellar";
import { cn,shortenAddress } from "@/lib/utils";

interface AddressAutocompleteProps {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  name?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  "data-testid"?: string;
}

type Option =
  | { kind: "entry"; publicKey: string; label: string; memo?: string }
  | { kind: "save"; publicKey: string };

/**
 * Stellar recipient input with address-book autocomplete.
 *
 * - Types into the field, matching entries (label or address) appear below.
 * - Arrow keys + Enter select; Escape closes; click or outside-click closes.
 * - When the typed value is a valid Stellar address not yet in the address
 *   book, a "Save to address book" action is offered (label defaults to the
 *   shortened address — rename it later on the Address Book page).
 * - Selecting an entry bumps its `lastUsed` so "recent" ordering stays fresh.
 */
export function AddressAutocomplete({
  value,
  onChange,
  id,
  name,
  placeholder = "G...",
  disabled = false,
  className,
  "data-testid": dataTestId,
}: AddressAutocompleteProps) {
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const [justSaved, setJustSaved] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const toast = useToast();

  const query = value.trim();

  const matches = useMemo(() => {
    // refreshTick forces recomputation when another tab updates the address book
    void refreshTick;
    if (!query) return [];
    return searchAddressBook(query);
  }, [query, refreshTick]);

  const canSave = useMemo(() => {
    if (justSaved) return false;
    return (
      isValidStellarAddress(query) &&
      !matches.some((m) => m.publicKey === query)
    );
  }, [query, matches, justSaved]);

  const options: Option[] = useMemo(() => {
    const opts: Option[] = matches.map((m) => ({
      kind: "entry",
      publicKey: m.publicKey,
      label: m.label,
      memo: m.memo,
    }));
    if (canSave) opts.push({ kind: "save", publicKey: query });
    return opts;
  }, [matches, canSave, query]);

  const showDropdown = open && options.length > 0 && !disabled;

  // Close on outside click / Escape
  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, []);

  useEffect(() => {
    if (!showDropdown) setHighlighted(-1);
  }, [showDropdown]);

  // Refresh matches when another tab modifies the address book
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === ADDRESS_BOOK_STORAGE_KEY) {
        setRefreshTick((t) => t + 1);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const selectEntry = (publicKey: string) => {
    onChange(publicKey);
    // Bump lastUsed for the recent-addresses ordering
    const entry = matches.find((m) => m.publicKey === publicKey);
    if (entry) {
      try {
        saveAddress(entry);
      } catch {
        toast.error(
          "Could not update address book",
          "Browser storage is unavailable or full."
        );
      }
    }
    setOpen(false);
    inputRef.current?.focus();
  };

  const handleSave = () => {
    try {
      saveAddress({
        publicKey: query,
        label: shortenAddress(query),
      });
    } catch {
      toast.error(
        "Could not save address",
        "Browser storage is unavailable or full."
      );
      return;
    }
    setJustSaved(true);
    setOpen(false);
    toast.success("Saved to address book", shortenAddress(query));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      setOpen(false);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setHighlighted((i) => Math.min(i + 1, options.length - 1));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlighted((i) => Math.max(i - 1, 0));
      return;
    }
    if (e.key === "Enter") {
      if (showDropdown && highlighted >= 0) {
        e.preventDefault();
        const option = options[highlighted];
        if (option?.kind === "entry") selectEntry(option.publicKey);
        else if (option?.kind === "save") handleSave();
      }
      return;
    }
  };

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <input
        ref={inputRef}
        id={id}
        name={name}
        type="text"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setJustSaved(false);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={handleKeyDown}
        disabled={disabled}
        placeholder={placeholder}
        data-testid={dataTestId}
        autoComplete="off"
        role="combobox"
        aria-expanded={showDropdown}
        aria-controls={id ? `${id}-listbox` : undefined}
        aria-autocomplete="list"
        aria-label="Recipient address with address book autocomplete"
        className={cn("w-full px-4 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder-gray-400 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ophir-500 focus:border-transparent disabled:opacity-50 disabled:cursor-not-allowed", value && !disabled && "pr-11")}
      />

      {value && !disabled && (
        <button
          type="button"
          aria-label="Clear address search"
          onClick={() => {
            onChange("");
            setJustSaved(false);
            inputRef.current?.focus();
            setOpen(false);
          }}
          className="absolute inset-y-0 right-1 my-auto grid h-9 w-9 place-items-center rounded text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white"
        >
          <span aria-hidden="true">×</span>
        </button>
      )}

      {showDropdown && (
        <ul
          id={id ? `${id}-listbox` : undefined}
          role="listbox"
          className="absolute z-20 mt-1 w-full max-h-60 overflow-auto rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-xl"
        >
          {options.map((option, index) => {
            const active = index === highlighted;
            if (option.kind === "entry") {
              return (
                <li
                  key={option.publicKey}
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setHighlighted(index)}
                  onMouseDown={(e) => {
                    e.preventDefault(); // keep focus in the input
                    selectEntry(option.publicKey);
                  }}
                  className={cn(
                    "px-4 py-2.5 cursor-pointer",
                    active
                      ? "bg-ophir-50 dark:bg-ophir-950/40"
                      : "hover:bg-gray-50 dark:hover:bg-gray-800/60"
                  )}
                >
                  <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
                    {option.label}
                  </p>
                  <p className="text-xs text-gray-500 dark:text-gray-400 font-mono truncate">
                    {shortenAddress(option.publicKey, 6)}
                    {option.memo ? ` · memo: ${option.memo}` : ""}
                  </p>
                </li>
              );
            }
            return (
              <li
                key="__save__"
                role="option"
                aria-selected={active}
                onMouseEnter={() => setHighlighted(index)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleSave();
                }}
                className={cn(
                  "px-4 py-2.5 cursor-pointer border-t border-gray-100 dark:border-gray-800",
                  active
                    ? "bg-ophir-50 dark:bg-ophir-950/40"
                    : "hover:bg-gray-50 dark:hover:bg-gray-800/60"
                )}
              >
                <p className="text-sm font-medium text-ophir-700 dark:text-ophir-400">
                  + Save to address book
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400 font-mono truncate">
                  {shortenAddress(option.publicKey, 6)}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
