# OphirPay API Endpoint Guide

This guide is the single reference for **adding new API endpoints** to
OphirPay. It documents the conventions every route must follow so that new
endpoints are consistent, secure, and maintainable.

> **Before you start:** read the [Contributing guide](../CONTRIBUTING.md) and
> the [Integration Guide](./integration-guide.md). Keep this page open while
> you implement — the [checklist](#checklist) at the end is the gate for
> merging.

---

## Table of Contents

1. [How API routes are organized](#1-how-api-routes-are-organized)
2. [Route handler skeleton](#2-route-handler-skeleton)
3. [Zod validation](#3-zod-validation)
4. [Error-handling pattern](#4-error-handling-pattern)
5. [Auth middleware usage](#5-auth-middleware-usage)
6. [Response envelope](#6-response-envelope)
7. [Rate-limit integration](#7-rate-limit-integration)
8. [Worked example](#8-worked-example)
9. [Testing your endpoint](#9-testing-your-endpoint)
10. [Interactive API Documentation & OpenAPI Explorer](#10-interactive-api-documentation--openapi-explorer)
11. [Checklist](#checklist)

---

## 1. How API routes are organized

Every HTTP endpoint lives in `src/app/api/`, one directory per resource:

```
src/app/api/
├── payments/
│   ├── route.ts          # GET /api/payments, POST /api/payments
│   └── [id]/
│       └── route.ts      # GET /api/payments/:id, PATCH /api/payments/:id, DELETE /api/payments/:id
├── webhooks/
│   ├── route.ts
│   └── [id]/route.ts
└── <your-resource>/
    ├── route.ts          # collection: GET (list), POST (create)
    └── [id]/route.ts     # item: GET, PATCH, DELETE (only if needed)
```

Conventions:

- **File name must be exactly `route.ts`** — Next.js App Router maps the
  directory path to the URL. A sub-directory `[id]` creates a dynamic segment.
- **Export HTTP verbs as named exports**: `export async function GET(req)`,
  `POST`, `PATCH`, `DELETE`. Next.js calls the matching export.
- **One resource per directory.** Shared logic (validation schemas, helpers)
  lives in `src/lib/`, never duplicated across routes.
- **Never put business logic in the route file.** The handler should parse →
  validate → authorize → delegate to `src/lib/` helpers → respond.
- Every file starts with the SPDX header `// SPDX-License-Identifier: MIT`.

The public contract of every endpoint is documented in
[`docs/openapi.yaml`](./openapi.yaml) — update it whenever you add or change a
route (see the [checklist](#checklist)).

---

## 2. Route handler skeleton

Every handler follows the same shape:

```ts
// src/app/api/<resource>/route.ts
// SPDX-License-Identifier: MIT

import { z } from "zod";
import prisma from "@/lib/prisma";
import { getAuthContext } from "@/lib/auth-session";
import {
  successResponse,
  validationError,
  unauthorizedError,
  handleApiError,
} from "@/lib/api-response";

export const GET = apiRoute(
  {
    name: "GET /api/counterparties",
    querySchema: counterpartyQuerySchema,
  },
  async (request, { auth, query }) => {
    const where: any = { userId: auth.userId };
    if (query.search) {
      where.name = { contains: query.search, mode: "insensitive" };
    }

    const items = await prisma.counterparty.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: query.limit,
    });

    return successResponse(items, { limit: query.limit });
  }
);
```

The try/catch around the whole body is **mandatory** — `handleApiError` is what
turns unexpected failures into consistent, masked error responses instead of
unhandled 500s.

---

## 3. Zod validation

All input validation uses [Zod](https://zod.dev) (already a dependency — do not
add another validation library).

### Where schemas live

- Reusable request/query schemas go in **`src/lib/validation-schemas.ts`**.
- Small, one-off schemas may be defined inline in the route file, but prefer
  the shared module so schemas are unit-testable and reusable.

### Validating a request body

```ts
const body = await request.json();
const parsed = myCreateSchema.safeParse(body);
if (!parsed.success) return validationError(parsed.error);
// parsed.data is fully typed
```

Never use `parse()` (throws) or trust unvalidated JSON. `safeParse` + an early
`return validationError(...)` keeps errors uniform.

### Validating query parameters

Query params arrive as strings. Coerce them in the schema with
`z.coerce` so numbers/booleans validate correctly:

```ts
export const paginationSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.string().optional(),
  search: z.string().optional(),
});

const parsed = paginationSchema.safeParse({
  page: searchParams.get("page"),
  limit: searchParams.get("limit"),
  status: searchParams.get("status"),
  search: searchParams.get("search"),
});
if (!parsed.success) return validationError(parsed.error);
```

> `validationError(err)` returns `400` with
> `{ success: false, error: { code: "VALIDATION_ERROR", message, details } }`
> where `details` is an array of `{ path, message }` per issue — clients can
> render field-level errors directly.

---

## 4. Error-handling pattern

All error responses are produced by helpers in **`src/lib/api-response.ts`**.
Never hand-roll an error body.

| Helper                         | HTTP   | When to use                                         |
| ------------------------------ | ------ | --------------------------------------------------- |
| `validationError(zodError)`    | 400    | Zod `safeParse` failed                              |
| `badRequestError(message)`     | 400    | Malformed/unsupported request (not schema-shaped)   |
| `unauthorizedError(message?)`  | 401    | No/invalid session or API key                       |
| `notFoundError(resource?)`     | 404    | Resource does not exist                             |
| `conflictError(message)`       | 409    | State conflict (e.g. duplicate, invalid transition) |
| `rateLimitError(message?)`     | 429    | Route-level limit exceeded                          |
| `serverError(message?)`        | 500    | Unexpected failure (message masked in prod)         |
| `handleApiError(err, context)` | varies | **Always** in `catch`                               |

`handleApiError` is the single entry point for unexpected errors:

- **Zod errors** → 400 with a joined message
- **Prisma errors** → correct status via `src/lib/prisma-errors.ts`
  (404 for missing records, 409 for unique conflicts, 503 for unavailable DB, …)
- **Anything else** → 500, with the real message **masked in production**
  (`"An unexpected error occurred."`) while staying detailed in development

Error codes are centralized in **`src/lib/error-codes.ts`** (`ERROR_CODES`) —
reuse them instead of inventing new strings.
For the full code/status lookup and notes on runtime messages, see the
[API error code reference](./API_ERRORS.md).

---

## 5. Auth middleware usage

OphirPay has two authentication modes, both resolved by one function:

### `getAuthContext(request)` — the default (recommended)

From `@/lib/auth-session`. Resolves either:

1. A **wallet session cookie** (browser UI) → `{ userId, publicKey }`
2. An **API key** (`Authorization: Bearer <key>` or `X-API-Key: <key>` header,
   machine-to-machine) → `{ userId, keyId }`

```ts
const auth = await getAuthContext(request);
if (!auth) {
  return unauthorizedError("Authentication required. Connect your wallet or provide an API key.");
}
// auth.userId — always scope queries to this!
```

**Every route that reads or writes user data must use `getAuthContext` and
scope all queries to `auth.userId`.** Never expose another user's records.

### API-key-only routes

If a route is meant strictly for machine-to-machine callers, use
`src/lib/api-auth.ts`:

```ts
import { requireAuth, withApiAuth } from "@/lib/api-auth";

// Option A — wrapper (when the handler doesn't need the key identity)
export const GET = withApiAuth(async (request) => { ... });

// Option B — inside the handler (when you need userId/keyId)
const auth = await requireAuth(request);
if (!("userId" in auth)) return auth; // auth is an error Response
```

#### API Key Format & Entropy (#1397)

All generated API keys follow a standardized, cryptographically secure structure:

```text
op_{env}_{32_hex_bytes}_{4_byte_crc}
```

- **Prefix**: `op_live_` for production or `op_test_` for sandbox/test environments.
- **Random Payload**: 32 cryptographically secure random bytes rendered as 64 hexadecimal characters, delivering 256 bits of Shannon entropy.
- **Checksum**: 4-byte CRC32 (IEEE 802.3 standard) rendered as 8 hexadecimal characters, computed over `op_{env}_{payload}`.
- **Edge Pre-Validation**: The edge middleware (`src/proxy.ts`) validates the key structure and CRC32 checksum before routing to database authentication, dropping malformed probes immediately with `401 Unauthorized` without database overhead.

### Safe Database Queries & SQL Injection Prevention (#1396)

All database operations must use parameterized queries:

- **Prisma Client methods**: `prisma.<model>.findMany()`, `findUnique()`, `create()`, etc. are strongly preferred and fully parameterized.
- **Raw SQL queries**: If raw SQL is required, always use tagged template literals (`prisma.$queryRaw`...`` or `Prisma.sql`...``). Variables passed into the template expressions are bound as SQL parameters by Prisma's query engine.
- **Prohibited Patterns**:
  - Never use `$queryRawUnsafe` or `$executeRawUnsafe` in application routes.
  - Never concatenate raw strings inside SQL query builders (e.g. `prisma.$queryRaw("SELECT * WHERE date >= '" + date + "'")`).
- **CI Gate**: Enforced on every PR via `npm run check:sql` and CI pipeline verification.

---

## 6. Response envelope

Every response — success or error — uses a consistent envelope.

### Success

```ts
successResponse(data, meta?, status = 200, cacheHeader?)
// → 200 { "success": true, "data": <payload>, "meta": { "timestamp": "...", ...meta } }
```

- `data` is the payload (object or array).
- `meta` is optional and reserved for pagination metadata
  (`{ page, limit, total, nextCursor, hasMore, ... }`) and the auto-added
  `timestamp`.
- Pass a `cacheHeader` (e.g. `"public, max-age=300"`) only for genuinely
  cacheable, authenticated-safe responses.
- Values are passed through `jsonSafe`, which serializes `BigInt` and `Date`
  safely — never `JSON.stringify` Prisma rows yourself.

```ts
return successResponse(payments, { page, limit, total }); // 200 list
return successResponse(payment, undefined, 201); // 201 created
```

### Error

```ts
// produced by the helpers in §4
{ "success": false, "error": { "code": "VALIDATION_ERROR", "message": "...", "details": [...] }, "timestamp": "..." }
```

Clients check `success` first; `code` is stable for programmatic handling.

### Idempotent mutations (`Idempotency-Key`) #1440

Every POST route that moves (or prepares) funds — `/api/payments`,
`/api/batches`, `/api/escrows`, `/api/streams` — **requires** an
`Idempotency-Key` header. Use one value per logical operation and reuse it when
retrying:

```http
POST /api/payments
Idempotency-Key: 42ce12b8-4d15-4a34-8f52-7b2136a84462
Content-Type: application/json

{ "amount": 25, "sourceAccountId": "G...", "destAddress": "G..." }
```

In a route, the guards live in `src/lib/api-route.ts`:

```ts
const idempotency = requireIdempotencyKey(request); // 400 when absent/short
if (!idempotency.ok) return idempotency.response;

return withIdempotency(request, { userId: auth.userId, key: idempotency.key }, async () => {
  return successResponse(await createTheThing(), undefined, 201);
});
```

| Situation                                              | Response                                                                               |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| No key, or shorter than 8 / longer than 255 characters | `400` before any work                                                                  |
| First successful request                               | Normal `2xx`; its status and body are cached for **24 h**                              |
| Repeat after completion                                | `409` + the **original body**, `Idempotency-Replay: true`, `X-Original-Status: <code>` |
| Repeat while the first is still running                | `409` + `Retry-After`, code `OPERATION_IN_PROGRESS`                                    |
| Route failed (non-2xx / threw)                         | Lease released immediately — retry with the same key                                   |

The cache is Redis-backed (`src/lib/idempotency.ts`); without Redis the route
still runs, and each route keeps its durable guard where it has one (batches
rely on the `(userId, idempotencyKey)` unique index).

### Keyset & Cursor-Based Pagination (#1361)

For deep collections (such as `/api/audit-log` or enterprise payment lists), offset pagination (`skip`/`take`) causes performance degradation on Postgres. Keyset cursor-based pagination uses indexed columns (`createdAt`, `id`) with `cursor: { id }` and `take: limit + 1`:

```json
{
  "success": true,
  "data": [...],
  "nextCursor": "cuid_xyz",
  "hasMore": true,
  "meta": {
    "limit": 20,
    "nextCursor": "cuid_xyz",
    "hasMore": true
  }
}
```

#### Usage Example (`GET /api/audit-log`)

- First page (descending order by timestamp):
  ```bash
  GET /api/audit-log?source=db&limit=20&order=desc
  ```
- Subsequent page using `nextCursor`:
  ```bash
  GET /api/audit-log?source=db&limit=20&order=desc&cursor=cuid_xyz
  ```
- Directional sorting is supported via `order=asc` or `order=desc`.
- When `hasMore` is `false`, `nextCursor` resolves to `null`.

`GET /api/requests` uses the same keyset contract with `limit` defaulting to
`50` (max `100`) and `orderBy: [{ createdAt: "desc" }, { id: "desc" }]`.
Legacy callers can still send `page` + `limit` for offset metadata; combining
`page` and `cursor`, or sending a malformed cursor (`INVALID_CURSOR`), returns
`400`. The requests page consumes `meta.nextCursor`/`meta.hasMore` via an
infinite query with a "Load more" control.

---

## 7. Rate-limit integration

Rate limiting is enforced **globally at the proxy layer** in
[`src/proxy.ts`](../src/proxy.ts) for every `/api/*` path — you do **not** need
to add per-route limiting for the common case.

How it works:

- **Per-IP sliding window**: `X` requests per minute per client IP
  (`RATE_LIMIT_RPM` env var, default `120`).
- **Exempt paths**: `/api/health` and `/api/metrics` are never throttled
  (monitoring endpoints are hit frequently by orchestrators). `/api/metrics`
  is still **authenticated** — it requires `Authorization: Bearer
$METRICS_TOKEN` (see [Per-Endpoint Metrics](./metrics-endpoints.md)).
- **Headers** on every API response:
  `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`.
- **On exceed**: `429` with `Retry-After` and body
  `{ success: false, error: { code: "RATE_LIMITED", ... } }`.
- **Backends**: in-memory by default (per-instance). `REDIS_URL` selects a
  distributed store, and its **scheme** selects the transport (see
  `src/lib/rate-limit.ts`):
  - `redis://` / `rediss://` → `ioredis`, **Node runtime only**. The global
    limit in `src/proxy.ts` runs on the Edge runtime and cannot use it, so it
    stays per-instance; the route-level buckets (auth, lookup) do share state.
  - `https://` (Upstash-compatible REST) → shared by **every** replica on both
    runtimes, including the global edge limit. Set `REDIS_TOKEN` for hosted
    providers.

  With `REDIS_URL` unset, every limit is per-instance in memory.

### When to add route-level limits

Only add an explicit check inside a handler when a specific route needs a
**stricter** limit than the global one (e.g. an expensive or abuse-prone
operation), or when it must be keyed by the authenticated user rather than IP:

```ts
import { getRateLimitStore } from "@/lib/rate-limit";
import { rateLimitError } from "@/lib/api-response";

const result = await getRateLimitStore().increment(
  `user:${auth.userId}:<operation>`,
  60_000, // window
  10 // max per window
);
if (!result.allowed) return rateLimitError();
```

If you add such a limit, document it in the endpoint's OpenAPI description and
mention it in the PR.

### Per-user resource caps

Endpoints that create rows also enforce per-account caps so a single user
cannot exhaust storage or downstream delivery capacity. The cap constants live
next to the rate-limit configuration in `src/lib/rate-limit.ts`, and the
check-then-insert runs inside a Prisma `Serializable` transaction wrapped with
`runSerializableTransaction` (`src/lib/resource-limits.ts`), which retries
`P2034` serialization failures so parallel requests cannot race past the cap.

| Resource           | Endpoint             | Constant                | Cap |
| ------------------ | -------------------- | ----------------------- | --- |
| Active API keys    | `POST /api/keys`     | `MAX_ACTIVE_API_KEYS`   | 5   |
| Webhooks           | `POST /api/webhooks` | `MAX_WEBHOOKS_PER_USER` | 20  |
| Notification hooks | `POST /api/hooks`    | `MAX_HOOKS_PER_USER`    | 20  |

When a cap is reached the API returns `409 Conflict` with
`error.code: "CONFLICT"` and an actionable message telling the caller to delete
or deactivate an existing resource before creating another. Callers should not
retry blindly; they must free a slot first.

---

## 8. Worked example

Below is a complete, copy-pasteable endpoint: `GET/POST /api/counterparties` —
a per-user list of saved payment counterparties. It demonstrates every
convention in this guide: file structure, Zod validation, error handling, auth,
response envelope, and (route-level) rate limiting.

### Step 1 — Schema (`src/lib/validation-schemas.ts`)

```ts
// Add to src/lib/validation-schemas.ts

export const createCounterpartySchema = z.object({
  name: z.string().min(1, "Name is required").max(100),
  stellarAddress: stellarAddress, // existing G… address validator
  memo: z.string().max(28).optional(),
});

export const counterpartyQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().optional(),
});
```

### Step 2 — Route (`src/app/api/counterparties/route.ts`)

```ts
// SPDX-License-Identifier: MIT

import prisma from "@/lib/prisma";
import { getAuthContext } from "@/lib/auth-session";
import {
  successResponse,
  validationError,
  unauthorizedError,
  handleApiError,
} from "@/lib/api-response";
import { getRateLimitStore } from "@/lib/rate-limit";
import { createCounterpartySchema, counterpartyQuerySchema } from "@/lib/validation-schemas";

export const GET = apiRoute(
  {
    name: "GET /api/counterparties",
    querySchema: counterpartyQuerySchema,
  },
  async (request, { auth, query }) => {
    const where: any = { userId: auth.userId };
    if (query.search) {
      where.name = { contains: query.search, mode: "insensitive" };
    }

    const items = await prisma.counterparty.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: query.limit,
    });

    return successResponse(items, { limit: query.limit });
  }
);

export const POST = apiRoute(
  {
    name: "POST /api/counterparties",
    bodySchema: createCounterpartySchema,
  },
  async (request, { auth, body }) => {
    try {
      // Stricter per-user limit than the global per-IP one (example of §7)
      const rate = await getRateLimitStore().increment(
        `user:${auth.userId}:counterparties`,
        60_000,
        30
      );
      if (!rate.allowed) {
        return errorResponse("RATE_LIMITED", "Too many requests", 429);
      }

      const item = await prisma.counterparty.create({
        data: {
          ...body,
          userId: auth.userId,
        },
      });

      return successResponse(item, undefined, 201);
    } catch (err) {
      return handleApiError(err, "POST /api/counterparties");
    }
  }
);
```

> Note the `where` filter is always scoped to `auth.userId` — the single most
> important security rule in this codebase.

### Step 3 — Document it (`docs/openapi.yaml`)

Add the path and schemas under `paths:` and `components.schemas:`, following
the existing `Payments` entries, then reference the response schemas. See
[`docs/openapi.yaml`](./openapi.yaml) for the shape.

### Step 4 — Test it

See [§9](#9-testing-your-endpoint). At minimum, cover: unauthenticated → 401,
invalid body → 400 with `VALIDATION_ERROR`, valid create → 201 with the
envelope, and list → 200 scoped to the user.

---

## 9. Testing your endpoint

Every new endpoint ships with unit tests (Definition of Done for every issue):

- Place tests in `src/__tests__/` as `*.test.ts` (Vitest, already configured).
- **Mock the data layer and auth** so tests never touch a real database:

```ts
// src/__tests__/counterparties.test.ts
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  default: { counterparty: { findMany: vi.fn(), create: vi.fn() } },
}));

vi.mock("@/lib/auth-session", () => ({
  getAuthContext: vi.fn(),
}));

import { GET, POST } from "@/app/api/counterparties/route";
import prisma from "@/lib/prisma";
import { getAuthContext } from "@/lib/auth-session";

const mockedAuth = vi.mocked(getAuthContext);
const mockedFindMany = vi.mocked(prisma.counterparty.findMany);

beforeEach(() => {
  mockedAuth.mockResolvedValue({ userId: "user-1" });
  vi.clearAllMocks();
});

describe("GET /api/counterparties", () => {
  it("returns 401 without auth", async () => {
    mockedAuth.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/counterparties"));
    expect(res.status).toBe(401);
  });

  it("lists the authenticated user's counterparties", async () => {
    mockedFindMany.mockResolvedValue([]);
    const res = await GET(new Request("http://localhost/api/counterparties"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(prisma.counterparty.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1" } })
    );
  });
});
```

Then run the full gate:

```bash
npm run typecheck   # tsc --noEmit
npm run lint        # eslint .
npm test            # vitest run
```

---

## 10. Interactive API Documentation & OpenAPI Explorer

OphirPay provides built-in interactive OpenAPI documentation and a live testing playground directly within the application:

- **Interactive Explorer Route**: `/docs/api` (implemented in `src/app/docs/api/page.tsx` and `src/app/docs/api/ApiDocsClient.tsx`).
- **Raw OpenAPI JSON Spec Route**: `/api/openapi.json` (implemented in `src/app/api/openapi.json/route.ts`).
- **Committed Specification**: [`docs/openapi.yaml`](./openapi.yaml).

### Key Features

1. **Interactive "Try It Out"**: Directly test endpoints against Stellar Testnet nodes (`https://soroban-testnet.stellar.org`, `https://horizon-testnet.stellar.org`), local development (`http://localhost:3000`), or production APIs.
2. **Strict CSP Compliance**: Built with native Next.js App Router components without external script injections or un-nonced inline scripts, strictly complying with the CSP policy in `src/proxy.ts`.
3. **Automated Drift Protection**: CI guards verify bidirectional conformance (`src/__tests__/openapi-conformance.test.ts`) and ensure all client SDK packages are up to date (`node scripts/generate-api-client.mjs --check`).

---

## Checklist

Use this checklist before opening (or requesting review of) a PR that adds or
changes an API endpoint:

**Structure**

- [ ] Route file is `src/app/api/<resource>/route.ts`
- [ ] File starts with `// SPDX-License-Identifier: MIT`
- [ ] Handlers use the `apiRoute` wrapper from `src/lib/api-route.ts`
- [ ] Business logic lives in `src/lib/`, not in the route file

**Validation & Wrapper**

- [ ] Schema validation is passed via `bodySchema` and `querySchema` to `apiRoute`
- [ ] Exemptions for Auth or CSRF explicitly set `auth: "opt-out"` or `csrf: "opt-out"`

**Auth & security**

- [ ] Every query scoped to `ctx.auth.userId` (or `keyId`) — no cross-user reads
- [ ] Client-supplied `userId`/ownership fields are ignored in favor of auth context

**Errors & Responses**

- [ ] Return standard helpers from `src/lib/api-response.ts` (e.g. `successResponse`)

**Rate limiting & Testing**

- [ ] `docs/openapi.yaml` updated with the new/changed path and schemas
- [ ] Unit tests added in `src/__tests__/`
