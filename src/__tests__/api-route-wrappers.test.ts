// SPDX-License-Identifier: MIT

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Static enforcement that every API route handler is wrapped with `withMetrics`
 * and `withRequestLogging` (issue #2228), preventing silent observability gaps
 * when new routes are added.
 */

const API_ROOT = path.resolve(process.cwd(), "src/app/api");

/**
 * Deliberate exceptions that skip `withMetrics` and/or `withRequestLogging`,
 * with a reason for each entry.
 */
const ALLOWED_EXCEPTIONS: Record<string, { skipMetrics?: string; skipLogging?: string }> = {
  "health/live/route.ts": {
    skipMetrics: "Lightweight Kubernetes liveness probe; avoids metrics overhead.",
    skipLogging: "High-frequency liveness probe; avoids flooding request logs.",
  },
  "health/ready/route.ts": {
    skipMetrics: "Readiness probe; avoids metrics recursion during dependency checks.",
    skipLogging: "High-frequency readiness probe; avoids flooding request logs.",
  },
  "csp-report/route.ts": {
    skipMetrics: "Unauthenticated browser CSP violation report sink.",
    skipLogging: "Unauthenticated browser CSP violation report sink.",
  },
  "metrics/route.ts": {
    skipLogging: "Prometheus scrape endpoint; skips request logging to avoid scrape log noise.",
  },
  "openapi.json/route.ts": {
    skipMetrics: "Static OpenAPI specification document endpoint (uses apiRoute helper).",
    skipLogging: "Static OpenAPI specification document endpoint (uses apiRoute helper).",
  },
  // Webhook sub-routes tracked for follow-up wrapping:
  "webhooks/[id]/route.ts": {
    skipMetrics: "Tracked for follow-up metrics/logging wrapping.",
    skipLogging: "Tracked for follow-up metrics/logging wrapping.",
  },
  "webhooks/[id]/deliveries/route.ts": {
    skipMetrics: "Tracked for follow-up metrics/logging wrapping.",
    skipLogging: "Tracked for follow-up metrics/logging wrapping.",
  },
  "webhooks/[id]/deliveries/requeue/route.ts": {
    skipMetrics: "Tracked for follow-up metrics/logging wrapping.",
    skipLogging: "Tracked for follow-up metrics/logging wrapping.",
  },
  "webhooks/[id]/deliveries/[deliveryId]/route.ts": {
    skipMetrics: "Tracked for follow-up metrics/logging wrapping.",
    skipLogging: "Tracked for follow-up metrics/logging wrapping.",
  },
  "webhooks/[id]/deliveries/[deliveryId]/redeliver/route.ts": {
    skipMetrics: "Tracked for follow-up metrics/logging wrapping.",
    skipLogging: "Tracked for follow-up metrics/logging wrapping.",
  },
  "webhooks/[id]/replay/route.ts": {
    skipMetrics: "Tracked for follow-up metrics/logging wrapping.",
    skipLogging: "Tracked for follow-up metrics/logging wrapping.",
  },
  "webhooks/[id]/test/route.ts": {
    skipMetrics: "Tracked for follow-up metrics/logging wrapping.",
    skipLogging: "Tracked for follow-up metrics/logging wrapping.",
  },
};

function collectRouteFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectRouteFiles(full));
    } else if (entry.name === "route.ts") {
      results.push(path.relative(API_ROOT, full).replace(/\\/g, "/"));
    }
  }
  return results.sort();
}

describe("API route observability wrappers (issue #2228)", () => {
  const routes = collectRouteFiles(API_ROOT);

  it("discovers API route files", () => {
    expect(routes.length).toBeGreaterThan(0);
  });

  it("every non-exempt API route wraps handlers with withMetrics( and withRequestLogging(", () => {
    const missing: string[] = [];

    for (const relPath of routes) {
      const source = readFileSync(path.join(API_ROOT, relPath), "utf8");
      const exception = ALLOWED_EXCEPTIONS[relPath];

      if (!exception?.skipMetrics && !/withMetrics\(/.test(source)) {
        missing.push(`${relPath}: missing withMetrics(`);
      }
      if (!exception?.skipLogging && !/withRequestLogging\(/.test(source)) {
        missing.push(`${relPath}: missing withRequestLogging(`);
      }
    }

    expect(missing).toEqual([]);
  });
});
