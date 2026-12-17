"use client";
// SPDX-License-Identifier: MIT

import { useMutation, useQuery, useQueryClient, type UseQueryOptions } from "@tanstack/react-query";

import { normalizeApiError } from "@/lib/problem-details";

/**
 * Shared API error type for typed error handling.
 */
export interface ApiError {
  code: string;
  message: string;
}

// ── CSRF token (double-submit cookie pattern) ───────────────────
//
// Mutation API routes verify a `x-csrf-token` header against the
// `__Host-csrf` cookie. The cookie is HttpOnly (not readable by JS),
// so the token is minted server-side at GET /api/csrf, which sets the
// cookie AND returns the token in the body. We cache the in-flight
// promise so concurrent mutations share a single mint (avoiding a
// cookie/header mismatch race) and attach it to every non-GET request.
// The cache is cleared on failure so a later mutation can retry.

let csrfTokenPromise: Promise<string | null> | null = null;

function getCsrfToken(): Promise<string | null> {
  if (!csrfTokenPromise) {
    csrfTokenPromise = (async () => {
      try {
        const res = await fetch("/api/csrf", { method: "GET" });
        if (!res.ok) return null;
        const json = (await res.json()) as { token?: string };
        return json.token ?? null;
      } catch {
        return null;
      }
    })().then((token) => {
      // On failure, clear the cache so the next mutation can retry.
      if (token === null) csrfTokenPromise = null;
      return token;
    });
  }
  return csrfTokenPromise;
}

/**
 * A fresh `Idempotency-Key` for one logical mutation (issue #1440).
 *
 * The money-moving POST routes reject mutations without this header, so the
 * dashboard's own requests must send one. `crypto.randomUUID` is available in
 * every browser this app supports; the fallback keeps non-secure contexts
 * (and test doubles) working.
 */
function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export interface ApiResponseMeta {
  timestamp?: string;
  limit?: number;
  nextCursor?: string | null;
  hasMore?: boolean;
  [key: string]: unknown;
}

/**
 * Fetch wrapper that throws structured ApiError on non-2xx responses.
 * Automatically attaches the CSRF token and an Idempotency-Key to mutation
 * requests, and retries once with a freshly minted CSRF token if the cached
 * one is rejected (e.g. cookie expired or rotated server-side).
 *
 * The idempotency key is generated once per call and reused by the CSRF
 * retry, so a retried request is recognised as the same operation rather than
 * a second payment.
 */
async function fetchApiJson(url: string, init?: RequestInit): Promise<unknown> {
  const method = init?.method ?? "GET";
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");

  const isMutation = !["GET", "HEAD", "OPTIONS"].includes(method);
  if (isMutation) {
    if (!headers.has("Idempotency-Key")) {
      headers.set("Idempotency-Key", newIdempotencyKey());
    }
    const token = await getCsrfToken();
    if (token) headers.set("x-csrf-token", token);
  }

  let res = await fetch(url, { ...init, headers });

  // Read the body once so it can be reused for both the CSRF check and the
  // error path — consuming the stream twice loses the server's error detail.
  //
  // The body may be either wire format: the payment mutation routes answer
  // with RFC 7807 problem details (`application/problem+json`, issue #1364)
  // while the rest of the API still uses the `{ success, error }` envelope.
  // `normalizeApiError` understands both, so CSRF retry and callers' error
  // handling never depend on which route produced the failure.
  let body: unknown = undefined;
  let bodyRead = false;

  // The cached token may be stale (24h cookie expiry, server rotation, or a
  // prior failed mint). Mint a fresh one and retry the request once.
  if (res.status === 403 && isMutation) {
    body = await res.json().catch(() => null);
    bodyRead = true;
    if (normalizeApiError(body, res.status).code === "CSRF_INVALID") {
      csrfTokenPromise = null;
      const token = await getCsrfToken();
      if (token) {
        headers.set("x-csrf-token", token);
        res = await fetch(url, { ...init, headers });
        body = undefined; // the retried response has its own body
        bodyRead = false;
      }
    }
  }

  if (!res.ok) {
    if (!bodyRead) body = await res.json().catch(() => null);
    const { code, message } = normalizeApiError(body, res.status);
    throw { code, message } satisfies ApiError;
  }

  return res.json();
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const json = await fetchApiJson(url, init);
  if (json && typeof json === "object" && "data" in json) {
    return (json as { data?: T }).data ?? (json as T);
  }
  return json as T;
}

