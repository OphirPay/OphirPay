// SPDX-License-Identifier: MIT

import {
  Asset,
  Config,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  rpc,
  TransactionBuilder,
} from "@stellar/stellar-sdk";

import {
  getFallbackBaseFee,
  getFeeAggressiveness,
  parseFeeStats,
  type RawFeeStats,
  recommendFee,
} from "./fee-stats";
import { getStellarErrorMessage } from "./stellar-error";
import {
  executeWithCircuitBreaker,
  getSorobanServerForUrl,
} from "./stellar-rpc";
import {
  getHorizonTimeoutMs,
  getSorobanTimeoutMs,
  getStellarTimeoutMs,
  withStellarTimeoutProxy,
} from "./timeout";

// ── Batch Recipient ───────────────────────────────────────────

export interface BatchRecipientInput {
  address: string;
  amount: string;
  memo?: string;
}

// ── Units ──────────────────────────────────────────────────────

/** Stroops per XLM — Stellar's smallest unit (1 XLM = 10,000,000 stroops). */
export const XLM_STROOPS = 1e7;

/**
 * Minimum starting balance (in XLM) required to create a new Stellar account.
 * This covers the network base reserve for a brand-new account.
 */
export const SPONSOR_MIN_STARTING_BALANCE = "1";

// ── Stellar Network Configuration ──────────────────────────────

export type StellarNetwork = "TESTNET" | "PUBLIC";

const DEFAULT_SOROBAN_RPC_URLS: Record<StellarNetwork, string> = {
  TESTNET: "https://soroban-testnet.stellar.org:443",
  PUBLIC: "https://soroban.stellar.org:443",
};

const DEFAULT_HORIZON_URLS: Record<StellarNetwork, string> = {
  TESTNET: "https://horizon-testnet.stellar.org",
  PUBLIC: "https://horizon.stellar.org",
};

/**
 * Resolve and validate the configured Stellar network.
 *
 * An unset value defaults to `TESTNET`; any other value must be exactly
 * `TESTNET` or `PUBLIC`, otherwise we fail fast with a clear message instead
 * of silently accepting a typo (e.g. `MAINNET`) and mixing passphrases with
 * testnet endpoints.
 */
export function resolveStellarNetwork(
  raw: string | undefined = process.env.NEXT_PUBLIC_STELLAR_NETWORK
): StellarNetwork {
  if (raw === undefined || raw === "") {
    return "TESTNET";
  }
  if (raw === "TESTNET" || raw === "PUBLIC") {
    return raw;
  }
  throw new Error(
    `Invalid NEXT_PUBLIC_STELLAR_NETWORK value "${raw}". ` +
      `Expected "TESTNET" or "PUBLIC".`
  );
}

export const STELLAR_NETWORK: StellarNetwork = resolveStellarNetwork();

export const SOROBAN_RPC_URL =
  process.env.NEXT_PUBLIC_STELLAR_RPC_URL ||
  DEFAULT_SOROBAN_RPC_URLS[STELLAR_NETWORK];

export const HORIZON_URL =
  process.env.NEXT_PUBLIC_STELLAR_HORIZON_URL ||
  DEFAULT_HORIZON_URLS[STELLAR_NETWORK];

/**
 * Warn at startup when an explicitly configured endpoint looks like it
 * belongs to the other network (e.g. a `testnet` URL while running on
 * `PUBLIC`), which otherwise produces confusing transaction failures.
 */
function warnOnNetworkUrlMismatch(): void {
  const explicitUrls: Array<[string, string | undefined]> = [
    ["NEXT_PUBLIC_STELLAR_RPC_URL", process.env.NEXT_PUBLIC_STELLAR_RPC_URL],
    [
      "NEXT_PUBLIC_STELLAR_HORIZON_URL",
      process.env.NEXT_PUBLIC_STELLAR_HORIZON_URL,
    ],
  ];

  for (const [name, value] of explicitUrls) {
    if (!value) continue;
    const lower = value.toLowerCase();
    const looksTestnet = lower.includes("testnet");
    if (STELLAR_NETWORK === "PUBLIC" && looksTestnet) {
      console.warn(
        `[stellar] ${name} points at a testnet endpoint ("${value}") ` +
          `while NEXT_PUBLIC_STELLAR_NETWORK is PUBLIC.`
      );
    } else if (STELLAR_NETWORK === "TESTNET" && !looksTestnet) {
      console.warn(
        `[stellar] ${name} does not look like a testnet endpoint ("${value}") ` +
          `while NEXT_PUBLIC_STELLAR_NETWORK is TESTNET.`
      );
    }
  }
}

