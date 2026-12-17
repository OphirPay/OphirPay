// SPDX-License-Identifier: MIT

import { GET as streamingPaymentsExport } from "@/app/api/payments/export/route";
import { withMetrics } from "@/lib/metrics-middleware";
import { withRequestLogging } from "@/lib/request-logging";

const SUCCESSOR_PATH = "/api/payments/export";

function withDeprecationHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Deprecation", "true");
  headers.set("Link", `<${SUCCESSOR_PATH}>; rel="successor-version"`);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * GET /api/export/csv
 *
 * Deprecated alias for `GET /api/payments/export?format=csv`. Delegates to the
 * streaming, quota-limited exporter so this legacy path keeps working without
 * loading every payment into memory or bypassing the per-account export quota.
 */
export const GET = withMetrics(
  "GET /api/export/csv",
  withRequestLogging(async function GET(request: Request) {
    const sourceUrl = new URL(request.url);
    const targetUrl = new URL(SUCCESSOR_PATH, sourceUrl);
    targetUrl.search = sourceUrl.search;
    targetUrl.searchParams.set("format", "csv");

    const delegatedRequest = new Request(targetUrl.toString(), {
      method: "GET",
      headers: request.headers,
      signal: request.signal,
    });
    const response = await streamingPaymentsExport(delegatedRequest);
    return withDeprecationHeaders(response);
  })
);