/**
 * Like `apiFetch`, but preserves the response `meta` envelope for paginated
 * endpoints (nextCursor / hasMore / limit).
 */
export async function apiFetchWithMeta<T>(
  url: string,
  init?: RequestInit,
): Promise<{ data: T; meta: ApiResponseMeta }> {
  const json = await fetchApiJson(url, init);
  if (json && typeof json === "object" && "data" in json) {
    const envelope = json as { data: T; meta?: ApiResponseMeta };
    return { data: envelope.data, meta: envelope.meta ?? {} };
  }
  return { data: json as T, meta: {} };
}

/**
 * Shared GET query hook wrapping React Query's useQuery.
 *
 * Pass an optional `queryFn` to read from a non-REST source (e.g. on-chain
 * contract reads via Soroban simulation) while keeping the same cache
 * key/invalidation semantics.
 *
 * @example
 * Fetch the user's payments with proper query-key caching:
 *
 * ```tsx
 * function RecentPayments() {
 *   const { data, isLoading, isError } = useApiQuery<Payment[]>(
 *     ["payments"],
 *     "/api/payments",
 *   );
 *
 *   if (isLoading) return <Skeleton />;
 *   if (isError) return <Alert>Failed to load payments</Alert>;
 *   return (
 *     <ul>{data?.map((p) => <li key={p.id}>{formatAmount(p.amount)}</li>)}</ul>
 *   );
 * }
 * ```
 */
export function useApiQuery<T>(
  key: string[],
  url?: string,
  options?: Omit<UseQueryOptions<T, ApiError>, "queryKey" | "queryFn">,
  queryFn?: () => Promise<T>,
) {
  if (process.env.NODE_ENV === "development" && !url && !queryFn) {
    console.warn(
      `useApiQuery [${key.join(",")}]: neither url nor queryFn provided — the query would fetch the root page.`
    );
  }
  return useQuery<T, ApiError>({
    queryKey: key,
    queryFn: queryFn ?? (() => apiFetch<T>(url ?? "")),
    ...options,
  });
}

export interface ApiMutationOptions {
  /** HTTP method to use. Defaults to POST. */
  method?: "POST" | "PUT" | "PATCH" | "DELETE";
  /**
   * Query keys to invalidate on success. Defaults to ALL queries.
   * Scope this to the mutation's own lists so unrelated (and potentially
   * expensive, e.g. on-chain simulation) queries are not refetched.
   */
  invalidateKeys?: string[][];
}

/**
 * Shared mutation hook. POST by default; pass `method` for DELETE/PUT/PATCH.
 * `url` may be a static string or a function of the mutation body, which is
 * useful for DELETE/PATCH routes that identify the resource in the query
 * string or path (e.g. `/api/webhooks?id=${body.id}`).
 * Automatically invalidates cached queries on success so data refreshes.
 *
 * @example
 * Record a payment and refresh the dashboard caches on success. The body type
 * `TBody` and response type `TResponse` are inferred from the URL/response:
 *
 * ```tsx
 * const recordPayment = useApiMutation<{ amount: number }, { id: string }>(
 *   "/api/payments",
 *   { invalidateKeys: [["payments"], ["dashboard"]] },
 * );
 *
 * async function submit() {
 *   await recordPayment.mutateAsync({ amount: 5 });
 * }
 * ```
 */
export function useApiMutation<TBody, TResponse>(
  url: string | ((body: TBody) => string),
  options?: ApiMutationOptions,
) {
  const queryClient = useQueryClient();
  const method = options?.method ?? "POST";

  return useMutation<TResponse, ApiError, TBody>({
    mutationFn: (body) => {
      const resolvedUrl = typeof url === "function" ? url(body) : url;
      return apiFetch<TResponse>(resolvedUrl, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    },
    onSuccess: () => {
      const keys = options?.invalidateKeys;
      if (keys && keys.length > 0) {
        for (const key of keys) {
          queryClient.invalidateQueries({ queryKey: key });
        }
      } else {
        queryClient.invalidateQueries();
      }
    },
  });
}

export { apiFetch };