warnOnNetworkUrlMismatch();

export const NETWORK_PASSPHRASE =
  process.env.STELLAR_NETWORK_PASSPHRASE ||
  (STELLAR_NETWORK === "TESTNET" ? Networks.TESTNET : Networks.PUBLIC);

// ── Horizon Server ─────────────────────────────────────────────

// ── Outbound timeouts (issue #747) ─────────────────────────────
//
// Every Horizon/Soroban call must carry an explicit, configurable timeout so a
// slow upstream surfaces as a classified error instead of a hung request.
// `Config.setTimeout` sets the SDK-wide default (federation/stellartoml and
// the SDK's own HTTP client), while the proxies below enforce the budget on
// each Horizon/Soroban method call.
Config.setTimeout(getStellarTimeoutMs());

let _horizonServer: Horizon.Server | null = null;

export function getHorizonServer(): Horizon.Server {
  if (!_horizonServer) {
    _horizonServer = new Horizon.Server(HORIZON_URL);
  }
  // Timeout-enforcing view: every method (and fluent call builder) is wrapped.
  return withStellarTimeoutProxy(
    _horizonServer,
    getHorizonTimeoutMs(),
    "Horizon"
  );
}

// ── Soroban RPC Server (lazy initialized) ──────────────────────

let _sorobanServer: rpc.Server | null = null;

/**
 * Primary Soroban RPC server, pinned to `SOROBAN_RPC_URL`.
 *
 * This is the endpoint used for transaction submission. Submission is
 * intentionally NOT failed over: a signed transaction is bound to a network
 * passphrase, and failing over to a provider that serves a different network
 * would silently reject (or worse, misroute) the transaction. Read-only calls
 * should use `getSorobanServer()` / `executeWithCircuitBreaker()` instead.
 */
export function getPrimarySorobanServer(): rpc.Server {
  if (!_sorobanServer) {
    _sorobanServer = new rpc.Server(SOROBAN_RPC_URL, {
      allowHttp: false,
      // The SDK aborts the underlying request once this budget elapses…
      timeout: getSorobanTimeoutMs(),
    });
  }
  // …and the proxy turns the expiry into a classified `TimeoutError`.
  return withStellarTimeoutProxy(
    _sorobanServer,
    getSorobanTimeoutMs(),
    "Soroban RPC"
  );
}

/**
 * Soroban RPC server for read-only calls (simulations, ledger reads, event
 * polling).
 *
 * Resolves the currently healthy endpoint through the failover selector
 * (`getWorkingRpcServer` in `rpc-failover.ts`) so that a provider outage
 * transparently moves reads to a secondary endpoint. The circuit breaker
 * state reported by `/api/health` and `/api/metrics` is the same state this
 * selector reads, so health output matches what calls actually use.
 *
 * For calls that need retry/failover semantics, prefer wrapping the call in
 * `executeWithCircuitBreaker()` from `stellar-rpc.ts`.
 */
export function getSorobanServer(): rpc.Server {
  return getSorobanServerForUrl(undefined, {
    allowHttp: false,
    timeout: getSorobanTimeoutMs(),
  });
}

/**
 * Execute a read-only Soroban RPC call with circuit-breaker protection and
 * automatic failover to the next healthy endpoint.
 *
 * Use this for simulations, ledger reads and event polling. Do NOT use it for
 * transaction submission — see `getPrimarySorobanServer()`.
 */
export async function withSorobanFailover<T>(
  operation: (server: rpc.Server) => Promise<T>
): Promise<T> {
  return executeWithCircuitBreaker(operation);
}

// ── Transaction Fees (issue #825) ──────────────────────────────

/**
 * Resolve the per-operation fee for a new transaction from Horizon fee
 * statistics.
 *
 * The aggressiveness policy (see `@/lib/fee-stats`) selects a `fee_charged`
 * percentile, floored at the network base fee, so transactions are bid to
 * clear during congestion instead of stalling. When `/fee_stats` is
 * unavailable it degrades to `fetchBaseFee()`, then to the configured
 * constant, so a Horizon blip can never block transaction building.
 */
