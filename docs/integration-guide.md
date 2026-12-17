# OphirPay Integration Guide

This guide helps developers integrate OphirPay's payment infrastructure into their own applications.

## Quick Start

### 1. Install Dependencies

```bash
git clone https://github.com/OphirPay/OphirPay.git
cd OphirPay
npm install
npx prisma generate
cp .env.example .env.local
# Edit .env.local with your configuration
npm run dev
```

### 2. Deploy Contracts (Testnet)

```bash
# Build and deploy both contracts
./scripts/deploy-all.sh <YOUR_TESTNET_SECRET_KEY>

# The script outputs contract IDs. Copy them to .env.local
NEXT_PUBLIC_CONTRACT_ID=...
NEXT_PUBLIC_EMITTER_CONTRACT_ID=...
```

### 3. Link Contracts (Ownership Is Set at Deploy Time)

The deploy script and `stellar contract deploy -- --owner <YOUR_PUBLIC_KEY>`
set ownership atomically during deployment via each contract's `__constructor`;
there is no separate `init` call.

```bash
# Link OphirPay to the Emitter for cross-contract orchestration:
stellar contract invoke \
  --id $NEXT_PUBLIC_CONTRACT_ID \
  --source <SECRET_KEY> \
  --network testnet \
  -- set_emitter --caller <YOUR_PUBLIC_KEY> --emitter $NEXT_PUBLIC_EMITTER_CONTRACT_ID

# Allow-list OphirPay as the event source on the Emitter (fail-closed until set):
stellar contract invoke \
  --id $NEXT_PUBLIC_EMITTER_CONTRACT_ID \
  --source <SECRET_KEY> \
  --network testnet \
  -- set_allowed_source --caller <YOUR_PUBLIC_KEY> --source $NEXT_PUBLIC_CONTRACT_ID
```

## Integration Patterns

## Retries and idempotency

Every mutation that creates a payment, batch, escrow, stream, scheduled
payment, recurring payment or payment request requires an `Idempotency-Key`
header. Send a value that is unique per logical operation and
**reuse it verbatim when retrying** — that is what makes the retry safe:

```typescript
const key = crypto.randomUUID(); // one per operation, not per attempt

async function createPayment(body: object) {
  const res = await fetch("/api/payments", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.OPHIRPAY_API_KEY}`,
      "Idempotency-Key": key,
    },
    body: JSON.stringify(body),
  });

  if (res.status === 409 && res.headers.get("Idempotency-Replay") === "true") {
    // The operation already happened: `res.json()` is the original response.
    return res.json();
  }
  if (res.status === 409) {
    // `Retry-After` — the first attempt is still in flight; back off.
  }
  return res.json();
}
```

Successful responses are cached for 24 hours. A repeat returns `409` with the
original body, `Idempotency-Replay: true` and `X-Original-Status: <code>`; a
concurrent duplicate returns `409` with `Retry-After` and
`code: OPERATION_IN_PROGRESS`. Never generate a new key for an automatic retry
— that is indistinguishable from a deliberate second payment.

`@ophirpay/client` generates a UUID per POST for you, and you can pass your own
via `client.createPayment(body, { idempotencyKey })` to make a retry in your own
code reuse it.

## Type-safe SDK (generated from the OpenAPI spec)

`docs/openapi.yaml` is the source of truth for the API. `@ophirpay/client` ships
types generated from it, so an integration cannot silently drift from the spec:
a renamed field, a new required body member or a changed status code shows up as
a TypeScript error instead of a runtime surprise.

```bash
npm run generate:sdk          # rewrite packages/ophirpay-client/*.generated.*
npm run generate:sdk -- --check   # fail if the committed output is stale (CI)
```

The generator writes three artefacts into `packages/ophirpay-client/`:

| File                        | Contents                                                                                                                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `operations.generated.js`   | Operation catalogue — method, path, summary, tags, whether a body is expected                                                                                                   |
| `operations.generated.d.ts` | `ApiOperation` / `ApiOperationName` for the catalogue                                                                                                                           |
| `api-types.generated.d.ts`  | An interface per `components.schemas` entry plus `ApiRequestBodies`, `ApiResponseBodies`, `ApiPathParams`, `ApiQueryParams` and `ApiHeaderParams`, each keyed by operation name |

### Typing a call

```ts
import type {
  ApiHeaderParams,
  ApiOperationName,
  ApiRequestBodies,
  ApiResponseBodies,
  PaymentEnvelopeResponse,
} from "@ophirpay/client";

