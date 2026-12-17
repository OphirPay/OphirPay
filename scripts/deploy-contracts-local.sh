#!/usr/bin/env bash
# OphirPay — Local Dev Contract Deployment
# Deploys both contracts to Stellar Testnet and outputs contract IDs for .env.local
set -euo pipefail

echo "🔨 Building contracts..."
cd "$(dirname "$0")/.."

(cd contracts/ophirpay && cargo build --target wasm32v1-none --release)
(cd contracts/emitter && cargo build --target wasm32v1-none --release)

echo ""
echo "📦 Deploying OphirPay contract to Testnet..."
SECRET_KEY="${1:?Usage: $0 <SECRET_KEY> <OWNER_PUBLIC_KEY>}"
OWNER_KEY="${2:?Usage: $0 <SECRET_KEY> <OWNER_PUBLIC_KEY>}"

OPHIRPAY_WASM="contracts/ophirpay/target/wasm32v1-none/release/ophirpay_contract.wasm"
OPHIRPAY_ID=$(stellar contract deploy \
  --wasm "$OPHIRPAY_WASM" \
  --source "$SECRET_KEY" \
  --network testnet \
  --fee 10000000 \
  -- --owner "$OWNER_KEY" \
  2>/dev/null | grep -o 'C[A-Z0-9]\{55\}')

echo "   OphirPay  → $OPHIRPAY_ID"

echo ""
echo "📦 Deploying Emitter contract to Testnet..."
EMITTER_WASM="contracts/emitter/target/wasm32v1-none/release/ophirpay_emitter.wasm"
EMITTER_ID=$(stellar contract deploy \
  --wasm "$EMITTER_WASM" \
  --source "$SECRET_KEY" \
  --network testnet \
  --fee 10000000 \
  -- --owner "$OWNER_KEY" \
  2>/dev/null | grep -o 'C[A-Z0-9]\{55\}')

echo "   Emitter   → $EMITTER_ID"

echo ""
echo "✅ Deployment complete. Add to .env.local:"
echo "   NEXT_PUBLIC_CONTRACT_ID=$OPHIRPAY_ID"
echo "   NEXT_PUBLIC_EMITTER_CONTRACT_ID=$EMITTER_ID"
echo ""
echo "📋 Ownership was set atomically by each contract's constructor."
echo "🔗 Link contracts:"
echo "   stellar contract invoke --id $OPHIRPAY_ID --source $SECRET_KEY --network testnet -- set_emitter --caller $OWNER_KEY --emitter $EMITTER_ID"
echo "   stellar contract invoke --id $EMITTER_ID --source $SECRET_KEY --network testnet -- set_allowed_source --caller $OWNER_KEY --source $OPHIRPAY_ID"
echo "✅ Verify owner:"
echo "   stellar contract invoke --id $OPHIRPAY_ID --source $SECRET_KEY --network testnet --send no -- get_owner"