export async function resolveTransactionFee(
  server: Horizon.Server
): Promise<number> {
  try {
    const stats = parseFeeStats(
      (await server.feeStats()) as unknown as RawFeeStats
    );
    return recommendFee(stats, getFeeAggressiveness()).recommendedFee;
  } catch {
    try {
      const baseFee = Number(await server.fetchBaseFee());
      return Number.isFinite(baseFee) && baseFee > 0
        ? baseFee
        : getFallbackBaseFee();
    } catch {
      return getFallbackBaseFee();
    }
  }
}

// ── Balance Fetching ───────────────────────────────────────────

export interface XlmAccountDetails {
  balance: string;
  subentryCount: number;
}

/**
 * Load the native balance and subentry count together from one Horizon
 * account lookup. The subentry count is needed to compute the account's
 * minimum reserve before sending.
 */
export async function fetchXlmAccountDetails(
  publicKey: string
): Promise<XlmAccountDetails> {
  const server = getHorizonServer();
  const account = await server.loadAccount(publicKey);
  const xlmBalance = account.balances.find(
    (b) => b.asset_type === "native"
  );
  return {
    balance: xlmBalance ? xlmBalance.balance : "0",
    subentryCount:
      typeof account.subentry_count === "number" ? account.subentry_count : 0,
  };
}

export async function fetchXlmBalance(publicKey: string): Promise<string> {
  return (await fetchXlmAccountDetails(publicKey)).balance;
}

/**
 * Check whether a Stellar account exists (is funded) on the network.
 * Returns `false` when Horizon responds with a 404 (account not found),
 * and `true` once the account record is retrieved. Any other error is
 * re-thrown so callers can surface unexpected failures.
 */
export async function accountExists(publicKey: string): Promise<boolean> {
  try {
    await getHorizonServer().loadAccount(publicKey);
    return true;
  } catch (err) {
    if (isAccountNotFound(err)) {
      return false;
    }
    throw err;
  }
}

/**
 * Determine whether a thrown error represents a "account not found" (404)
 * response from Horizon.
 */
export function isAccountNotFound(err: unknown): boolean {
  const e = err as {
    response?: { status?: number };
    status?: number;
    name?: string;
    message?: string;
  };
  if (e?.response?.status === 404 || e?.status === 404) return true;
  if (e?.name === "NotFoundError") return true;
  if (typeof e?.message === "string" && /not found|404/i.test(e.message)) {
    return true;
  }
  return false;
}

export interface AssetBalance {
  assetCode: string;
  assetIssuer?: string;
  balance: string;
  type: "native" | "credit_alphanum4" | "credit_alphanum12";
}

/**
 * Fetch all balances for an account (native + issued assets).
 * Returns an array of { assetCode, balance, type } objects.
 */
export async function fetchAllBalances(publicKey: string): Promise<AssetBalance[]> {
  const server = getHorizonServer();
  const account = await server.loadAccount(publicKey);

  return account.balances.map((b) => {
    if (b.asset_type === "native") {
      return { assetCode: "XLM", balance: b.balance, type: "native" as const };
    }
    return {
      assetCode: "asset_code" in b ? (b.asset_code as string) : "UNKNOWN",
      assetIssuer: "asset_issuer" in b ? (b.asset_issuer as string) : undefined,
      balance: b.balance,
      type: (b.asset_type === "credit_alphanum12"
        ? "credit_alphanum12"
        : "credit_alphanum4") as "credit_alphanum4" | "credit_alphanum12",
    };
  });
}

/**
 * Fetch balance for a specific non-native asset.
 */
export async function fetchAssetBalance(
  publicKey: string,
  assetCode: string,
  assetIssuer: string,
): Promise<string> {
  const balances = await fetchAllBalances(publicKey);
  const found = balances.find(
    (b) => b.assetCode === assetCode && b.assetIssuer === assetIssuer,
  );
  return found?.balance ?? "0";
}

// ── Types ─────────────────────────────────────────────────────

export interface SubmitResult {
  hash: string;
  successful: boolean;
}

// ── Asset Utilities ────────────────────────────────────────────

/**
 * Creates an Asset instance from an asset code and optional issuer.
 * Defaults to native XLM if code is "XLM", "native", or issuer is missing.
 */
