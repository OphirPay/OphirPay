// SPDX-License-Identifier: MIT
import { successResponse } from "@/lib/api-response";
import { logger } from "@/lib/logger";
import prisma from "@/lib/prisma";

export async function GET() {
  const start = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    return successResponse(
      {
        status: "ok",
        probe: "readiness",
        services: { database: { status: "ok", latencyMs: Date.now() - start } },
      },
      { timestamp: new Date().toISOString() }
    );
  } catch (error) {
    logger.error("[HealthCheck] Readiness database connection failed", { error: error instanceof Error ? error.message : String(error) });
    return successResponse(
      {
        status: "error",
        probe: "readiness",
        services: { database: { status: "error", latencyMs: Date.now() - start } },
      },
      { timestamp: new Date().toISOString() },
      503
    );
  }
}