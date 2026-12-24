#!/usr/bin/env node
/**
 * Check that public methods exposed by Soroban contract implementations are
 * mentioned in the contract function reference.
 *
 * Usage: node scripts/check-contract-docs.mjs
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = process.cwd();
const referencePath = resolve(root, "docs/CONTRACT_FUNCTION_REFERENCE.md");
const reference = readFileSync(referencePath, "utf8");

const contracts = [
  "contracts/ophirpay/src/contract.rs",
  "contracts/emitter/src/lib.rs",
];

// Existing reference gaps outside the dispute functions covered here. Keep
// this list explicit so newly exposed methods still fail the documentation
// check; remove entries as their reference sections are added.
const knownUndocumented = new Set([
  "set_token_decimals",
  "get_token_decimals",
  "token_quantum_step",
  "validate_token_decimal_precision",
  "convert_token_decimals",
  "propose_revoke_role",
  "execute_revoke_role",
  "cancel_revoke_role",
  "get_pending_revocation",
  "set_subsystem_pause",
  "is_subsystem_paused",
  "get_pause_flags",
  "get_token_locked_balance",
  "bump_storage",
  "get_bump_policy",
  "get_stream_cancel_split",
  "execute_multi_asset_batch",
  "get_multi_asset_batch",
  "get_multi_asset_batch_count",
  "get_asset_fee_total",
]);

const missing = [];
for (const relativePath of contracts) {
  const sourcePath = resolve(root, relativePath);
  const source = readFileSync(sourcePath, "utf8");
  const contractImpl = source.indexOf("#[contractimpl]");

  if (contractImpl === -1) {
    console.error(`No #[contractimpl] block found in ${relativePath}`);
    process.exitCode = 1;
    continue;
  }

  // These contract source files each have one contractimpl block. Searching
  // after its attribute avoids helper methods on non-contract types above it.
  const contractMethods = source.slice(contractImpl);
  const names = new Set(
    [...contractMethods.matchAll(/\bpub\s+fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)].map(
      ([, name]) => name,
    ),
  );

  for (const name of names) {
    if (!new RegExp(`\\b${name}\\b`).test(reference) && !knownUndocumented.has(name)) {
      missing.push(`${relativePath}: ${name}`);
    }
  }
}

if (missing.length > 0) {
  console.error("Public contract functions missing from docs/CONTRACT_FUNCTION_REFERENCE.md:");
  for (const entry of missing) console.error(`  - ${entry}`);
  process.exitCode = 1;
} else {
  console.log("All public contract functions are present in the reference.");
}

const unresolved = [...knownUndocumented].filter((name) =>
  contracts.some((relativePath) => {
    const source = readFileSync(resolve(root, relativePath), "utf8");
    const contractImpl = source.indexOf("#[contractimpl]");
    return contractImpl !== -1 && new RegExp(`\\bpub\\s+fn\\s+${name}\\s*\\(`).test(source.slice(contractImpl));
  }),
);
if (unresolved.length > 0) {
  console.warn(`Known reference gaps still allowlisted (${unresolved.length}): ${unresolved.join(", ")}`);
}