export function createAsset(code?: string, issuer?: string): Asset {
  if (!code || code === "XLM" || code === "native" || !issuer) {
    return Asset.native();
  }
  return new Asset(code, issuer);
}

// ── Path Payment Calculations & Horizon Path Discovery ─────────

/**
 * Calculate the exchange rate between send amount and destination amount.
 * Rate = destAmount / sendAmount (e.g. 1 Source Asset = X Dest Asset).
 */
export function calculateExchangeRate(
  sendAmount: string | number,
  destAmount: string | number,
): number {
  const send = typeof sendAmount === "string" ? parseFloat(sendAmount) : sendAmount;
  const dest = typeof destAmount === "string" ? parseFloat(destAmount) : destAmount;
  if (!send || isNaN(send) || isNaN(dest) || send <= 0) return 0;
  return dest / send;
}

/**
 * Calculate the minimum destination amount with slippage tolerance.
 * Default slippage is 1% (0.01).
 */
export function calculateDestMin(
  destAmount: string | number,
  slippageTolerance = 0.01,
): string {
  const dest = typeof destAmount === "string" ? parseFloat(destAmount) : destAmount;
  if (!dest || isNaN(dest) || dest <= 0) return "0";
  const min = Math.max(0, dest * (1 - slippageTolerance));
  return min.toFixed(7);
}

export interface PathPaymentEstimate {
  sourceAsset: { code: string; issuer?: string; type: string };
  destAsset: { code: string; issuer?: string; type: string };
  sourceAmount: string;
  destinationAmount: string;
  destMin: string;
  exchangeRate: number;
  path: Asset[];
  pathAssets: Array<{ code: string; issuer?: string; type: string }>;
}

/**
 * Discover strict-send payment paths via Horizon and return rate estimate.
 * Finds paths from sourceAsset -> destAsset and returns the best rate.
 */
export async function findStrictSendPath(params: {
  sourceAssetCode: string;
  sourceAssetIssuer?: string;
  sendAmount: string;
  destAssetCode: string;
  destAssetIssuer?: string;
  destinationAddress?: string;
  slippageTolerance?: number;
}): Promise<PathPaymentEstimate | null> {
  const {
    sourceAssetCode,
    sourceAssetIssuer,
    sendAmount,
    destAssetCode,
    destAssetIssuer,
    destinationAddress,
    slippageTolerance = 0.01,
  } = params;

  if (!sendAmount || parseFloat(sendAmount) <= 0) {
    return null;
  }

  const server = getHorizonServer();
  const sourceAsset = createAsset(sourceAssetCode, sourceAssetIssuer);
  const destAsset = createAsset(destAssetCode, destAssetIssuer);

  try {
    const destinationTarget =
      destinationAddress && isValidStellarAddress(destinationAddress)
        ? destinationAddress
        : [destAsset];

    const response = await server
      .strictSendPaths(sourceAsset, sendAmount, destinationTarget)
      .call();

    if (!response || !response.records || response.records.length === 0) {
      return null;
    }

    // Filter matching destination asset if destination was queried by account
    const matchingRecords = response.records.filter((rec) => {
      if (destAsset.isNative()) {
        return rec.destination_asset_type === "native";
      }
      return (
        rec.destination_asset_code === destAsset.getCode() &&
        rec.destination_asset_issuer === destAsset.getIssuer()
      );
    });

    const recordsToUse = matchingRecords.length > 0 ? matchingRecords : response.records;
    if (recordsToUse.length === 0) return null;

    // Pick best path offering the highest destination amount
    const bestRecord = recordsToUse.reduce((best, current) => {
      const bestAmt = parseFloat(best.destination_amount);
      const currAmt = parseFloat(current.destination_amount);
      return currAmt > bestAmt ? current : best;
    }, recordsToUse[0]);

    const destAmount = bestRecord.destination_amount;
    if (!destAmount || parseFloat(destAmount) <= 0) return null;

    const pathAssets: Array<{ code: string; issuer?: string; type: string }> = [];
    const path: Asset[] = [];

    if (bestRecord.path && Array.isArray(bestRecord.path)) {
      for (const p of bestRecord.path) {
        const asset =
          p.asset_type === "native"
            ? Asset.native()
            : new Asset(p.asset_code, p.asset_issuer);
        path.push(asset);
        pathAssets.push({
          code: p.asset_type === "native" ? "XLM" : p.asset_code,
          issuer: p.asset_issuer,
          type: p.asset_type,
        });
      }
    }

    const exchangeRate = calculateExchangeRate(sendAmount, destAmount);
    const destMin = calculateDestMin(destAmount, slippageTolerance);

    return {
      sourceAsset: {
        code: sourceAsset.isNative() ? "XLM" : sourceAsset.getCode(),
        issuer: sourceAsset.isNative() ? undefined : sourceAsset.getIssuer(),
        type: sourceAsset.getAssetType(),
      },
      destAsset: {
        code: destAsset.isNative() ? "XLM" : destAsset.getCode(),
        issuer: destAsset.isNative() ? undefined : destAsset.getIssuer(),
        type: destAsset.getAssetType(),
      },
      sourceAmount: sendAmount,
      destinationAmount: destAmount,
      destMin,
      exchangeRate,
      path,
      pathAssets,
    };
  } catch {
    return null;
  }
}