// Every documented route is a member of ApiOperationName (99 at the time of
// writing), so a typo is a compile error rather than a 404.
const op: ApiOperationName = "postApiPayments";

// The request body is typed from the spec's requestBody schema…
const body: ApiRequestBodies[typeof op] = {
  amount: 125,
  assetCode: "XLM",
  destAddress: "GACNKEDGJYLLVQDXWYEEPB47Y3JEV5JNZ3RQANTJIVKKEOXX4NC4YWHU",
};

// …and the response is typed per status code.
type Created = ApiResponseBodies[typeof op]["201"];

const res = await fetch("/api/payments", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
  body: JSON.stringify(body),
});
const created = (await res.json()) as PaymentEnvelopeResponse;
```

Operations that take headers expose them through `ApiHeaderParams`, e.g.
`ApiHeaderParams["postApiBatches"]` is `{ "Idempotency-Key"?: string }`. Path and
query parameters work the same way (`ApiPathParams["getApiPaymentsId"]` is
`{ id: string }`), so a client wrapper can be generic:

```ts
async function call<N extends ApiOperationName>(
  name: N,
  init: { body?: ApiRequestBodies[N]; headers?: ApiHeaderParams[N] }
): Promise<ApiResponseBodies[N][keyof ApiResponseBodies[N]]> {
  /* … */
}
```

### Keeping the generated types current

CI regenerates from `docs/openapi.yaml` and fails when the committed artefacts
differ (`npm run generate:sdk -- --check`, wired into the typecheck job). After
editing the spec, run `npm run generate:sdk` and commit the regenerated files in
the same change; a hand-edited `*.generated.*` file is always overwritten.

## API Key Usage

The dashboard's **API Keys** view shows request totals for each key and its last-used time. The same data is available to an authenticated browser session through:

```http
GET /api/keys/stats?window=30d
```

`window` accepts `24h`, `7d`, or `30d` and defaults to `30d`. The response contains `keys`, where each item includes the key metadata, `total` (all recorded requests), and `window` (requests in the selected period). Only keys owned by the authenticated user are returned.

### Pattern 1: Record a Payment

```typescript
import { recordPayment } from "@/lib/contract-advanced";

const result = await recordPayment(
  payerPublicKey,
  payeePublicKey,
  amountInStroops,
  assetAddress, // "native" for XLM
  transactionHash,
  "Payment for services"
);

if (result.success) {
  console.log("Payment recorded:", result.txHash);
}
```

### Pattern 2: Create an Escrow

```typescript
const escrowId = await contract.create_escrow({
  depositor: payerKey,
  beneficiary: recipientKey,
  arbiter: null, // optional third-party dispute resolver
  amount: 10000000n, // in stroops
  asset: "native",
  deadline: Math.floor(Date.now() / 1000) + 86400, // 24h from now
  metadata: "Security deposit for apartment #42",
});
```

### Pattern 3: Listen to Events (SSE)

```typescript
const eventSource = new EventSource("/api/events");

eventSource.onmessage = (event) => {
  const payment = JSON.parse(event.data);
  console.log("New payment:", payment);
  // Update UI, trigger webhook, etc.
};
```

### Pattern 4: Register a Webhook

```typescript
import { registerHook } from "@/lib/contract-advanced";

await registerHook(
  subscriberPublicKey,
  "payment_recorded", // event type to subscribe to
  "https://my-server.com/hooks" // your webhook endpoint
);
```

Your endpoint receives HMAC-SHA256 signed payloads:

```http
POST /hooks HTTP/1.1
Content-Type: application/json
X-OphirPay-Signature: <hmac-sha256 hex>
X-OphirPay-Timestamp: 2026-08-06T12:00:00Z
X-OphirPay-Event: payment_recorded

