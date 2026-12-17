// SPDX-License-Identifier: MIT

import { NextResponse } from "next/server";
import { z } from "zod";

import { ERROR_CODES } from "@/lib/error-codes";
import { logError } from "@/lib/logger";
import { handlePrismaError } from "@/lib/prisma-errors";
import { getCurrentRequestId } from "@/lib/request-logging";
import { captureError } from "@/lib/sentry";
import { isTimeoutError } from "@/lib/timeout";

export { logError };

// ── Standard Response Types ────────────────────────────────────

interface ApiSuccess<T> {
  success: true;
  data: T;
  meta?: {
    page?: number;
    limit?: number;
    total?: number;
    timestamp?: string;
    /** Opaque cursor for the next page (keyset pagination). */
    nextCursor?: string | null;
    /** Whether more rows exist after this page. */
    hasMore?: boolean;
    /**
     * True when a reader had to cap its result set (#742). Mirrors the
     * `truncated` flag on the on-chain `PaymentList` / `HookList` readers and
     * the governance proposal list: callers must treat the payload as partial
     * instead of assuming it is complete.
     */
    truncated?: boolean;
    /** True when a request was replayed with an already-seen idempotency key. */
    deduplicated?: boolean;
    /** True when a replayed batch resumed its missing child payments. */
    resumed?: boolean;
  };
}

interface ApiError {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
  timestamp: string;
}

// ── BigInt-safe JSON ───────────────────────────────────────────

/**
 * Recursively convert BigInt values into JSON-serializable values.
 * Soroban contract reads (scValToNative) return BigInts for u64/i64/i128
 * fields; JSON.stringify throws on BigInt, which crashed several
 * contract-read routes with "Do not know how to serialize a BigInt".
 *
 * Values within the safe integer range become numbers; larger values
 * become strings to avoid precision loss (e.g. i128 stroop amounts).
 */
export function jsonSafe<T>(value: T): unknown {
  if (typeof value === "bigint") {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) &&
      value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : value.toString();
  }
  // Dates must be serialized before the object branch: Object.entries() on a
  // Date is empty, which would otherwise silently turn it into {}.
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => jsonSafe(item));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(
      value as Record<string, unknown>
    )) {
      out[key] = jsonSafe(val);
    }
    return out;
  }
  return value;
}

// ── Response Helpers ───────────────────────────────────────────

/**
 * Canonical Cache-Control directive for sensitive authentication, credential,
 * and API key endpoints: prevents browser, proxy, and intermediary caching.
 */
export const SENSITIVE_CACHE_CONTROL = "no-store, private";

export function successResponse<T>(
  data: T,
  meta?: ApiSuccess<T>["meta"],
  status = 200,
  // A bare string sets `Cache-Control`; a record sets arbitrary response
  // headers (e.g. `readCacheHeaders()` → Cache-Control + X-Cache-Status, #741).
  cacheHeader?: string | Record<string, string>
) {
  const response = NextResponse.json(
    {
      success: true,
      data: jsonSafe(data) as T,
      meta: { timestamp: new Date().toISOString(), ...meta },
    } satisfies ApiSuccess<T>,
    { status }
  );
  if (typeof cacheHeader === "string") {
    response.headers.set("Cache-Control", cacheHeader);
  } else if (cacheHeader) {
    for (const [key, value] of Object.entries(cacheHeader)) {
      response.headers.set(key, value);
    }
  }
  const requestId = getCurrentRequestId();
  if (requestId) {
    response.headers.set("X-Request-Id", requestId);
  }
  return response;
}

/**
 * Standard response helper for sensitive authentication, credential, and API key endpoints.
 * Explicitly sets `Cache-Control: no-store, private` and `Pragma: no-cache` to protect
 * tokens, session states, and secret keys from being cached by intermediaries or browsers.
 */
export function sensitiveSuccessResponse<T>(
  data: T,
  meta?: ApiSuccess<T>["meta"],
  status = 200,
  extraHeaders?: Record<string, string>
) {
  const headers: Record<string, string> = {
    "Cache-Control": SENSITIVE_CACHE_CONTROL,
    Pragma: "no-cache",
    ...(extraHeaders ?? {}),
  };
  return successResponse(data, meta, status, headers);
}

