// SPDX-License-Identifier: MIT

/**
 * Locale-aware date formatting utilities.
 * Uses Intl for consistent formatting across browsers.
 */

const DEFAULT_LOCALE = "en-US";
const DEFAULT_TIME_ZONE = "UTC";

/** Format a date for display: "Jan 15, 2026" */
export function formatDateShort(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return d.toLocaleDateString(DEFAULT_LOCALE, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** Format a date with time: "Jan 15, 2026, 2:30 PM" */
export function formatDateTime(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return d.toLocaleString(DEFAULT_LOCALE, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Format as ISO date string: "2026-01-15" */
export function formatIsoDate(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return d.toISOString().split("T")[0];
}

/**
 * Format a due date (a calendar date stored as end-of-day) with an explicit
 * timezone and locale so it renders identically regardless of the server's
 * timezone. Produces e.g. "Jan 15, 2026".
 */
export function formatDueDate(
  date: Date | string,
  options?: { timeZone?: string; locale?: string }
): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const locale = options?.locale ?? DEFAULT_LOCALE;
  const timeZone = options?.timeZone ?? DEFAULT_TIME_ZONE;
  return d.toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone,
  });
}

/** Get the current Unix timestamp in seconds. */
export function nowUnixSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** Check if a date is within the last N days. */
export function isWithinDays(date: Date | string, days: number): boolean {
  const d = typeof date === "string" ? new Date(date) : date;
  const diff = Date.now() - d.getTime();
  // a future date is not "within the last N days"
  return diff >= 0 && diff <= days * 86400000;
}

/** Relative timestamp helpers for activity and audit logs. */
export interface RelativeTimeProps {
  /** Human readable description, e.g. "2 hours ago". */
  label: string;
  /** Exact ISO 8601 string, intended for a `title` (tooltip) attribute. */
  title: string;
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}

/**
 * Describe how long ago `date` was relative to `now`.
 * Future dates (clock skew) are treated as "Just now".
 */
export function formatRelativeTime(
  date: Date | string | number,
  now: Date | number = Date.now()
): string {
  const then = new Date(date).getTime();
  const seconds = Math.floor((new Date(now).getTime() - then) / 1000);

  if (seconds < MINUTE) return "Just now";
  if (seconds < HOUR) return plural(Math.floor(seconds / MINUTE), "minute");
  if (seconds < DAY) return plural(Math.floor(seconds / HOUR), "hour");
  if (seconds < 2 * DAY) return "Yesterday";
  if (seconds < 30 * DAY) return plural(Math.floor(seconds / DAY), "day");
  return new Date(then).toISOString().split("T")[0];
}

/** Label plus exact ISO string, ready to spread onto a `<time>` element. */
export function relativeTimeProps(
  date: Date | string | number,
  now: Date | number = Date.now()
): RelativeTimeProps {
  return {
    label: formatRelativeTime(date, now),
    title: new Date(date).toISOString(),
  };
}
