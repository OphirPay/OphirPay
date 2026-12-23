// SPDX-License-Identifier: MIT

/**
 * Consolidated rate-limit store with pluggable backends.
 *
 * • In-memory            (dev / single instance)
 * • Redis over TCP       (Node runtime — `redis://` / `rediss://` REDIS_URL)
 * • Redis over HTTP/REST (any runtime, including edge — `https://` REDIS_URL
 *                         or REDIS_REST_URL, Upstash-compatible)
 *
 * The store is lazily initialised on first use.
 *
 * Why three backends: the global limit in `src/proxy.ts` runs on the Edge
 * runtime, where `ioredis` (a Node net client) cannot run. The rest of the
 * app runs on Node and *can* use `ioredis`. We therefore pick the transport
 * from the shape of `REDIS_URL`:
 *
 *   redis://…    → ioredis (Node only; edge falls back to in-memory)
 *   https://…    → fetch-based REST client (works on edge *and* Node)
 *
 * Set the matching token (`REDIS_TOKEN`, `REDIS_REST_TOKEN` or
 * `UPSTASH_REDIS_REST_TOKEN`) for hosted REST providers such as Upstash.
 * With neither configured the in-memory store is used, exactly as before.
 */

import { sanitizeRateLimitKey } from "@/lib/client-ip";
import { logger } from "@/lib/logger";

// ── Interface ──────────────────────────────────────────────────

export interface RateLimitResult {
  /** Whether this request is within the limit */
  allowed: boolean;
  /** Maximum requests allowed in the current window */
  limit: number;
  /** How many requests remain in the current window */
  remaining: number;
  /** Unix-ms timestamp when the window resets */
  resetAt: number;
}

export interface RateLimitStore {
  /**
   * Increment the counter for `key` and return the current state.
   *
   * @param key        Unique identifier (e.g. IP address)
   * @param windowMs   Sliding-window duration in milliseconds
   * @param maxRequests  Maximum allowed requests in the window
   */
  increment(key: string, windowMs: number, maxRequests: number): Promise<RateLimitResult>;

  /** Reset the counter for `key` (e.g. on auth success). */
  reset(key: string): Promise<void>;
}

/**
 * Seconds (rounded up) until the current window resets.
 *
 * Used to populate the `Retry-After` header on 429 responses so clients can
 * back off correctly. Never returns a negative value.
 */
export function getRetryAfterSeconds(result: RateLimitResult): number {
  return Math.max(0, Math.ceil((result.resetAt - Date.now()) / 1000));
}

// ── In-Memory Store ────────────────────────────────────────────

export class InMemoryRateLimitStore implements RateLimitStore {
  private store = new Map<string, { count: number; resetAt: number }>();

  async increment(key: string, windowMs: number, maxRequests: number): Promise<RateLimitResult> {
    const safeKey = sanitizeRateLimitKey(key);
    const now = Date.now();
    let entry = this.store.get(safeKey);

    if (!entry || entry.resetAt < now) {
      entry = { count: 0, resetAt: now + windowMs };
    }

    entry.count++;
    this.store.set(safeKey, entry);

    // Periodic cleanup — prevent unbounded memory growth under abuse
    if (this.store.size > 10_000) {
      for (const [k, v] of this.store) {
        if (v.resetAt < now) this.store.delete(k);
      }
    }

    const remaining = Math.max(0, maxRequests - entry.count);
    return {
      allowed: entry.count <= maxRequests,
      limit: maxRequests,
      remaining,
      resetAt: entry.resetAt,
    };
  }

  async reset(key: string): Promise<void> {
    this.store.delete(sanitizeRateLimitKey(key));
  }
}

// ── Redis Store (ioredis / node-redis, Node runtime) ───────────

export class RedisRateLimitStore implements RateLimitStore {
  // Lightweight Redis client interface — works with ioredis, node-redis, or Upstash
  constructor(
    private redis: {
      incr: (key: string) => Promise<number>;
      expire: (key: string, seconds: number) => Promise<unknown>;
      del: (key: string) => Promise<unknown>;
    }
  ) {}

  /**
   * In-memory fallback used when Redis is temporarily unreachable.
   * Shared across the lifetime of this store instance so rate-limit
   * counters survive individual Redis hiccups.
   */
  private fallback = new InMemoryRateLimitStore();

  /** Whether the last Redis call failed — used for logging hygiene. */
  private usingFallback = false;

