// SPDX-License-Identifier: MIT

import { existsSync,readFileSync } from "node:fs";
import { join } from "node:path";

import { load } from "js-yaml";
import type { Metadata } from "next";

import { logger } from "@/lib/logger";

import { ApiDocsClient, type OpenApiSpecData } from "./ApiDocsClient";

export const metadata: Metadata = {
  title: "Interactive API Documentation — OpenAPI & Scalar Explorer",
  description:
    "Interactive OpenAPI reference and live testing playground for the OphirPay Stellar payments orchestration API. Test endpoints against Stellar Testnet nodes with full CSP compliance.",
};

export default function ApiDocsPage() {
  let spec: OpenApiSpecData | null = null;

  try {
    const specPath = join(process.cwd(), "docs", "openapi.yaml");
    if (existsSync(specPath)) {
      const rawYaml = readFileSync(specPath, "utf8");
      spec = load(rawYaml) as OpenApiSpecData;
    }
  } catch (err) {
    logger.error("Failed to read docs/openapi.yaml on server", {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return <ApiDocsClient initialSpec={spec} />;
}