{
  "event": "payment_recorded",
  "timestamp": "2026-08-06T12:00:00Z",
  "data": { "paymentId": 42, "amount": "10000000" },
  "signature": "<hmac-sha256 hex>"
}
```

The signature is HMAC-SHA256 (hex) over
`<X-OphirPay-Timestamp>.<payload with the signature field emptied>` — the
`signature` field is set to `""` (the key is kept) and re-serialized with
stable key order, using the secret returned when you registered the webhook.
Binding the timestamp into the signed input is what makes the
`X-OphirPay-Timestamp` header trustworthy for replay protection. The same
signature is mirrored in the `X-OphirPay-Signature` header for convenience.
Verify by recomputing over the exact canonical form:

```typescript
import { createHmac, timingSafeEqual } from "crypto";

const received = await request.json();
// Canonicalize: empty the signature field (keep the key, set it to "") and
// re-serialize with the received key order — matches buildSignedPayload.
const canonical = JSON.stringify({ ...received, signature: "" });
// The timestamp is part of the signed input.
const timestamp = request.headers.get("x-ophirpay-timestamp") ?? received.timestamp ?? "";
const expected = createHmac("sha256", yourSecret).update(`${timestamp}.${canonical}`).digest("hex");
const provided = request.headers.get("x-ophirpay-signature") ?? "";
const ok =
  provided.length === expected.length &&
  timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
