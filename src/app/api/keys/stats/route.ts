// SPDX-License-Identifier: MIT

import { aggregateApiKeyUsageFromCounts } from "@/lib/api-key-usage";
import { badRequestError, handleApiError,successResponse, unauthorizedError } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth-session";
import { withMetrics } from "@/lib/metrics-middleware";
import prisma from "@/lib/prisma";
import { withRequestLogging } from "@/lib/request-logging";

const WINDOWS = { "24h": 24 * 60 * 60 * 1000, "7d": 7 * 24 * 60 * 60 * 1000, "30d": 30 * 24 * 60 * 60 * 1000 } as const;
type UsageWindow = keyof typeof WINDOWS;

/** GET /api/keys/stats?window=30d - request totals per owned API key. */
export const GET = withMetrics(
  "GET /api/keys/stats",
  withRequestLogging(async function GET(request: Request) {
  try {
    const auth = await getAuthContext(request);
    if (!auth) return unauthorizedError("Authentication required.");

    const requestedWindow = new URL(request.url).searchParams.get("window") ?? "30d";
    if (!(requestedWindow in WINDOWS)) return badRequestError("Window must be 24h, 7d, or 30d");
    const window = requestedWindow as UsageWindow;
    const now = new Date();
    const since = new Date(now.getTime() - WINDOWS[window]);

    const keys = await prisma.apiKey.findMany({
      where: { userId: auth.userId, revokedAt: null },
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true, prefix: true, lastUsed: true, createdAt: true, expiresAt: true },
    });
    // Aggregate in the database instead of loading every log row in the window
    // into memory. The (keyId, createdAt) index lets Postgres answer this with
    // a grouped index scan; row counts grow with traffic while grouped counts
    // grow only with the number of keys.
    const grouped = await prisma.apiKeyRequestLog.groupBy({
      by: ["keyId"],
      where: {
        key: { userId: auth.userId },
        createdAt: { gte: since },
      },
      _count: { _all: true },
    });
    const counts = grouped.map((row) => ({
      keyId: row.keyId,
      count: row._count._all,
    }));

    return successResponse({
      window,
      since,
      keys: aggregateApiKeyUsageFromCounts(keys, counts),
    });
  } catch (err) {
    return handleApiError(err, "GET /api/keys/stats");
  }
}));