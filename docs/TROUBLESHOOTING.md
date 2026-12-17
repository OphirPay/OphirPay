# 🧰 OphirPay Troubleshooting Guide

> Common setup and network errors — with **symptom → cause → resolution** for each.
> If your issue isn't here, search the [issues](https://github.com/OphirPay/OphirPay/issues)
> and open a new one with the error message, your network (`TESTNET`/`PUBLIC`),
> and the commands you ran.

**Quick links:** [Setup & environment](#-setup--environment) · [Funding (friendbot)](#-funding-friendbot) · [RPC & network](#-rpc--network) · [Trustlines](#-trustlines) · [Wallet rejections](#-wallet-rejections) · [App runtime](#-app-runtime) · [Live events (SSE)](#-live-events-sse) · [Prometheus alert runbooks](#-prometheus-alert-runbooks)

---

## 🔧 Setup & environment

### 1. Freighter not detected

**Symptom**: The wallet button does nothing, or you see an "install Freighter" prompt even though you have the extension installed.

**Cause**: The Freighter extension is not installed, is not unlocked, or the page was loaded before the extension injected its API into the page.

**Resolution**:

1. Install Freighter from the [official extension store](https://freighter.app) (Chrome/Edge/Firefox).
2. Unlock it with your password and make sure you have a funded account selected.
3. Refresh the page — the wallet API is injected at page load, so a reload is required after installing/unlocking.
4. If it still fails, open the browser console and look for an `isConnected` error, then retry.

### 2. Rust wasm32 target missing

**Symptom**: `cargo build` fails for the contracts with an error like `target may not be installed` / `no such file or directory ... wasm32v1-none`, or the WASM reproducibility check in CI cannot compile the contract.

**Cause**: The contract targets `wasm32v1-none`, but that Rust target is not installed on your toolchain.

**Resolution**: Install the target with rustup, then rebuild:

```bash
rustup target add wasm32v1-none
cargo build --target wasm32v1-none --release
```

### 3. Prisma migration errors

**Symptom**: `next build` or `npm run dev` fails at the Prisma step — e.g. `P1001`/`P1000` connection errors, `table does not exist`, or `Schema not found`.

**Cause**: The database is unreachable (`DATABASE_URL` unset/wrong), the client is out of sync with `prisma/schema.prisma`, or pending migrations were never applied.

**Resolution**:

1. Verify `DATABASE_URL` is set in `.env.local` (and `DATABASE_PROVIDER` is `postgresql` for production, `sqlite` for local dev).
2. Apply the schema to your database: `npx prisma db push`.
3. Regenerate the client: `npx prisma generate`.
4. Re-run the build. If migrations exist, prefer `npx prisma migrate deploy` over `db push` in production.

### 4. WASM build failures

**Symptom**: Contract build fails during `npm run build` or the contracts CI job — e.g. `linker 'wasm-ld' not found` or `error: failed to load bitcode`.

**Cause**: The `wasm32v1-none` target or the wasm linker is missing, or the build was invoked without the `--release` profile that the contracts require.

**Resolution**:

```bash
rustup target add wasm32v1-none
cargo build --target wasm32v1-none --release
```

If `wasm-ld` is missing, install a wasm-capable LLD via your package manager or rustup component, then retry.

### 5. Node version mismatch

**Symptom**: `npm install` or `npm run dev` fails with engine errors, or the app behaves differently than CI (which passes).

**Cause**: Your local Node version differs from the pinned version in `.nvmrc` / `.node-version` / `package.json` `engines`.

**Resolution**: Switch to the pinned version:

```bash
nvm use          # reads .nvmrc
node -v          # confirm it matches the engines field in package.json
npm ci
```

### 6. Port conflicts

**Symptom**: Starting the dev server or the WebSocket event server fails with `EADDRINUSE`, or `npm run dev` prints `Port 3000 is in use`.

**Cause**: Another process is already listening on the default port (3000 for Next.js, 8787 for the event WebSocket server).

**Resolution**:

1. Find the offender: `lsof -i :3000` (macOS/Linux) or `netstat -ano | findstr :3000` (Windows), then kill it.
2. Or run on a different port: `npm run dev -- -p 3001`.
3. For the events server, set `EVENTS_WS_PORT` (default `8787`) to a free port.

### `npm install` fails or hangs

**Symptom**: `npm install` errors out, or the install never finishes.

**Cause**: Lockfile out of sync, registry/network issue, or a platform-specific dependency.

**Resolution**:

1. Delete `node_modules` and re-run `npm ci` (uses the committed lockfile): `rm -rf node_modules && npm ci`.
2. If you changed dependencies, run `npm install` and **commit the updated `package-lock.json`**.
3. Check `npm config get registry` is a reachable registry (default `https://registry.npmjs.org/`).

### `ENOENT: no such file or directory, open '.env'` / `NEXT_PUBLIC_*` values missing

**Symptom**: App starts but env-driven features are blank or error at runtime.

**Cause**: No `.env.local` / `.env.production` file.

**Resolution**: `cp .env.example .env.local` and fill in the required values (see the [Deployment Guide](DEPLOYMENT.md#environment-variables)). Restart the dev server — Next.js caches env at boot.

### `AUTH_SECRET is not set` at login

**Symptom**: Login/session endpoints fail with an auth error.

**Cause**: Missing session-signing secret.

**Resolution**: Generate one and set it: `echo "AUTH_SECRET=$(openssl rand -hex 32)" >> .env.local`. Restart.

### `next build` fails after switching branches

**Symptom**: Build errors referencing stale code or missing modules.

**Cause**: Stale `.next` cache or leftover `node_modules` from another branch.

**Resolution**: `rm -rf .next node_modules && npm ci && npm run build`.

---

## 💰 Funding (friendbot)

### Friendbot returns an error or the account stays at 0 XLM

**Symptom**: `friendbot.stellar.org` request fails, or the account balance stays 0 after funding.

**Cause**: You requested funds for the **wrong network** (friendbot only funds **testnet**), the address is malformed, or the account already has funds (friendbot refuses duplicates).

**Resolution**:

1. Only use friendbot on **testnet**: `curl "https://friendbot.stellar.org?addr=<PUBLIC_KEY>"`.
2. Verify the address is a valid Stellar `G…` strkey (56 chars).
3. Check the balance via Horizon: `curl -s "https://horizon-testnet.stellar.org/accounts/<PUBLIC_KEY>" | jq '.balances[] | select(.asset_type=="native") | .balance'`.
4. If it says the account already exists, it is funded — just poll Horizon until the balance appears.

### `Insufficient funds` on testnet

**Symptom**: Any transaction fails with `Insufficient funds` / `op_underfunded`.

**Cause**: The signing account has no XLM; on **testnet** it wasn't friendbot-funded.

**Resolution**: Fund it (friendbot for testnet, exchange for mainnet — **there is no friendbot on mainnet**), then wait a few seconds for the ledger to confirm before retrying.

### `Insufficient funds` on mainnet

**Symptom**: Deployment or payment fails with insufficient funds.

**Cause**: Mainnet accounts must be funded with **real XLM**; there is no friendbot.

**Resolution**: Send XLM from an exchange or funded wallet to the account, confirm the balance via `https://horizon.stellar.org/accounts/<PUBLIC_KEY>`, and budget ≥ 100 XLM for contract deployment (see the [Mainnet Runbook](MAINNET_RUNBOOK.md#01-funding)).

---

## 🌐 RPC & network

### `failed to send HTTP request` / RPC timeout

**Symptom**: API routes or the CLI hang, then fail with a request/connection error.

**Cause**: Soroban RPC endpoint unreachable, wrong URL, or a firewall/proxy issue.

**Resolution**:

1. Verify the endpoint responds: `curl -s -X POST https://soroban-testnet.stellar.org:443 -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}'`.
2. Check `NEXT_PUBLIC_STELLAR_RPC_URL` (testnet: `https://soroban-testnet.stellar.org:443`, mainnet: `https://soroban.stellar.org:443`).
3. Check [status.stellar.org](https://status.stellar.org) for an outage.
4. Retry — transient timeouts are normal; the app retries automatically.

### Configuring RPC fallbacks (failover)

**Symptom**: You want Soroban calls to survive a primary RPC outage, or you need to know why a configured fallback is being ignored.

**Cause**: Failover is driven by a per-network default list plus an optional override; fallbacks on a different network are rejected.

**Resolution**:

1. **Per-network defaults**: When `STELLAR_RPC_FALLBACK_URLS` is unset, the app builds a fallback list for the configured `NEXT_PUBLIC_STELLAR_NETWORK` — testnet primaries only get other **testnet** providers, and public/mainnet primaries only get other **mainnet** providers. No default fallback is ever on a different network.
2. **Override**: Set `STELLAR_RPC_FALLBACK_URLS` to a comma-separated list of RPC URLs (see `.env.example`), e.g.:
   ```bash
   STELLAR_RPC_FALLBACK_URLS="https://rpc-provider-a.example.com,https://rpc-provider-b.example.com"
   ```
   Restart the server after changing it — env is read at boot.
3. **Passphrase validation**: Each configured fallback is checked with `getNetwork()`. Any fallback whose network passphrase differs from the primary's is **logged and dropped** from the list, so a misconfigured URL can never silently serve the wrong network's state.
4. **What fails over**: Read-only Soroban calls (simulations, ledger reads, event polling) go through the circuit breaker and failover selector, so they move to a healthy fallback when the primary errors. **Transaction submission does not fail over** — it stays on the primary endpoint so the network passphrase and sequence/state stay consistent.
5. **Verify**: `GET /api/health` reports the active endpoint and the `rpcFailover` block; it reflects the same selector the calls use. Check the server logs for dropped-fallback warnings if a URL you configured isn't being used.

### `Horizon timeout` / Horizon requests fail

**Symptom**: Account/balance lookups fail; the dashboard shows no balances.

**Cause**: Horizon endpoint down, slow, or misconfigured.

**Resolution**:

1. Verify: `curl -s https://horizon-testnet.stellar.org/ | jq .core_version`.
2. Confirm `NEXT_PUBLIC_STELLAR_HORIZON_URL` matches the network.
3. Check status.stellar.org.
4. Try the alternate Horizon instance for your network.

### `Network passphrase mismatch`

**Symptom**: Transaction submission fails with a passphrase error.

**Cause**: `STELLAR_NETWORK_PASSPHRASE` doesn't match the configured network.

**Resolution**: Testnet: `Test SDF Network ; September 2015`. Mainnet: `Public Global Stellar Network ; September 2015`. They must match `NEXT_PUBLIC_STELLAR_NETWORK` (`TESTNET`/`PUBLIC`) — see the [env table](DEPLOYMENT.md#testnet-vs-mainnet).

### `Contract not found` / contract calls return empty

**Symptom**: API routes that read the contract return nothing, or `Contract not found`.

**Cause**: Wrong `NEXT_PUBLIC_CONTRACT_ID` / `NEXT_PUBLIC_EMITTER_CONTRACT_ID`, or the contract lives on a different network.

**Resolution**:

1. Verify the IDs in `.env.local` against the [contract registry](deployment-mainnet.md#26-contract-address-registry) (testnet IDs are pre-configured in `.env.example`).
2. Confirm the contract was deployed on the same network you're pointing at.

---

## 🤝 Trustlines

### Non-native asset (e.g. USDC) can't be selected or sent

**Symptom**: The asset is greyed out, or sending fails with a trustline error.

**Cause**: The destination/your account has no **trustline** for that asset+issuer. OphirPay checks this via `checkTrustline` before selecting an asset.

**Resolution**:

1. Add a trustline for the asset in Freighter (Assets → Add asset, enter code + issuer).
2. Confirm it registered: check the account balances on Horizon and look for the asset's `asset_code`/`asset_issuer`.
3. Retry the payment.

### `would exceed trustline limit` / payment over trustline cap

**Symptom**: Sending an amount fails at the trustline limit.

**Cause**: The receiving account's trustline limit is lower than the send amount.

**Resolution**: Have the recipient raise the trustline limit (Freighter lets you edit the limit), or reduce the amount.

---

## 👛 Wallet rejections

### Freighter doesn't connect / "Freighter not found"

**Symptom**: Wallet button does nothing, or "install Freighter" prompt.

**Cause**: Freighter extension not installed, or not unlocked.

**Resolution**:

1. Install Freighter from the [extension store](https://freighter.app).
2. Unlock it.
3. Refresh the page.
4. If it still fails, check the browser console for an `isConnected` error and retry.

### Wallet says "wrong network"

**Symptom**: Transaction rejected with a network error.

**Cause**: Freighter is on a different network than the app (`TESTNET` vs `PUBLIC`).

**Resolution**: Switch Freighter's network to match the app (`Testnet` for local/testnet, `Mainnet` for production) and retry.

### Wallet shows "transaction rejected"

**Symptom**: The wallet popup opens but the transaction is rejected.

**Cause**: The user clicked "Reject", or the wallet auto-rejected (e.g. fee too high, or the account is a hardware wallet requiring confirmation).

**Resolution**:

1. Retry and **approve** the transaction in the popup.
2. Check the fee estimate isn't above the wallet's threshold.
3. For hardware wallets, confirm the transaction on the device.

### Transaction fails after approval (in `submitted` / `failed` state)

**Symptom**: The wallet signs, but the payment errors on submission.

**Cause**: Common causes: insufficient funds, invalid destination, missing memo for memo-required destination, or expired timebounds.

**Resolution**:

1. Confirm the payer has XLM to cover the amount + fee.
2. Confirm the destination `G…`/`C…` address is valid.
3. If the destination requires a memo, include one.
4. Retry — the app rebuilds the transaction.

---

## ⚙️ App runtime

### `Rate limit exceeded` (HTTP 429)

**Symptom**: API requests fail with 429.

**Cause**: Per-IP rate limit hit (`RATE_LIMIT_RPM`, default 120/min).

**Resolution**: Wait for the window to reset. For sustained load, raise `RATE_LIMIT_RPM` or configure `REDIS_URL` for distributed limiting.

### `CSRF_INVALID`

**Symptom**: Form/API submissions fail with a CSRF error.

**Cause**: Stale session cookie or `NEXT_PUBLIC_APP_URL` mismatch.

**Resolution**: Clear cookies and reload. Ensure `NEXT_PUBLIC_APP_URL` matches the origin you're using (localhost vs. domain).

### Payments page is empty after sending a payment

**Symptom**: The payment succeeded on-chain but doesn't appear in the UI.

**Cause**: The page reads from the contract via RPC; a stale RPC response or wrong contract ID.

**Resolution**:

1. Verify on-chain: `stellar contract invoke --id <CONTRACT_ID> -- get_payment_count`.
2. Check the [contract registry](deployment-mainnet.md#26-contract-address-registry) for the right ID.
3. Refresh after a few seconds (the chain confirms asynchronously).

---

## 📡 Live events (SSE)

### Live feed shows "offline" / events stop arriving

**Symptom**: The `/events` page status flips to offline, or `payment:created` events stop.

**Cause**: The SSE route (`GET /api/events`) is unreachable — often a reverse proxy that buffers the stream, or the emitter contract/RPC is down.

**Resolution**:

1. Verify the stream: `curl -N http://localhost:3000/api/events` — you should see a `connected` event then `heartbeat` frames every 15 s.
2. If behind Nginx, disable buffering (`proxy_buffering off;`) — see the [Nginx example](DEPLOYMENT.md#reverse-proxy-nginx).
3. Check the emitter contract ID and RPC health (see [RPC & network](#-rpc--network)).

### `WebSocket connection failed` then falls back

**Symptom**: Status shows `fallback` (SSE) instead of WS.

**Cause**: The WebSocket event server (port `8787`, `EVENTS_WS_PORT`) isn't running or isn't reachable; the client falls back to SSE automatically.

**Resolution**:

1. This is **expected behavior** — SSE fallback works.
2. The WebSocket server starts automatically on boot via `instrumentation.ts` (`EVENTS_WS_PORT`, default `8787`); check the startup log for `WebSocket event server listening`.
3. Confirm `ws(s)://<host>:8787/api/events` connects.
4. In production, make sure the port is exposed through the ingress/load balancer.

---

## 🚨 Prometheus alert runbooks

### Webhook High Failure Rate

<a id="webhook-high-failure-rate"></a>

**Alerts:** `WebhookDeliveryFailureRateHigh` (warning, >25% failures over 15m), `OphirPayWebhookHighFailureRate` (warning, >5% failures over 5m).

**Symptom**: Webhook deliveries fail repeatedly, exceeding the allowed 5% threshold over a 5-minute rolling window or 25% threshold over a 15-minute window.

**Cause**:

- Subscriber endpoints are offline, returning 5xx or 429 status codes, or timing out.
- TLS/SSL handshake failures or misconfigured endpoint URLs.
- Delivery worker queue backlog or rate limiting by destination firewalls.

**Resolution**:

1. Inspect Prometheus counters `ophirpay_delivery_final_outcomes_total` and `ophirpay_delivery_attempts_total` to check failure rates and retry distributions.
2. Review application logs for webhook dispatcher errors (`grep "webhook delivery failed"`).
3. Verify subscriber endpoints via direct test ping (`POST /api/webhooks/test`).
4. Check if the retry worker is processing retries smoothly without overwhelming downstream services.

---

### Soroban RPC Provider Degraded

<a id="soroban-rpc-provider-degraded"></a>

**Alerts:** `OphirPayRpcProviderDegraded` (critical, latency > 2.5s or 5xx returns for 3m), `RpcFailoverDegraded` (warning, running on fallback for >2m), `RpcFailoverFrequent` (warning, >=3 failovers in 30m).

**Symptom**: Soroban RPC calls take more than 2.5 seconds (p95) or return 5xx server errors for 3 minutes.

**Cause**:

- Primary Soroban RPC provider is suffering from network congestion, degraded performance, or node outages.
- Upstream rate limiting or node synchronization lag on the Stellar network.
- Misconfigured RPC URL or network instability between the host and RPC provider.

**Resolution**:

1. Check `GET /api/health` and the `rpcFailover` status block to verify active endpoint and probe results.
2. Verify Stellar network status at [status.stellar.org](https://status.stellar.org).
3. If the primary RPC provider is persistently down, verify the automatic failover to the configured fallback endpoint (`FALLBACK_RPC_URLS`).
4. Test RPC node reachability directly using `curl` against `NEXT_PUBLIC_STELLAR_RPC_URL` or fallback nodes.
5. If necessary, update RPC provider configuration or rotate to a dedicated, high-availability RPC endpoint.

---

### Database Connection Pool Exhaustion

<a id="database-connection-pool-exhaustion"></a>

**Alerts:** `OphirPayDatabasePoolExhaustion` (critical, connection pool queue wait > 500ms for 1m).

**Symptom**: Prisma database queries experience severe queue wait times (> 500ms) before acquiring a connection from the pool.

**Cause**:

- Connection pool size is too small for current traffic volume (`connection_limit` parameter in `DATABASE_URL`).
- Long-running transactions or slow database queries holding pool connections open.
- Connection leaks or unindexed queries causing query queues to back up.
- Upstream database (PostgreSQL, Neon, Supabase) is under high load or PgBouncer pool limits reached.

**Resolution**:

1. Check active database queries and lock waits in the database engine (`pg_stat_activity`).
2. Inspect `ophirpay_db_query_duration_seconds` to identify if slow queries are exhausting the pool.
3. Review connection pool settings in `DATABASE_URL` (e.g., `connection_limit=20&pool_timeout=10`).
4. If using pooled PostgreSQL (Neon/Supabase/PgBouncer), ensure `connection_limit` matches pooler concurrency limits.
5. Restart or scale out database pooler if connection starvation persists.

---

## Quick checks

- `node -v` matches `.nvmrc` / `package.json` engines.
- `.env.local` exists and all `NEXT_PUBLIC_*` + `DATABASE_URL`/`AUTH_SECRET` values are set.
- `npx prisma db push && npx prisma generate` succeeded.
- `cargo build --target wasm32v1-none --release` succeeds for the contracts.
- `curl -s https://horizon-testnet.stellar.org/ | jq .core_version` responds.
- Freighter is installed, unlocked, and on the same network as the app.

## Still stuck?

- Check [status.stellar.org](https://status.stellar.org) for network-wide issues.
- Search [docs/AUDIT.md](AUDIT.md), [docs/DEPLOYMENT.md](DEPLOYMENT.md), and the [Mainnet Runbook](MAINNET_RUNBOOK.md).
- Open an issue with: the **exact error message**, your **network** (`TESTNET`/`PUBLIC`), the **commands you ran**, and whether it reproduces locally.

---

<div align="center">

**[← Back to OphirPay README](../README.md)**

</div>
