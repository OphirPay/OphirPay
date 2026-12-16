// SPDX-License-Identifier: MIT

import { readdirSync, readFileSync } from "fs";
import path from "path";

import { describe, expect, it } from "vitest";

const API_ROOT = path.join(process.cwd(), "src/app/api");

function findRouteFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...findRouteFiles(full));
    else if (entry.name.endsWith(".ts")) files.push(full);
  }
  return files;
}

function scanHandleApiErrorCalls(source: string): { total: number; missing: string[] } {
  const missing: string[] = [];
  const marker = "handleApiError(";
  let total = 0;
  let index = 0;
  while ((index = source.indexOf(marker, index)) !== -1) {
    total += 1;
    let depth = 1;
    let quote: string | null = null;
    let commaIndex = -1;
    let i = index + marker.length;
    for (; i < source.length && depth > 0; i += 1) {
      const ch = source[i];
      if (quote) {
        if (ch === quote && source[i - 1] !== "\\") quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      else if (ch === "," && depth === 1 && commaIndex === -1) commaIndex = i;
    }
    const context = commaIndex === -1 ? "" : source.slice(commaIndex + 1, i - 1).trim();
    if (!context) missing.push(source.slice(index, i));
    index = i;
  }
  return { total, missing };
}

describe("API route error logging context (#2300)", () => {
  it("passes a context string to every handleApiError call under src/app/api", () => {
    const violations: string[] = [];
    let checked = 0;

    for (const file of findRouteFiles(API_ROOT)) {
      const source = readFileSync(file, "utf8");
      const { total, missing } = scanHandleApiErrorCalls(source);
      checked += total;
      violations.push(
        ...missing.map((call) => `${path.relative(process.cwd(), file)}: ${call}`)
      );
    }

    expect(checked).toBeGreaterThanOrEqual(50);
    expect(
      violations,
      `handleApiError calls missing a route context:\n${violations.join("\n")}`
    ).toEqual([]);
  });
});