export function errorResponse(
  code: string,
  message: string,
  status = 400,
  details?: unknown
) {
  const response = NextResponse.json(
    {
      success: false,
      error: { code, message, details: details ? jsonSafe(details) : undefined },
      timestamp: new Date().toISOString(),
    } satisfies ApiError,
    { status }
  );
  const requestId = getCurrentRequestId();
  if (requestId) {
    response.headers.set("X-Request-Id", requestId);
  }
  return response;
}

export function validationError(err: z.ZodError) {
  return errorResponse(
    ERROR_CODES.VALIDATION_ERROR,
    "Request validation failed",
    400,
    err.issues.map((e) => ({ path: e.path.join("."), message: e.message }))
  );
}

export function notFoundError(resource = "Resource") {
  return errorResponse(ERROR_CODES.NOT_FOUND, `${resource} not found`, 404);
}

export function serverError(message = "Internal server error") {
  return errorResponse(ERROR_CODES.INTERNAL_ERROR, message, 500);
}

export function unauthorizedError(message = "Unauthorized") {
  return errorResponse(ERROR_CODES.UNAUTHORIZED, message, 401);
}


export function rateLimitError(
  message = "Too many requests",
  retryAfterSeconds?: number,
  extraHeaders?: Record<string, string>,
  details?: unknown
) {
  const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
  if (retryAfterSeconds !== undefined) {
    headers["Retry-After"] = String(Math.max(0, Math.floor(retryAfterSeconds)));
  }
  const requestId = getCurrentRequestId();
  if (requestId && !headers["X-Request-Id"]) {
    headers["X-Request-Id"] = requestId;
  }
  return NextResponse.json(
    {
      success: false,
      error: {
        code: ERROR_CODES.RATE_LIMITED,
        message,
        ...(details === undefined ? {} : { details: jsonSafe(details) }),
      },
      timestamp: new Date().toISOString(),
    } satisfies ApiError,
    { status: 429, headers }
  );
}

export function forbiddenError(
  message = "Forbidden",
  details?: unknown
) {
  return errorResponse(ERROR_CODES.INSUFFICIENT_SCOPE, message, 403, details);
}

/**
 * 409 response.
 *
 * `headers` carries protocol-level guidance that belongs with the conflict
 * rather than in the body — most importantly `Retry-After` when a concurrent
 * request is still holding the caller's idempotency key (issue #1366).
 */
export function conflictError(
  message: string,
  headers?: Record<string, string>,
  code: string = ERROR_CODES.CONFLICT
) {
  const resHeaders: Record<string, string> = { ...(headers ?? {}) };
  const requestId = getCurrentRequestId();
  if (requestId && !resHeaders["X-Request-Id"]) {
    resHeaders["X-Request-Id"] = requestId;
  }
  return NextResponse.json(
    {
      success: false,
      error: { code, message },
      timestamp: new Date().toISOString(),
    } satisfies ApiError,
    { status: 409, headers: resHeaders }
  );
}

export function badRequestError(message: string) {
  return errorResponse(ERROR_CODES.BAD_REQUEST, message, 400);
}

export function unsupportedMediaTypeError(
  message = "Content-Type must be application/json"
) {
  return errorResponse(ERROR_CODES.UNSUPPORTED_MEDIA_TYPE, message, 415);
}

export function notImplementedError(
  message = "This endpoint is not implemented"
) {
  return errorResponse(ERROR_CODES.NOT_IMPLEMENTED, message, 501);
}

/**
 * Guard that verifies the incoming request carries a JSON Content-Type.
 *
 * Returns a 415 Unsupported Media Type response when the header is missing or
 * does not start with `application/json`; returns `null` when the request is
 * acceptable.  Call at the top of POST / PATCH / PUT handlers before reading
 * the body so malformed requests are rejected early.
 */
