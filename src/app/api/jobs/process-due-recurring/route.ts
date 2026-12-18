// SPDX-License-Identifier: MIT

import { z } from "zod";

import {
  badRequestError,
  errorResponse,
  handleApiError,
  successResponse,
  unauthorizedError,
} from "@/lib/api-response";
import { ERROR_CODES } from "@/lib/error-codes";
import { logger } from "@/lib/logger";
import { withMetrics } from "@/lib/metrics-middleware";
import prisma from "@/lib/prisma";
import { claimDueRecurrences, createRunPayment } from "@/lib/recurring-scheduler";
import { withRequestLogging } from "@/lib/request-logging";
import { authorizeCronRequest } from "@/lib/scheduler";

export const MAX_RECURRING_SWEEP = 100;

const processDueRecurringSchema = z.object({
  limit: z.number().int().min(1).max(MAX_RECURRING_SWEEP).optional(),
});

/**
 * POST /api/jobs/process-due-recurring
 *
 * One sweep of the at-most-once recurring scheduler. Authenticated by
 * `CRON_SECRET` (`x-cron-secret` or `Authorization: Bearer <secret>`).
 * Safe to call from any number of workers (cron / k8s replicas): the CAS
 * claim + unique run key guarantee a due schedule generates at most one
 * Payment row.
 *
 * Body: { limit?: number } (1..MAX_RECURRING_SWEEP)
 * Response: { claimed, created, duplicates }
 */
export const POST = withMetrics(
  "POST /api/jobs/process-due-recurring",
  withRequestLogging(async function POST(request: Request) {
    try {
      const auth = authorizeCronRequest(request.headers, process.env.CRON_SECRET);
      if (!auth.ok) {
        if (auth.reason === "not-configured") {
          logger.error("Recurring payments sweep refused — CRON_SECRET is not configured");
          return errorResponse(
            ERROR_CODES.SERVICE_UNAVAILABLE,
            "Recurring payments sweep is not configured — CRON_SECRET is unset.",
            503,
          );
        }
        return unauthorizedError("Invalid or missing cron secret.");
      }

      const rawText = await request.text();
      let rawBody: unknown = {};
      if (rawText.trim().length > 0) {
        try {
          rawBody = JSON.parse(rawText);
        } catch {
          return badRequestError("Invalid JSON request body.");
        }
      }

      const parsed = processDueRecurringSchema.safeParse(rawBody);
      if (!parsed.success) {
        return badRequestError(parsed.error.issues.map((i) => i.message).join("; "));
      }

      const now = new Date();
      const runs = await claimDueRecurrences(now, parsed.data.limit);

      let created = 0;
      let duplicates = 0;
      let skipped = 0;
      for (const run of runs) {
        const recurrence = await prisma.recurrence.findUnique({
          where: { id: run.recurrenceId },
          select: {
            userId: true,
            amount: true,
            assetCode: true,
            assetIssuer: true,
            destAddress: true,
            description: true,
          },
        });
        if (!recurrence) {
          skipped += 1; // cancelled/removed mid-race — no run to create
          continue;
        }

        const outcome = await createRunPayment(run, {
          userId: recurrence.userId,
          amount: recurrence.amount.toString(),
          assetCode: recurrence.assetCode,
          assetIssuer: recurrence.assetIssuer,
          destAddress: recurrence.destAddress,
          description: recurrence.description,
        });

        if (outcome === "created") {
          created += 1;
        } else {
          duplicates += 1; // P2002 dedupe — another worker created this run
        }
      }

      return successResponse({
        claimed: runs.length,
        created,
        duplicates,
        skipped,
      });
    } catch (err) {
      return handleApiError(err, "POST /api/jobs/process-due-recurring");
    }
  }),
);