```

Always compare with a constant-time comparison (`timingSafeEqual`), verify
against the **header** value, enforce the timestamp freshness window, and
reject requests missing a valid signature.
See [Webhook Signature Verification](webhook-verification.md) for the exact
canonical form, replay protection, and runnable Node/Python reference
implementations.

### Rotating your webhook secret

Secrets can be rotated from the Webhooks page (or via `PATCH /api/webhooks?id=...`).
Rotating revokes the previous secret **immediately** — the next delivery is
signed with the new secret, so any receiver still verifying with the old value
will reject it. Before rotating, make sure your endpoint's stored secret is easy
to update, and save the new secret right away: it is shown only once.

### Webhook Event Types

Payments emit lifecycle events as they progress through their lifecycle:

| Event               | Fired when                                               |
| ------------------- | -------------------------------------------------------- |
| `payment.created`   | A payment record is created                              |
| `payment.signed`    | The payment transaction has been signed                  |
| `payment.submitted` | The signed transaction has been submitted to the network |
| `payment.confirmed` | The submitted transaction has been confirmed on-chain    |
| `payment.completed` | The payment is fully settled/completed                   |
| `payment.failed`    | The payment failed                                       |

Batches, recurrences, and payment requests emit their own events
(`batch.*`, `recurrence.*`, `request.*`). Subscribe to any subset of these
event types when registering a webhook.

### Replaying Missed Events

If your endpoint was down during an outage, replay stored events from the
last 7 days:

```typescript
const res = await fetch("/api/webhooks/<webhook-id>/replay", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: "Bearer <api-key>",
    "x-csrf-token": "<csrf-token>",
  },
  body: JSON.stringify({
    since: "2026-08-19T00:00:00Z", // optional, clamped to 7-day window
    until: "2026-08-26T00:00:00Z", // optional, defaults to now
    limit: 50, // optional, max 100
  }),
});
const { data } = await res.json();
// { replayBatchId, selected, succeeded, failed, window }
```

Each replay attempt is recorded as a delivery. View history at
`GET /api/webhooks/<webhook-id>/deliveries` or in the Webhooks dashboard.

## Available Contract Functions

### Payments

| Function            | Description                                            |
| ------------------- | ------------------------------------------------------ |
| `record_payment`    | Record an off-chain payment on the Soroban ledger      |
| `get_payment`       | Get a payment by ID                                    |
| `get_payment_count` | Total payment count                                    |
| `cancel_payment`    | Cancel a payment record (owner only)                   |
| `atomic_spend`      | Validate spending limit THEN record payment atomically |

### Escrows

| Function         | Description                                 |
| ---------------- | ------------------------------------------- |
| `create_escrow`  | Lock tokens with deadline, optional arbiter |
| `release_escrow` | Owner releases to beneficiary               |
| `claim_escrow`   | Beneficiary claims after deadline           |
| `get_escrow`     | Get escrow by ID                            |

### Refunds

| Function                    | Description                            |
| --------------------------- | -------------------------------------- |
| `request_refund`            | Request a refund with reason code      |
| `approve_refund`            | Owner approves refund                  |
| `process_refund`            | Execute refund (transfers tokens back) |
| `get_refund`                | Get refund by ID                       |
| `get_reason_code_analytics` | Count refunds grouped by reason code   |

### Multisig

| Function                   | Description                        |
| -------------------------- | ---------------------------------- |
| `set_multisig_config`      | Configure N-of-M signers           |
| `propose_payment`          | Propose a payment needing approval |
| `approve_payment`          | Signer approves a proposal         |
| `execute_approved_payment` | Execute after threshold met        |

### Governance

| Function               | Description               |
| ---------------------- | ------------------------- |
| `configure_governance` | Set voting parameters     |
| `create_proposal`      | Create a DAO proposal     |
| `vote_on_proposal`     | Vote yes/no with weight   |
| `execute_proposal`     | Execute after voting ends |

### Admin

| Function              | Description                              |
| --------------------- | ---------------------------------------- |
| `pause` / `unpause`   | Circuit breaker                          |
| `emergency_pause_all` | Pause both OphirPay + Emitter atomically |
| `transfer_ownership`  | Two-step transfer with 24h timelock      |
| `accept_ownership`    | Accept pending ownership                 |
| `set_fee_config`      | Configure platform fees per operation    |

## Rate Limiting

API requests are rate limited per client IP to protect the service. When a
client exceeds the limit, the API responds with HTTP `429 Too Many Requests`.

### Response Shape

The 429 response uses the standard error envelope:

```json
{
  "success": false,
  "error": {
    "code": "RATE_LIMITED",
    "message": "Too many requests. Please try again later."
  },
  "timestamp": "2026-08-26T00:00:00.000Z"
}
```

### Headers

| Header                  | Description                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------- |
| `Retry-After`           | Seconds (integer) until the current window resets. Clients should wait this long before retrying. |
| `X-RateLimit-Limit`     | Maximum requests allowed in the current window.                                                   |
| `X-RateLimit-Remaining` | Requests remaining in the current window.                                                         |
| `X-RateLimit-Reset`     | Unix timestamp (seconds) when the window resets.                                                  |

The limit is configurable via the `RATE_LIMIT_RPM` environment variable
(default: 120 requests per minute per IP). Health (`/api/health`) and metrics
(`/api/metrics`) endpoints are excluded from rate limiting. The metrics
endpoint additionally requires `Authorization: Bearer $METRICS_TOKEN` — see
[Per-Endpoint Metrics](./metrics-endpoints.md).

### Backing Off

Respect the `Retry-After` header: wait at least the indicated number of seconds
before retrying. Repeatedly ignoring it will keep returning `429`. For bursty
workloads, implement exponential backoff starting from the `Retry-After` value.

## Environment Variables

| Variable                          | Required | Description                             |
| --------------------------------- | -------- | --------------------------------------- |
| `NEXT_PUBLIC_STELLAR_RPC_URL`     | Yes      | Soroban RPC endpoint                    |
| `NEXT_PUBLIC_STELLAR_HORIZON_URL` | Yes      | Horizon API endpoint                    |
| `NEXT_PUBLIC_CONTRACT_ID`         | Yes      | OphirPay contract address               |
| `NEXT_PUBLIC_EMITTER_CONTRACT_ID` | Yes      | Emitter contract address                |
| `NEXT_PUBLIC_DEMO_MODE`           | No       | Enable simulated TXs without real funds |
| `DATABASE_URL`                    | Yes      | PostgreSQL connection string            |
| `HOOK_SECRET`                     | No       | Webhook HMAC signing secret             |

## Testing

```bash
# Frontend tests (834)
npm test

# Contract unit tests
cd contracts/ophirpay && cargo test
cd contracts/emitter && cargo test

# Contract integration tests (Rust test harness)
cd contracts/ophirpay && cargo test --test integration_tests

# Live testnet RPC integration test suite
npm run test:testnet
# or: node scripts/testnet-integration.mjs

# E2E tests (71)
npx playwright test
```

## Need Help?

- [Open an issue](https://github.com/OphirPay/OphirPay/issues/new?template=bug_report.yml)
- [Read the architecture guide](./architecture.md)
- [Read the API endpoint conventions guide](./API_GUIDE.md) — the reference for adding or modifying API endpoints
- [View the mainnet deployment guide](./deployment-mainnet.md)
- [Check SUPPORT.md](../.github/SUPPORT.md)