export function requireJsonContentType(request: Request): NextResponse | null {
  const ct = (request.headers.get("content-type") ?? "").toLowerCase();
  if (!ct.startsWith("application/json")) {
    return unsupportedMediaTypeError();
  }
  return null;
}

// ── Unified Error Handler ──────────────────────────────────────

/**
 * Log a caught error, correlating it with the request id.
 *
 * Shared by the legacy envelope handler (`handleApiError`) and the RFC 7807
 * handler (`problemFromError` in `src/lib/api-errors.ts`) so both wire formats
 * produce identical observability: one structured log line, plus a Sentry
 * capture for anything that is not a client validation error.
 */
export function logApiError(err: unknown, context?: string, request?: Request): void {
  // Centralized structured logger (issue #1955)
  logError(err, request ?? context, {
    requestId: getCurrentRequestId(),
  });

  if (process.env.NEXT_PUBLIC_SENTRY_DSN && !(err instanceof z.ZodError)) {
    captureError(err instanceof Error ? err : new Error(String(err)), {
      component: context ?? "API",
    });
  }
}

/** A caught error reduced to the HTTP facts every response format needs. */
export interface ClassifiedApiError {
  code: string;
  message: string;
  status: number;
  /** Structured context for the legacy envelope's `error.details` member. */
  details?: unknown;
}

/**
 * Map any caught error to a code/message/status triple.
 *
 * • Prisma errors → correct HTTP status (404, 409, 503, etc.)
 * • Zod validation errors → 400 with the joined issue messages
 * • Generic errors → 500 (masked in production for security)
 *
 * Kept separate from the response builders so the envelope format and the RFC
 * 7807 format cannot disagree about *what* went wrong — only about how it is
 * serialized.
 */
export function classifyApiError(err: unknown): ClassifiedApiError {
  // Timeout errors (gateway timeout, query timeouts)
  if (isTimeoutError(err)) {
    return {
      code: ERROR_CODES.GATEWAY_TIMEOUT,
      message: err instanceof Error ? err.message : "Database query or upstream request timed out.",
      status: 504,
    };
  }

  // Zod validation errors (check first — before Prisma instance checks)
  if (err instanceof z.ZodError) {
    return {
      code: ERROR_CODES.VALIDATION_ERROR,
      message: err.issues.map((e) => e.message).join("; "),
      status: 400,
    };
  }

  // Prisma errors — use handlePrismaError which knows all Prisma error types
  if (
    err instanceof Error &&
    err.constructor &&
    (err.constructor.name === "PrismaClientKnownRequestError" ||
     err.constructor.name === "PrismaClientValidationError" ||
     err.constructor.name === "PrismaClientInitializationError" ||
     err.constructor.name === "PrismaClientUnknownRequestError" ||
     err.constructor.name === "PrismaClientRustPanicError")
  ) {
    const mapped = handlePrismaError(err);
    return { code: mapped.code, message: mapped.message, status: mapped.status };
  }

  // Fallback for Prisma errors detected by code pattern
  if (err && typeof err === "object" && "code" in err) {
    const prismaCode = (err as { code: string }).code;
    if (typeof prismaCode === "string" && prismaCode.startsWith("P")) {
      const mapped = handlePrismaError(err);
      return {
        code: mapped.code,
        message: mapped.message,
        status: mapped.status,
      };
    }
  }

  // Generic — mask the message in production
  const message =
    process.env.NODE_ENV === "production"
      ? "An unexpected error occurred."
      : err instanceof Error
        ? err.message
        : "An unexpected error occurred.";

  return { code: ERROR_CODES.INTERNAL_ERROR, message, status: 500 };
}

/**
 * Map any caught error to a legacy-envelope API error response.
 *
 * Kept for the routes that have not migrated to RFC 7807 yet; new payment
 * mutation routes use `problemFromError` in `src/lib/api-errors.ts`.
 */
export function handleApiError(err: unknown, context?: string, request?: Request): NextResponse {
  logApiError(err, context, request);
  const { code, message, status, details } = classifyApiError(err);
  return errorResponse(code, message, status, details);
}