// ── Transaction Building & Submission ──────────────────────────

export interface BuildTxResult {
  xdr: string;
  sourceAccount: Horizon.AccountResponse;
  /**
   * Per-operation fee (stroops) baked into the built transaction. Exposed so
   * the confirmation UI can display the exact fee that was signed rather than
   * re-deriving it (issue #825: "the fee shown before signing matches the fee
   * submitted").
   */
  fee?: number;
}

/**
 * Build an unsigned payment transaction (XLM, custom asset, or cross-asset path payment).
 * Returns the XDR string — the caller must sign it (e.g. via Freighter).
 * The transaction expires after 5 minutes.
 */
export async function buildPaymentTx(params: {
  sourcePublicKey: string;
  destination: string;
  amount: string;
  memo?: string;
  assetCode?: string;
  assetIssuer?: string;
  /**
   * When `true`, the recipient is an unfunded account and a `Create Account`
   * operation (with the starting balance below) is prepended to the
   * transaction so the sender sponsors the new reserve in the same signed tx.
   */
  sponsorCreate?: boolean;
  /** Starting balance in XLM for the sponsored account (min 1 XLM). */
  startingBalance?: string;
  destAssetCode?: string;
  destAssetIssuer?: string;
  destMin?: string;
  path?: Asset[];
  /**
   * Explicit per-operation fee in stroops (from the fee selector, #1373).
   * When omitted or invalid the builder resolves a live recommendation, which
   * keeps every other caller on the automatic path.
   */
  fee?: number;
}): Promise<BuildTxResult> {
  const {
    sourcePublicKey,
    destination,
    amount,
    memo,
    assetCode = "XLM",
    assetIssuer,
    sponsorCreate = false,
    startingBalance = SPONSOR_MIN_STARTING_BALANCE,
    destAssetCode,
    destAssetIssuer,
    destMin,
    path,
    fee: feeOverride,
  } = params;

  const isCrossAsset =
    Boolean(destAssetCode) &&
    (destAssetCode !== assetCode || destAssetIssuer !== assetIssuer);

  if (isCrossAsset && destAssetCode) {
    return buildPathPaymentStrictSendTx({
      sourcePublicKey,
      destination,
      sendAmount: amount,
      destMin: destMin || calculateDestMin(amount),
      sourceAssetCode: assetCode,
      sourceAssetIssuer: assetIssuer,
      destAssetCode,
      destAssetIssuer,
      path,
      memo,
    });
  }

  const server = getHorizonServer();
  const sourceAccount = await server.loadAccount(sourcePublicKey);
  const now = Math.floor(Date.now() / 1000);

  const paymentAsset = createAsset(assetCode, assetIssuer);
  const fee =
    feeOverride !== undefined &&
    Number.isSafeInteger(feeOverride) &&
    feeOverride > 0
      ? feeOverride
      : await resolveTransactionFee(server);

  let builder = new TransactionBuilder(sourceAccount, {
    fee: fee.toString(),
    networkPassphrase: NETWORK_PASSPHRASE,
    timebounds: {
      minTime: 0,
      maxTime: now + 300, // 5 minutes from now
    },
  });

  // A sponsored (unfunded) recipient must be created before it can receive a
  // payment. The Create Account operation must come first so the destination
  // exists when the payment operation executes.
  if (sponsorCreate) {
    builder = builder.addOperation(
      Operation.createAccount({
        destination,
        startingBalance,
      })
    );
  }

  builder = builder.addOperation(
    Operation.payment({
      destination,
      asset: paymentAsset,
      amount,
    })
  );

  if (memo) {
    builder = builder.addMemo(Memo.text(memo));
  }

  const tx = builder.build();
  return { xdr: tx.toXDR(), sourceAccount, fee };
}

