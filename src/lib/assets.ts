// SPDX-License-Identifier: MIT

/**
 * Multi-asset support for Stellar payments beyond native XLM.
 * Includes USDC on Stellar and custom token validation helpers.
 */

export interface AssetInfo {
  code: string;
  issuer?: string;
  type: "native" | "credit_alphanum4" | "credit_alphanum12";
  displayName: string;
  decimals: number;
}

// ── Known Assets ───────────────────────────────────────────────

/** Stellar USDC (Centre Consortium) — Testnet & Mainnet */
export const USDC_TESTNET: AssetInfo = {
  code: "USDC",
  issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  type: "credit_alphanum4",
  displayName: "USDC (Testnet)",
  decimals: 7,
};

export const USDC_MAINNET: AssetInfo = {
  code: "USDC",
  issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
  type: "credit_alphanum4",
  displayName: "USDC",
  decimals: 7,
};

/** Native XLM */
export const XLM_ASSET: AssetInfo = {
  code: "XLM",
  type: "native",
  displayName: "Stellar Lumens",
  decimals: 7,
};

// ── Helpers ────────────────────────────────────────────────────

/** Get the known asset info for a given asset code (defaults to XLM). */
export function getAssetInfo(code: string): AssetInfo {
  const upper = code.toUpperCase();
  if (upper === "USDC") {
    return process.env.NEXT_PUBLIC_STELLAR_NETWORK === "PUBLIC" ? USDC_MAINNET : USDC_TESTNET;
  }
  if (upper === "XLM") return XLM_ASSET;
  const type = upper.length > 4 ? "credit_alphanum12" : "credit_alphanum4";
  return { code: upper, type, displayName: upper, decimals: 7 };
}

/**
 * Resolve an asset from its code and issuer.
 * Matches known assets by both code and issuer (e.g. USDC testnet vs mainnet),
 * and otherwise returns an AssetInfo carrying the supplied code and issuer.
 */
export function getAssetInfoByCodeAndIssuer(code: string, issuer?: string): AssetInfo {
  const upper = code.toUpperCase();

  if (upper === "XLM" && !issuer) return XLM_ASSET;

  if (upper === "USDC" && issuer) {
    if (issuer === USDC_TESTNET.issuer) return USDC_TESTNET;
    if (issuer === USDC_MAINNET.issuer) return USDC_MAINNET;
  }

  if (!issuer) return getAssetInfo(upper);

  return {
    code: upper,
    issuer,
    type: upper.length <= 4 ? "credit_alphanum4" : "credit_alphanum12",
    displayName: upper,
    decimals: 7,
  };
}

/** Format a stroop amount based on asset decimals. */
export function formatAssetAmount(stroops: number, asset: AssetInfo): string {
  const divisor = Math.pow(10, asset.decimals);
  return (stroops / divisor).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: asset.decimals,
  });
}

/** Validate an asset issuer address (must be a valid Stellar account). */
export function isValidAssetIssuer(address: string): boolean {
  return /^G[A-Z0-9]{55}$/.test(address);
}
