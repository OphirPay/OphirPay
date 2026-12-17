# @ophirpay/client

A small, dependency-free client for the [OphirPay](https://github.com/OphirPay/OphirPay)
payments API. Its operation catalogue is **generated from the committed
[`docs/openapi.yaml`](../../docs/openapi.yaml)**, so the client and the
published spec cannot drift.

## Install

The package is published from this repository. From a checkout:

```bash
npm install ./packages/ophirpay-client
```

## Use

```js
import { randomUUID } from "node:crypto";
import { OphirPayClient } from "@ophirpay/client";

const client = new OphirPayClient({
  baseUrl: "https://api.ophirpay.com",
  apiKey: process.env.OPHIRPAY_API_KEY,
});

// Reuse this key when retrying the same payment after a timeout.
const idempotencyKey = randomUUID();

const payment = await client.createPayment(
  {
    sourceAccountId: "GACZ7ZELCUC5YGJ6JHIVLEZNR3XKYKOVUWD6H3IRFPRZMALNUYJZQM2U",
    destAddress: "GACNKEDGJYLLVQDXWYEEPB47Y3JEV5JNZ3RQANTJIVKKEOXX4NC4YWHU",
    amount: 25,
    assetCode: "XLM",
  },
  { idempotencyKey }
);

const batch = await client.createBatch({ recipients: [/* … */] });
const status = await client.getPayment(payment.id);
```

The request body matches `createPaymentSchema` and the OpenAPI
`CreatePaymentRequest`: `amount`, `sourceAccountId`, and `destAddress` are
required, `assetCode` defaults to `XLM`, and `description`, `assetIssuer`,
`memo`, and `memoType` are optional.

Every mutation requires an `Idempotency-Key` header. Pass
`{ idempotencyKey }` as the second argument to `createPayment` (or
`createBatch`) to control it; when omitted, the client generates a fresh UUID
per call. If a call times out and you retry it, reuse the **same**
`idempotencyKey` so the server returns the original result instead of creating
a second payment.

`baseUrl` defaults to `OPHIRPAY_BASE_URL` (or `http://localhost:3000`) and
`apiKey` to `OPHIRPAY_API_KEY`, so CI only needs to set the environment.

## Webhook verification

`verifyWebhookSignature` mirrors the server's scheme — HMAC-SHA256 over
`<timestamp>.<body without the signature field>` — and enforces a replay
tolerance window:

```js
import { verifyWebhookSignature } from "@ophirpay/client";

const ok = verifyWebhookSignature({
  rawBody: req.rawBody, // exactly as received
  signature: req.headers["x-ophirpay-signature"],
  timestamp: req.headers["x-ophirpay-timestamp"],
  secret: process.env.OPHIRPAY_WEBHOOK_SECRET,
});
```

## Regenerating the catalogue

```bash
npm run generate:sdk      # rewrite operations.generated.* AND api-types.generated.d.ts
npm run generate:sdk -- --check   # fail if the committed output is stale (CI)
```

`api-types.generated.d.ts` types both sides of every documented operation:

```ts
import type { ApiRequestBodies, ApiResponseBodies, ApiHeaderParams } from "@ophirpay/client";

const body: ApiRequestBodies["postApiPayments"] = {
  sourceAccountId: "GACZ7ZELCUC5YGJ6JHIVLEZNR3XKYKOVUWD6H3IRFPRZMALNUYJZQM2U",
  destAddress: "GACNKEDGJYLLVQDXWYEEPB47Y3JEV5JNZ3RQANTJIVKKEOXX4NC4YWHU",
  amount: 25,
  assetCode: "XLM",
};
type Created = ApiResponseBodies["postApiPayments"]["201"];
const headers: ApiHeaderParams["postApiPayments"] = { "Idempotency-Key": crypto.randomUUID() };
```

Every entry is derived from `docs/openapi.yaml`, so a spec change that is not
regenerated fails CI (`generate:sdk -- --check`) rather than reaching an
integrator.

## Versioning

The client tracks the API's `info.version`. A breaking change to a path or
payload ships as a new major of the API and of the client; deprecated
operations stay documented in the spec and callable from the previous client
minor for at least one release cycle.