/**
 * Build an unsigned PathPaymentStrictSend transaction for cross-asset transfers.
 * The sender pays exactly `sendAmount` of sourceAsset, and the destination receives
 * at least `destMin` of destAsset through the specified path.
 */
export async function buildPathPaymentStrictSendTx(params: {
  sourcePublicKey: string;
  destination: string;
  sendAmount: string;
  destMin: string;
  sourceAssetCode?: string;
  sourceAssetIssuer?: string;
  destAssetCode: string;
  destAssetIssuer?: string;
  path?: Asset[];
  memo?: string;
  /** Explicit per-operation fee in stroops (from the fee selector, #1373). */
  fee?: number;
}): Promise<BuildTxResult> {
  const {
    sourcePublicKey,
    destination,
    sendAmount,
    destMin,
    sourceAssetCode = "XLM",
    sourceAssetIssuer,
    destAssetCode,
    destAssetIssuer,
    path = [],
    memo,
    fee: feeOverride,
  } = params;

  const server = getHorizonServer();
  const sourceAccount = await server.loadAccount(sourcePublicKey);
  const now = Math.floor(Date.now() / 1000);

  const sendAsset = createAsset(sourceAssetCode, sourceAssetIssuer);
  const destAsset = createAsset(destAssetCode, destAssetIssuer);
  const fee =
    feeOverride !== undefined &&
    Number.isSafeInteger(feeOverride) &&
    feeOverride > 0
      ? feeOverride
      : await resolveTransactionFee(server);

  let builder = new TransactionBuilder(sourceAccount, {
    fee: fee.toString(),
    networkPassphrase: NETWORK_PASSPHRASE,
    timebounds: {
      minTime: 0,
      maxTime: now + 300, // 5 minutes from now
    },
  }).addOperation(
    Operation.pathPaymentStrictSend({
      sendAsset,
      sendAmount,
      destination,
      destAsset,
      destMin,
      path,
    })
  );

  if (memo) {
    builder = builder.addMemo(Memo.text(memo));
  }

  const tx = builder.build();
  return { xdr: tx.toXDR(), sourceAccount, fee };
}

/**
 * Build a batch payment transaction with multiple operations.
 * All payments go into a single Stellar transaction (up to 100 ops).
 */
export async function buildBatchPaymentTx(params: {
  sourcePublicKey: string;
  recipients: BatchRecipientInput[];
}): Promise<BuildTxResult> {
  const { sourcePublicKey, recipients } = params;
  const server = getHorizonServer();

  const sourceAccount = await server.loadAccount(sourcePublicKey);

  const now = Math.floor(Date.now() / 1000);
  const fee = await resolveTransactionFee(server);

  let builder = new TransactionBuilder(sourceAccount, {
    fee: fee.toString(),
    networkPassphrase: NETWORK_PASSPHRASE,
    timebounds: {
      minTime: 0,
      maxTime: now + 300, // 5 minutes
    },
  });

  for (const recipient of recipients) {
    builder = builder.addOperation(
      Operation.payment({
        destination: recipient.address,
        asset: Asset.native(),
        amount: recipient.amount,
      })
    );
  }

  const tx = builder.build();
  return { xdr: tx.toXDR(), sourceAccount, fee };
}

/**
 * Submit a signed XDR transaction to Horizon.
 */
export async function submitSignedTx(
  signedXdr: string
): Promise<SubmitResult> {
  const server = getHorizonServer();
  const transaction = TransactionBuilder.fromXDR(
    signedXdr,
    NETWORK_PASSPHRASE
  );
  return server.submitTransaction(transaction);
}

/**
 * Submit a signed Soroban transaction.
 *
 * Submission is deliberately pinned to the primary RPC endpoint
 * (`getPrimarySorobanServer()`): the transaction is signed for
 * `NETWORK_PASSPHRASE`, and failing over to a provider on a different network
 * would produce confusing `tx_bad_auth`/`tx_failed` errors. Read-only calls
 * (simulation, ledger reads) do fail over — see `withSorobanFailover()`.
 */