  async increment(key: string, windowMs: number, maxRequests: number): Promise<RateLimitResult> {
    try {
      const safeKey = sanitizeRateLimitKey(key);
      const now = Date.now();
      const ttl = Math.ceil(windowMs / 1000);

      const count = await this.redis.incr(safeKey);
      if (count === 1) {
        await this.redis.expire(safeKey, ttl);
      }

      if (this.usingFallback) {
        this.usingFallback = false;
        logger.info("[rate-limit] Redis connection restored — resuming normal operation");
      }

      const remaining = Math.max(0, maxRequests - count);
      return {
        allowed: count <= maxRequests,
        limit: maxRequests,
        remaining,
        resetAt: now + windowMs,
      };
    } catch (err) {
      if (!this.usingFallback) {
        this.usingFallback = true;
        logger.warn("[rate-limit] Redis unavailable — falling back to in-memory store", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return this.fallback.increment(key, windowMs, maxRequests);
    }
  }

  async reset(key: string): Promise<void> {
    try {
      await this.redis.del(sanitizeRateLimitKey(key));
    } catch {
      // Silently ignore Redis errors
    }
  }
}

// ── Redis over HTTP/REST (edge-safe) ───────────────────────────
//
// Speaks the Upstash Redis REST protocol: the command is POSTed as a JSON
// array and the reply is `{ result }`. This is the only Redis transport that
// works on the Edge runtime, so it is what `src/proxy.ts` uses when an
// HTTP(S) REDIS_URL/REDIS_REST_URL is configured.

export interface HttpRedisRateLimitStoreOptions {
  /** REST endpoint, e.g. https://eu1-xxxx.upstash.io */
  url: string;
  /** Bearer token for hosted Redis (optional for local REST proxies). */
  token?: string;
  /** Injectable fetch (tests). Defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

export class HttpRedisRateLimitStore implements RateLimitStore {
  private readonly url: string;
  private readonly token?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: HttpRedisRateLimitStoreOptions) {
    this.url = opts.url.replace(/\/+$/, "");
    this.token = opts.token;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async command(command: (string | number)[]): Promise<unknown> {
    const response = await this.fetchImpl(this.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      },
      body: JSON.stringify(command),
    });

    if (!response.ok) {
      throw new Error(`Redis REST command failed with HTTP ${response.status}`);
    }

    const payload = (await response.json()) as {
      result?: unknown;
      error?: string;
    };
    if (payload.error) {
      throw new Error(`Redis REST error: ${payload.error}`);
    }
    return payload.result;
  }

  async increment(key: string, windowMs: number, maxRequests: number): Promise<RateLimitResult> {
    const safeKey = sanitizeRateLimitKey(key);
    const now = Date.now();
    const ttl = Math.ceil(windowMs / 1000);

    // INCR is atomic on the Redis side, so every replica observes the same
    // counter — this is what makes the limit global across instances.
    const count = Number(await this.command(["INCR", safeKey]));
    if (count === 1) {
      await this.command(["EXPIRE", safeKey, ttl]);
    }

    const remaining = Math.max(0, maxRequests - count);
    return {
      allowed: count <= maxRequests,
      limit: maxRequests,
      remaining,
      resetAt: now + windowMs,
    };
  }

  async reset(key: string): Promise<void> {
    await this.command(["DEL", sanitizeRateLimitKey(key)]);
  }
}

// ── Backend selection ──────────────────────────────────────────

const HTTP_REDIS_URL = /^https?:\/\//i;
const TCP_REDIS_URL = /^rediss?:\/\//i;

/** True when `url` is a remote HTTP(s) Redis REST endpoint (edge-safe). */
export function isHttpRedisUrl(url: string | undefined): boolean {
  return typeof url === "string" && HTTP_REDIS_URL.test(url);
}

/**
 * Resolve the HTTP/REST Redis endpoint from the environment.
 *
 * `REDIS_URL` is accepted when it is an http(s) URL, so the single documented
 * variable keeps working for hosted REST providers. Explicit
 * `REDIS_REST_URL` / `UPSTASH_REDIS_REST_URL` take precedence.
 */
export function getRedisRestConfig(): { url: string; token?: string } | null {
  const url =
    process.env.REDIS_REST_URL ||
    process.env.UPSTASH_REDIS_REST_URL ||
    (isHttpRedisUrl(process.env.REDIS_URL) ? process.env.REDIS_URL : undefined);
  if (!url) return null;

  return {
    url,
    token:
      process.env.REDIS_REST_TOKEN ||
      process.env.UPSTASH_REDIS_REST_TOKEN ||
      process.env.REDIS_TOKEN,
  };
}

/**
 * Synchronous backend selection, safe to call from the Edge runtime.
 *
 * Returns a REST-backed store when an HTTP Redis endpoint is configured and
 * the in-memory store otherwise. Never throws and never performs I/O, so it
 * is safe to run at module scope in middleware.
 */
export function createRateLimitStoreFromEnv(): RateLimitStore {
  const rest = getRedisRestConfig();
  if (rest) return new HttpRedisRateLimitStore(rest);
  return new InMemoryRateLimitStore();
}

// ── Singleton Lifecycle ────────────────────────────────────────

let _store: RateLimitStore | null = null;

/**
 * Return the current rate-limit store.
 *
 * Lazy-initialises from the environment on first use, so the Edge proxy
 * shares one store per instance (and shares *state* across instances when a
 * REST Redis endpoint is configured). Node callers should prefer running
 * `initRateLimitStore()` during bootstrap so ioredis can be used.
 */
export function getRateLimitStore(): RateLimitStore {
  if (!_store) {
    _store = createRateLimitStoreFromEnv();
  }
  return _store;
}

/** Replace the store at runtime (call during app bootstrap or in tests). */
export function setRateLimitStore(store: RateLimitStore): void {
  _store = store;
}

/**
 * Initialise the rate-limit store during Node startup.
 *
 * Preference order:
 *   1. HTTP/REST Redis (`https://…`) — works on every runtime.
 *   2. ioredis (`redis://…` / `rediss://…`) — Node runtime only.
 *   3. In-memory — single instance / no Redis.
 *
 * A failing Redis connection is non-fatal: we log and fall back to memory so
 * the app still boots. Call once from `src/instrumentation.ts`.
 */
export async function initRateLimitStore(): Promise<void> {
  const redisUrl = process.env.REDIS_URL;

  // 1. HTTP/REST Redis — usable from the Node runtime too.
  if (
    isHttpRedisUrl(redisUrl) ||
    process.env.REDIS_REST_URL ||
    process.env.UPSTASH_REDIS_REST_URL
  ) {
    _store = createRateLimitStoreFromEnv();
    logger.info("[rate-limit] Using Redis REST backend");
    return;
  }

  // 2. TCP Redis via ioredis (Node only; `ioredis` is an optional dep).
  if (redisUrl && TCP_REDIS_URL.test(redisUrl)) {
    try {
      // Dynamic import — ioredis is an optional dependency, absent on the edge.
      const RedisModule = await import("ioredis");
      const redis = new RedisModule.Redis(redisUrl, {
        maxRetriesPerRequest: 3,
        lazyConnect: true,
        enableOfflineQueue: false,
      });
      await redis.connect();
      _store = new RedisRateLimitStore(redis);
      logger.info("[rate-limit] Using Redis backend");
      return;
    } catch (err) {
      logger.warn("[rate-limit] Redis unavailable — falling back to in-memory store.", {
        error: String(err),
      });
    }
  }

  // 3. In-memory.
  _store = createRateLimitStoreFromEnv();
}

/** Rate limit window for CSP reports (1 minute in milliseconds, issue #1392). */
export const CSP_REPORT_RATE_LIMIT_WINDOW_MS = 60_000;

/** Maximum CSP violation reports allowed per client per minute (#1392). */
export const CSP_REPORT_RATE_LIMIT_MAX = 60;

/**
 * Payment export quota (per authenticated account).
 *
 * An export walks every matching payment in 250-row pages, so a retry loop or
 * a script can generate sustained database load far beyond a normal page
 * view. The limit is deliberately per-user (not per-IP) because API-key
 * clients share a single account and must share one bucket.
 */
export const PAYMENT_EXPORT_RATE_LIMIT_WINDOW_MS = 60_000;

/** Maximum payment exports allowed per account per window. */
export const PAYMENT_EXPORT_RATE_LIMIT_MAX = 20;

// ── API key lifecycle quotas (#1370) ───────────────────────────
//
// Creating and rotating API keys are privileged, low-frequency operations.
// Each call mints a credential and (for rotation) writes a replacement row, so
// an authenticated client stuck in a retry loop can inflate the ApiKey table
// and leave a trail of live credentials. A dedicated per-account bucket keeps
// that blast radius small without throttling the rest of the API.
//
// The bucket is deliberately shared by create *and* rotate: they cost the same
// and must not be usable as two independent escape hatches.

/** Sliding window for API-key create/rotate operations (1 hour). */
export const API_KEY_MUTATION_WINDOW_MS = 60 * 60 * 1000;

/** Maximum create/rotate operations per account per window. */
export const API_KEY_MUTATION_MAX = 10;

/** Maximum simultaneously active (unrevoked, unrotated, unexpired) keys. */
export const MAX_ACTIVE_API_KEYS = 5;

/** Maximum webhook endpoints a single account may register. */
export const MAX_WEBHOOKS_PER_USER = 20;

/** Maximum notification hooks a single account may register. */
export const MAX_HOOKS_PER_USER = 20;

export interface ApiKeyMutationQuota {
  /** Whether the operation may proceed. */
  allowed: boolean;
  /** The configured per-window maximum. */
  limit: number;
  /** Operations left in the current window (0 once exhausted). */
  remaining: number;
  /** Unix-ms timestamp when the window resets. */
  resetAt: number;
}

/**
 * Charge one API-key mutation (create or rotate) against the account's
 * hourly quota.
 *
 * Keyed by user id — the account is the tenant boundary in OphirPay, so two
 * sessions or API keys belonging to the same user share one bucket. Callers
 * must still authenticate first: the quota never replaces auth, it only
 * bounds authenticated abuse.
 *
 * @param userId Account to charge.
 * @param store  Injectable store (defaults to the process-wide backend).
 */
export async function consumeApiKeyMutationQuota(
  userId: string,
  store: RateLimitStore = getRateLimitStore()
): Promise<ApiKeyMutationQuota> {
  const result = await store.increment(
    `apikeys:mutation:${userId}`,
    API_KEY_MUTATION_WINDOW_MS,
    API_KEY_MUTATION_MAX
  );

  return {
    allowed: result.allowed,
    limit: API_KEY_MUTATION_MAX,
    remaining: result.remaining,
    resetAt: result.resetAt,
  };
}