export async function submitSorobanTransaction(
  signedXdr: string
): Promise<rpc.Api.SendTransactionResponse> {
  const server = getPrimarySorobanServer();
  const transaction = TransactionBuilder.fromXDR(
    signedXdr,
    NETWORK_PASSPHRASE
  );
  return server.sendTransaction(transaction);
}

/** Derive the public key of the account behind a Stellar secret key. */
export function publicKeyFromSecret(secret: string): string {
  return Keypair.fromSecret(secret).publicKey();
}

/**
 * Build, sign and submit a payment from a server-held secret key.
 *
 * Unlike the interactive flows — which build an XDR here and hand it to the
 * user's wallet to sign — the scheduled-payment cron (issue #175) has no
 * browser to sign in, so it signs with the funded operator account named by
 * `SCHEDULED_PAYMENTS_SOURCE_SECRET`. The account is loaded fresh on every
 * call, so callers must submit sequentially to keep sequence numbers in step.
 */
export async function submitPaymentFromSecret(params: {
  sourceSecret: string;
  destination: string;
  amount: string;
  memo?: string;
  assetCode?: string;
  assetIssuer?: string;
}): Promise<SubmitResult> {
  const { sourceSecret, ...payment } = params;
  const keypair = Keypair.fromSecret(sourceSecret);

  const { xdr } = await buildPaymentTx({
    sourcePublicKey: keypair.publicKey(),
    ...payment,
  });

  const tx = TransactionBuilder.fromXDR(xdr, NETWORK_PASSPHRASE);
  tx.sign(keypair);
  return submitSignedTx(tx.toXDR());
}

/**
 * Extract a clear, user-facing message from a Horizon submission failure.
 * Inspects the structured `result_codes` extras when present (covering
 * insufficient balance / partial funding and other operation failures) and
 * falls back to scanning the raw error message.
 */
export function parseSubmissionError(err: unknown): string {
  interface HorizonResultCodes {
    transaction?: string;
    operations?: string[];
  }
  interface HorizonErrorData {
    extras?: { result_codes?: HorizonResultCodes };
  }
  const e = err as {
    response?: { data?: HorizonErrorData };
    data?: HorizonErrorData;
    message?: string;
  };

  const data = e?.response?.data ?? e?.data;
  const resultCodes = data?.extras?.result_codes;

  if (resultCodes) {
    const codes: string[] = [];
    if (resultCodes.transaction) codes.push(resultCodes.transaction);
    if (Array.isArray(resultCodes.operations)) {
      codes.push(...resultCodes.operations);
    }
    for (const code of codes) {
      const message = getStellarErrorMessage(code);
      // getStellarErrorMessage returns a generic fallback for unknown codes;
      // prefer a specific (non-generic) mapping when available.
      if (message && !message.startsWith("Transaction failed")) {
        return message;
      }
    }
  }

  // Fallback: scan the raw message for a known result code fragment.
  const raw = e?.message ?? String(err);
  const known = [
    "op_underfunded",
    "op_low_reserve",
    "op_no_trust",
    "op_no_issuer",
    "tx_insufficient_balance",
    "tx_bad_seq",
    "tx_too_late",
  ];
  for (const code of known) {
    if (raw.includes(code)) {
      return getStellarErrorMessage(code);
    }
  }

  return raw || "Transaction failed. Please try again.";
}

// ── Helpers ────────────────────────────────────────────────────

export type StellarExplorerId = "stellar.expert" | "horizon" | "steexp";

export const STELLAR_EXPLORER_STORAGE_KEY = "ophirpay:preferred-explorer";

export const STELLAR_EXPLORER_OPTIONS: Array<{
  id: StellarExplorerId;
  label: string;
}> = [
  { id: "stellar.expert", label: "StellarExpert" },
  { id: "horizon", label: "Horizon" },
  { id: "steexp", label: "Steexp" },
];

export function getPreferredStellarExplorer(): StellarExplorerId {
  if (typeof window === "undefined") return "stellar.expert";
  try {
    const stored = window.localStorage.getItem(STELLAR_EXPLORER_STORAGE_KEY);
    if (
      stored === "stellar.expert" ||
      stored === "horizon" ||
      stored === "steexp"
    ) {
      return stored;
    }
  } catch {
    // Ignore storage read errors in restricted environments
  }
  return "stellar.expert";
}

export function setPreferredStellarExplorer(explorer: StellarExplorerId): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STELLAR_EXPLORER_STORAGE_KEY, explorer);
    window.dispatchEvent(
      new CustomEvent("ophirpay:explorer-changed", { detail: explorer })
    );
  } catch {
    // Ignore storage write errors
  }
}

export function getStellarExplorerUrl(
  txHash: string,
  explorer: StellarExplorerId = getPreferredStellarExplorer()
): string {
  const isTestnet = STELLAR_NETWORK === "TESTNET";
  if (explorer === "horizon") {
    return `${HORIZON_URL.replace(/\/$/, "")}/transactions/${txHash}`;
  }
  if (explorer === "steexp") {
    const base = isTestnet
      ? "https://testnet.steexp.com"
      : "https://steexp.com";
    return `${base}/tx/${txHash}`;
  }
  const base = isTestnet
    ? "https://stellar.expert/explorer/testnet"
    : "https://stellar.expert/explorer/public";
  return `${base}/tx/${txHash}`;
}

export function getAccountExplorerUrl(
  publicKey: string,
  explorer: StellarExplorerId = getPreferredStellarExplorer()
): string {
  const isTestnet = STELLAR_NETWORK === "TESTNET";
  if (explorer === "horizon") {
    return `${HORIZON_URL.replace(/\/$/, "")}/accounts/${publicKey}`;
  }
  if (explorer === "steexp") {
    const base = isTestnet
      ? "https://testnet.steexp.com"
      : "https://steexp.com";
    return `${base}/account/${publicKey}`;
  }
  const base = isTestnet
    ? "https://stellar.expert/explorer/testnet"
    : "https://stellar.expert/explorer/public";
  return `${base}/account/${publicKey}`;
}

export function isValidStellarAddress(address: string): boolean {
  return /^G[A-Z0-9]{55}$/.test(address);
}

// ── Memo Validation ─────────────────────────────────────────

/** Maximum memo size in bytes (Stellar protocol limit). */
export const MEMO_MAX_BYTES = 28;

/** Allowed Stellar memo types. */
export type StellarMemoType = "text" | "id" | "hash" | "return";

export interface MemoValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Validate a Stellar memo before building a transaction.
 *
 * Stellar memos are limited to 28 bytes. The current implementation
 * only supports text memos (Memo.text()). Multi-byte UTF-8 characters
 * (e.g. é, ñ, emojis) consume more than 1 byte each, so we must check
 * the actual byte length rather than the string character count.
 *
 * @param memo - The memo string to validate (optional)
 * @returns MemoValidationResult with valid flag and optional error message
 */
export function validateMemo(memo?: string): MemoValidationResult {
  if (!memo || memo.trim() === "") {
    return { valid: true };
  }

  const trimmed = memo.trim();
  const byteLength = new TextEncoder().encode(trimmed).byteLength;

  if (byteLength > MEMO_MAX_BYTES) {
    return {
      valid: false,
      error: `Memo exceeds the ${MEMO_MAX_BYTES}-byte limit (${byteLength} bytes). ` +
        "Use shorter text or remove multi-byte characters (emojis, accented letters).",
    };
  }

  return { valid: true };
}

/**
 * Map a Horizon or contract error message to a user-friendly memo error.
 * Returns null if the error is not memo-related.
 */
export function getMemoErrorMessage(error: string): string | null {
  const lower = error.toLowerCase();

  // Most specific: the Horizon tx_memo_required result code
  if (lower.includes("tx_memo_required")) {
    return "This account requires a memo to receive payments. Please add a memo.";
  }
  if (lower.includes("memo") && (lower.includes("too long") || lower.includes("exceeds"))) {
    return "Memo is too long. Stellar memos are limited to 28 bytes.";
  }
  if (lower.includes("memo") && lower.includes("invalid")) {
    return "Invalid memo format. Use plain text, numbers, or hex.";
  }
  if (lower.includes("tx_bad") && lower.includes("memo")) {
    return "Transaction rejected due to an invalid memo. Check the memo format and try again.";
  }
  if (lower.includes("op_bad") && lower.includes("memo")) {
    return "Operation failed: memo format is invalid for this transaction type.";
  }

  return null;
}
