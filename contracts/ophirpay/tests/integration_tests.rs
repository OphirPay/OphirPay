// SPDX-License-Identifier: MIT
#![cfg(test)]

use ophirpay_contract::{
    AssetFeeTotal, BatchCreateResult, MultiAssetPayment, OphirPayContract, OphirPayContractClient,
    Payment, PaymentError, RefundReasonCode, RefundStatus, TimelockAction,
};
use ophirpay_emitter::{EmitterError, PaymentEventEmitter, PaymentEventEmitterClient};
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{token, Address, Env, String, Vec};

// ── Test Fixture ─────────────────────────────────────────────────────────────

#[allow(dead_code)]
pub struct TestFixture<'a> {
    pub env: Env,
    pub contract_id: Address,
    pub client: OphirPayContractClient<'a>,
    pub owner: Address,
    pub token_admin: Address,
    pub token_id: Address,
    pub token_client: token::Client<'a>,
    pub token_admin_client: token::StellarAssetClient<'a>,
}

impl<'a> TestFixture<'a> {
    pub fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000_000);

        let owner = Address::generate(&env);
        let token_admin = Address::generate(&env);

        let token_id = env.register_stellar_asset_contract(token_admin.clone());
        let token_client = token::Client::new(&env, &token_id);
        let token_admin_client = token::StellarAssetClient::new(&env, &token_id);

        let contract_id = env.register(OphirPayContract, (owner.clone(),));
        let client = OphirPayContractClient::new(&env, &contract_id);
        disable_timelock_for_setup(&env, &contract_id);

        TestFixture {
            env,
            contract_id,
            client,
            owner,
            token_admin,
            token_id,
            token_client,
            token_admin_client,
        }
    }

    pub fn setup_emitter(&self) -> (Address, PaymentEventEmitterClient<'_>) {
        let emitter_id = self.env.register(PaymentEventEmitter, (self.owner.clone(),));
        let emitter_client = PaymentEventEmitterClient::new(&self.env, &emitter_id);
        (emitter_id, emitter_client)
    }

    pub fn mint(&self, to: &Address, amount: i128) {
        self.token_admin_client.mint(to, &amount);
    }
}

/// Read a per-asset fee from a `MultiAssetBatchResult` vector.
fn disable_timelock_for_setup(env: &Env, contract_id: &Address) {
    env.as_contract(contract_id, || {
        env.storage()
            .instance()
            .set(&ophirpay_contract::TIMELOCK_ENABLED, &false);
    });
}

fn fee_for(fees: &Vec<AssetFeeTotal>, asset: &Address) -> i128 {
    for index in 0..fees.len() {
        let entry = fees.get(index).unwrap();
        if entry.asset == *asset {
            return entry.fee;
        }
    }
    0
}

fn has_audit_event(env: &Env, action: &str) -> bool {
    use soroban_sdk::testutils::Events as _;
    use soroban_sdk::xdr::{ContractEventBody, ScVal};

    let events = env.events().all();
    for event in events.events() {
        let ContractEventBody::V0(ref v0) = event.body;
        if v0.topics.len() >= 2 {
            if let (ScVal::Symbol(topic), ScVal::Symbol(action_topic)) =
                (&v0.topics[0], &v0.topics[1])
            {
                if topic.0.as_slice() == b"audit"
                    && action_topic.0.as_slice() == action.as_bytes()
                {
                    return true;
                }
            }
        }
    }
    false
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. PAYMENT FLOW TESTS
// ═══════════════════════════════════════════════════════════════════════════

#[test]
fn test_payment_recording_and_retrieval_flow() {
    let fix = TestFixture::new();
    let payer = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);

    // Initial stats should be 0
    assert_eq!(fix.client.get_payment_count(), 0);
    let stats = fix.client.get_stats();
    assert_eq!(stats.total_payments_recorded, 0);

    // Record first payment
    let tx_hash_1 = String::from_str(&fix.env, "0x1234abcd5678");
    let meta_1 = String::from_str(&fix.env, "invoice_#1001");
    let id_1 = fix.client.record_payment(
        &payer,
        &payee,
        &5_000_000i128,
        &fix.token_id,
        &tx_hash_1,
        &meta_1,
    );
    assert_eq!(id_1, 1);

    // Record second payment
    let tx_hash_2 = String::from_str(&fix.env, "0x9876fedcba32");
    let meta_2 = String::from_str(&fix.env, "invoice_#1002");
    let id_2 = fix.client.record_payment(
        &payer,
        &payee,
        &12_500_000i128,
        &fix.token_id,
        &tx_hash_2,
        &meta_2,
    );
    assert_eq!(id_2, 2);

    // Verify payment count & stats
    assert_eq!(fix.client.get_payment_count(), 2);
    let stats_after = fix.client.get_stats();
    assert_eq!(stats_after.total_payments_recorded, 2);

    // Fetch and assert payment details
    let payment_1 = fix.client.get_payment(&1);
    assert_eq!(payment_1.id, 1);
    assert_eq!(payment_1.payer, payer);
    assert_eq!(payment_1.payee, payee);
    assert_eq!(payment_1.amount, 5_000_000);
    assert_eq!(payment_1.asset, fix.token_id);
    assert_eq!(payment_1.tx_hash, tx_hash_1);
    assert_eq!(payment_1.metadata, meta_1);
    assert_eq!(payment_1.cancelled, false);
    assert_eq!(payment_1.timestamp, 1_000_000);

    let payment_2 = fix.client.get_payment(&2);
    assert_eq!(payment_2.id, 2);
    assert_eq!(payment_2.amount, 12_500_000);

    // Range retrieval
    let range = fix.client.get_payments_range(&1, &2);
    assert_eq!(range.len(), 2);
}

#[test]
fn test_payment_cancellation_lifecycle() {
    let fix = TestFixture::new();
    let payer = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);
    let stranger = Address::generate(&fix.env);

    let tx_hash = String::from_str(&fix.env, "0xhash");
    let meta = String::from_str(&fix.env, "cancel_test");
    let pid = fix.client.record_payment(
        &payer,
        &payee,
        &1_000_000i128,
        &fix.token_id,
        &tx_hash,
        &meta,
    );

    // Stranger cannot cancel payment
    let res = fix.client.try_cancel_payment(&stranger, &pid);
    assert!(res.is_err());

    // Owner cancels payment successfully
    fix.client.cancel_payment(&fix.owner, &pid);
    let payment = fix.client.get_payment(&pid);
    assert_eq!(payment.cancelled, true);

    // Duplicate cancellation fails
    let res = fix.client.try_cancel_payment(&fix.owner, &pid);
    assert!(res.is_err());
}

#[test]
fn test_atomic_spend_with_limits_and_rbac() {
    let fix = TestFixture::new();
    let payer = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);

    // Set daily limit: 10_000_000, monthly limit: 50_000_000
    let expires_at = fix.env.ledger().timestamp() + 86400 * 7;
    fix.client.set_spending_limit(
        &fix.owner,
        &payer,
        &10_000_000i128,
        &50_000_000i128,
        &expires_at,
        &true,
    );

    // Spend within limit
    let tx1 = String::from_str(&fix.env, "0xspend1");
    let meta1 = String::from_str(&fix.env, "spend 1");
    let pid1 = fix
        .client
        .atomic_spend(&payer, &payee, &6_000_000i128, &fix.token_id, &tx1, &meta1);
    assert_eq!(pid1, 1);

    // Second spend exceeding daily limit fails
    let tx2 = String::from_str(&fix.env, "0xspend2");
    let meta2 = String::from_str(&fix.env, "spend 2");
    let res =
        fix.client
            .try_atomic_spend(&payer, &payee, &5_000_000i128, &fix.token_id, &tx2, &meta2);
    assert!(res.is_err());

    // Fast-forward 1 day: daily spend resets, spend succeeds
    fix.env
        .ledger()
        .set_timestamp(fix.env.ledger().timestamp() + 86401);
    let pid2 = fix
        .client
        .atomic_spend(&payer, &payee, &4_000_000i128, &fix.token_id, &tx2, &meta2);
    assert_eq!(pid2, 2);

    // Verify audit logs recorded both atomic spend actions
    let audit_count = fix.client.get_audit_log_count();
    assert!(audit_count >= 2);
}

#[test]
fn test_paused_contract_blocks_payments() {
    let fix = TestFixture::new();
    let payer = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);

    // Pause contract
    fix.client.emergency_pause_all(&fix.owner);
    assert_eq!(fix.client.is_paused(), true);

    let tx = String::from_str(&fix.env, "0xpaused");
    let meta = String::from_str(&fix.env, "meta");
    let res = fix
        .client
        .try_record_payment(&payer, &payee, &100i128, &fix.token_id, &tx, &meta);
    assert!(res.is_err());

    // Unpause contract
    fix.client.emergency_unpause_all(&fix.owner);
    assert_eq!(fix.client.is_paused(), false);

    let pid = fix
        .client
        .record_payment(&payer, &payee, &100i128, &fix.token_id, &tx, &meta);
    assert_eq!(pid, 1);
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. BATCH PAYMENT FLOW TESTS
// ═══════════════════════════════════════════════════════════════════════════

#[test]
fn test_batch_payment_happy_path() {
    let fix = TestFixture::new();
    let creator = Address::generate(&fix.env);

    let p1 = Address::generate(&fix.env);
    let p2 = Address::generate(&fix.env);
    let p3 = Address::generate(&fix.env);
    let p4 = Address::generate(&fix.env);

    let mut payees = Vec::new(&fix.env);
    payees.push_back(p1.clone());
    payees.push_back(p2.clone());
    payees.push_back(p3.clone());
    payees.push_back(p4.clone());

    let mut amounts = Vec::new(&fix.env);
    amounts.push_back(100_000i128);
    amounts.push_back(250_000i128);
    amounts.push_back(500_000i128);
    amounts.push_back(150_000i128);

    let tx_hash = String::from_str(&fix.env, "0xbatch_tx_hash_123");
    let result = fix
        .client
        .create_batch(&creator, &payees, &amounts, &fix.token_id, &tx_hash);

    assert_eq!(result.batch_id, 1);
    assert_eq!(result.total_requests, 4);
    assert_eq!(result.successful, 4);
    assert_eq!(result.failed, 0);
    assert_eq!(result.total_amount, 1_000_000);

    // Verify batch count & stats
    assert_eq!(fix.client.get_batch_count(), 1);
    let stats = fix.client.get_stats();
    assert_eq!(stats.total_batches_processed, 1);
    assert_eq!(stats.total_amount_batched, 1_000_000);
    assert_eq!(stats.total_payments_recorded, 4);

    // Verify batch structure
    let batch = fix.client.get_batch(&1);
    assert_eq!(batch.id, 1);
    assert_eq!(batch.creator, creator);
    assert_eq!(batch.total_recipients, 4);
    assert_eq!(batch.total_amount, 1_000_000);
    assert_eq!(batch.payment_ids.len(), 4);

    // Verify payments by batch
    // Bounded reader (#742): a `PaymentList` of at most 100 entries, newest
    // first, with an explicit truncation flag.
    let batch_payments = fix.client.get_payments_by_batch(&1);
    assert_eq!(batch_payments.total, 4);
    assert!(!batch_payments.truncated);
    assert_eq!(batch_payments.items.len(), 4);
    assert_eq!(batch_payments.items.get(0).unwrap().payee, p4);
    assert_eq!(batch_payments.items.get(0).unwrap().amount, 150_000);
    assert_eq!(batch_payments.items.get(3).unwrap().payee, p1);
    assert_eq!(batch_payments.items.get(3).unwrap().amount, 100_000);
}

#[test]
fn test_batch_payment_partial_failure_handling() {
    let fix = TestFixture::new();
    let creator = Address::generate(&fix.env);

    let p1 = Address::generate(&fix.env);
    let p2 = Address::generate(&fix.env);
    let p3 = Address::generate(&fix.env);

    let mut payees = Vec::new(&fix.env);
    payees.push_back(p1.clone());
    payees.push_back(p2.clone());
    payees.push_back(p3.clone());

    // Amount 2 is 0 (invalid), Amount 1 and 3 are valid
    let mut amounts = Vec::new(&fix.env);
    amounts.push_back(500_000i128);
    amounts.push_back(0i128);
    amounts.push_back(300_000i128);

    let tx_hash = String::from_str(&fix.env, "0xpartial_batch");
    let result = fix
        .client
        .create_batch(&creator, &payees, &amounts, &fix.token_id, &tx_hash);

    assert_eq!(result.batch_id, 1);
    assert_eq!(result.total_requests, 3);
    assert_eq!(result.successful, 2);
    assert_eq!(result.failed, 1);
    assert_eq!(result.total_amount, 800_000);

    let batch = fix.client.get_batch(&1);
    assert_eq!(batch.total_recipients, 2);
    assert_eq!(batch.payment_ids.len(), 2);
}

#[test]
fn test_batch_empty_and_overflow_errors() {
    let fix = TestFixture::new();
    let creator = Address::generate(&fix.env);

    // Empty payees
    let empty_payees = Vec::new(&fix.env);
    let empty_amounts = Vec::new(&fix.env);
    let tx_hash = String::from_str(&fix.env, "0xempty");

    let res = fix.client.try_create_batch(
        &creator,
        &empty_payees,
        &empty_amounts,
        &fix.token_id,
        &tx_hash,
    );
    assert!(res.is_err());

    // All zero amounts
    let mut payees = Vec::new(&fix.env);
    payees.push_back(Address::generate(&fix.env));
    let mut zero_amounts = Vec::new(&fix.env);
    zero_amounts.push_back(0i128);

    let res =
        fix.client
            .try_create_batch(&creator, &payees, &zero_amounts, &fix.token_id, &tx_hash);
    assert!(res.is_err());
}

// ═══════════════════════════════════════════════════════════════════════════
// 2b. MULTI-ASSET BATCH PAYMENTS (#1403)
// ═══════════════════════════════════════════════════════════════════════════

#[test]
fn test_multi_asset_batch_settles_three_tokens_and_accounts_fees() {
    let fix = TestFixture::new();
    let creator = Address::generate(&fix.env);
    let fee_collector = Address::generate(&fix.env);

    // Three distinct SAC token contracts: XLM (from the fixture), USDC, EURC.
    let usdc_admin = Address::generate(&fix.env);
    let usdc_id = fix.env.register_stellar_asset_contract(usdc_admin.clone());
    let usdc_admin_client = token::StellarAssetClient::new(&fix.env, &usdc_id);
    let usdc_client = token::Client::new(&fix.env, &usdc_id);

    let eurc_admin = Address::generate(&fix.env);
    let eurc_id = fix.env.register_stellar_asset_contract(eurc_admin.clone());
    let eurc_admin_client = token::StellarAssetClient::new(&fix.env, &eurc_id);
    let eurc_client = token::Client::new(&fix.env, &eurc_id);

    let xlm_client = token::Client::new(&fix.env, &fix.token_id);

    // Fund the payer. The collector starts empty: SAC transfers create the
    // recipient balance, which is exactly what a fresh fee collector looks like.
    let creator_xlm_initial = 100_000_000i128;
    let creator_usdc_initial = 100_000_000i128;
    let creator_eurc_initial = 100_000_000i128;
    fix.mint(&creator, creator_xlm_initial);
    usdc_admin_client.mint(&creator, &creator_usdc_initial);
    eurc_admin_client.mint(&creator, &creator_eurc_initial);

    // 1% payment fee, collected per asset.
    fix.client
        .set_fee_config(&fix.owner, &100u32, &0u32, &0u32, &0i128, &0i128, &true);
    fix.client.set_fee_collector(&fix.owner, &fee_collector);

    let alice = Address::generate(&fix.env);
    let bob = Address::generate(&fix.env);
    let carol = Address::generate(&fix.env);

    let mut legs = Vec::new(&fix.env);
    legs.push_back(MultiAssetPayment {
        payee: alice.clone(),
        amount: 1_000_000i128,
        asset: fix.token_id.clone(),
    });
    legs.push_back(MultiAssetPayment {
        payee: bob.clone(),
        amount: 500_000i128,
        asset: fix.token_id.clone(),
    });
    legs.push_back(MultiAssetPayment {
        payee: carol.clone(),
        amount: 2_000_000i128,
        asset: usdc_id.clone(),
    });
    legs.push_back(MultiAssetPayment {
        payee: alice.clone(),
        amount: 3_000_000i128,
        asset: eurc_id.clone(),
    });

    let tx_hash = String::from_str(&fix.env, "multi_asset_batch_001");
    let result = fix
        .client
        .execute_multi_asset_batch(&creator, &legs, &tx_hash);

    assert_eq!(result.batch_id, 1);
    assert_eq!(result.total_requests, 4);
    assert_eq!(result.successful, 4);
    assert_eq!(result.failed, 0);
    assert_eq!(result.fees.len(), 3);

    // Per-token fee totals: 1% of 1.5M XLM-stroops, 2M USDC, 3M EURC.
    assert_eq!(fee_for(&result.fees, &fix.token_id), 15_000);
    assert_eq!(fee_for(&result.fees, &usdc_id), 20_000);
    assert_eq!(fee_for(&result.fees, &eurc_id), 30_000);

    // Each recipient received exactly the requested asset and amount.
    assert_eq!(xlm_client.balance(&alice), 1_000_000);
    assert_eq!(xlm_client.balance(&bob), 500_000);
    assert_eq!(usdc_client.balance(&carol), 2_000_000);
    assert_eq!(eurc_client.balance(&alice), 3_000_000);

    // Fees landed with the collector, per token, not in a cross-asset pool.
    assert_eq!(xlm_client.balance(&fee_collector), 15_000);
    assert_eq!(usdc_client.balance(&fee_collector), 20_000);
    assert_eq!(eurc_client.balance(&fee_collector), 30_000);

    // Payer paid principal + fee in each token.
    assert_eq!(
        xlm_client.balance(&creator),
        creator_xlm_initial - 1_500_000 - 15_000
    );
    assert_eq!(
        usdc_client.balance(&creator),
        creator_usdc_initial - 2_000_000 - 20_000
    );
    assert_eq!(
        eurc_client.balance(&creator),
        creator_eurc_initial - 3_000_000 - 30_000
    );

    // Conservation invariant, per token contract: every stroop is either still
    // with the payer, with a recipient, or with the fee collector.
    assert_eq!(
        xlm_client.balance(&creator)
            + xlm_client.balance(&alice)
            + xlm_client.balance(&bob)
            + xlm_client.balance(&fee_collector),
        creator_xlm_initial
    );
    assert_eq!(
        usdc_client.balance(&creator)
            + usdc_client.balance(&carol)
            + usdc_client.balance(&fee_collector),
        creator_usdc_initial
    );
    assert_eq!(
        eurc_client.balance(&creator)
            + eurc_client.balance(&alice)
            + eurc_client.balance(&fee_collector),
        creator_eurc_initial
    );

    // Lifetime per-asset accounting matches the batch response.
    assert_eq!(fix.client.get_asset_fee_total(&fix.token_id), 15_000);
    assert_eq!(fix.client.get_asset_fee_total(&usdc_id), 20_000);
    assert_eq!(fix.client.get_asset_fee_total(&eurc_id), 30_000);

    // Batch header and individual payment records preserve token identity.
    assert_eq!(fix.client.get_multi_asset_batch_count(), 1);
    let batch = fix.client.get_multi_asset_batch(&1);
    assert_eq!(batch.total_recipients, 4);
    assert_eq!(batch.payment_ids.len(), 4);
    assert_eq!(batch.fees.len(), 3);
    assert_eq!(fee_for(&batch.fees, &usdc_id), 20_000);

    let first = fix.client.get_payment(&1);
    assert_eq!(first.asset, fix.token_id);
    assert_eq!(first.payee, alice);
    assert_eq!(first.amount, 1_000_000);
    let third = fix.client.get_payment(&3);
    assert_eq!(third.asset, usdc_id);
    assert_eq!(third.payee, carol);
    let fourth = fix.client.get_payment(&4);
    assert_eq!(fourth.asset, eurc_id);

    assert_eq!(fix.client.get_payment_count(), 4);
    let stats = fix.client.get_stats();
    assert_eq!(stats.total_batches_processed, 1);
    assert_eq!(stats.total_payments_recorded, 4);

    // The single-asset reader uses a separate namespace and stays empty.
    assert_eq!(fix.client.get_batch_count(), 0);
}

#[test]
fn test_multi_asset_batch_partial_failure_and_validation_guards() {
    let fix = TestFixture::new();
    let creator = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);
    fix.mint(&creator, 10_000_000);

    // No fee config: fees are disabled, so the batch settles principal only.
    let mut legs = Vec::new(&fix.env);
    legs.push_back(MultiAssetPayment {
        payee: payee.clone(),
        amount: 0i128,
        asset: fix.token_id.clone(),
    });
    legs.push_back(MultiAssetPayment {
        payee: payee.clone(),
        amount: -5i128,
        asset: fix.token_id.clone(),
    });
    legs.push_back(MultiAssetPayment {
        payee: payee.clone(),
        amount: 250_000i128,
        asset: fix.token_id.clone(),
    });

    let result = fix.client.execute_multi_asset_batch(
        &creator,
        &legs,
        &String::from_str(&fix.env, "partial_multi_asset"),
    );
    assert_eq!(result.total_requests, 3);
    assert_eq!(result.successful, 1);
    assert_eq!(result.failed, 2);
    assert_eq!(result.fees.len(), 0);
    assert_eq!(fix.token_client.balance(&payee), 250_000);
    assert_eq!(fix.client.get_payment_count(), 1);

    // Empty batches are rejected before any transfer or record is written.
    let empty = Vec::new(&fix.env);
    let empty_result = fix.client.try_execute_multi_asset_batch(
        &creator,
        &empty,
        &String::from_str(&fix.env, "empty_multi_asset"),
    );
    assert!(matches!(empty_result, Err(Ok(PaymentError::BatchEmpty))));

    // The 100-leg cap mirrors create_batch and is enforced before transfers.
    let mut too_many = Vec::new(&fix.env);
    for _ in 0..101 {
        too_many.push_back(MultiAssetPayment {
            payee: Address::generate(&fix.env),
            amount: 1_000i128,
            asset: fix.token_id.clone(),
        });
    }
    let too_large_result = fix.client.try_execute_multi_asset_batch(
        &creator,
        &too_many,
        &String::from_str(&fix.env, "too_many_multi_asset"),
    );
    assert!(matches!(
        too_large_result,
        Err(Ok(PaymentError::BatchTooLarge))
    ));
    assert_eq!(fix.client.get_multi_asset_batch_count(), 1);
    assert_eq!(fix.client.get_payment_count(), 1);
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. REFUND FLOW TESTS
// ═══════════════════════════════════════════════════════════════════════════

#[test]
fn test_refund_lifecycle_approval_and_processing() {
    let fix = TestFixture::new();
    let payer = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);

    // Record initial payment
    let tx_hash = String::from_str(&fix.env, "0xpayment_for_refund");
    let meta = String::from_str(&fix.env, "order_#5501");
    let payment_id = fix.client.record_payment(
        &payer,
        &payee,
        &2_000_000i128,
        &fix.token_id,
        &tx_hash,
        &meta,
    );

    // Requester (payer) requests refund
    let reason = String::from_str(&fix.env, "Item defective upon delivery");
    let refund_id = fix.client.request_refund(
        &payer,
        &payment_id,
        &2_000_000i128,
        &fix.token_id,
        &reason,
        &RefundReasonCode::ProductDefect,
    );
    assert_eq!(refund_id, 1);
    assert_eq!(fix.client.get_refund_count(), 1);

    // Inspect initial refund state
    let refund = fix.client.get_refund(&1);
    assert_eq!(refund.id, 1);
    assert_eq!(refund.payment_id, payment_id);
    assert_eq!(refund.requester, payer);
    assert_eq!(refund.amount, 2_000_000);
    assert_eq!(refund.reason_code, RefundReasonCode::ProductDefect);
    assert_eq!(refund.status, RefundStatus::Requested);

    // Owner approves refund
    fix.client.approve_refund(&fix.owner, &refund_id);
    let approved_refund = fix.client.get_refund(&1);
    assert_eq!(approved_refund.status, RefundStatus::Approved);
    assert!(approved_refund.resolved_at > 0);

    // Fund contract so it has tokens to disburse
    fix.mint(&fix.contract_id, 5_000_000);

    // Owner processes refund (token payout)
    let payer_bal_before = fix.token_client.balance(&payer);
    fix.client.process_refund(&fix.owner, &refund_id);
    let payer_bal_after = fix.token_client.balance(&payer);
    assert_eq!(payer_bal_after - payer_bal_before, 2_000_000);

    let processed_refund = fix.client.get_refund(&1);
    assert_eq!(processed_refund.status, RefundStatus::Processed);

    // Reprocessing fails
    let res = fix.client.try_process_refund(&fix.owner, &refund_id);
    assert!(res.is_err());
}

#[test]
fn test_refund_rejection_and_guards() {
    let fix = TestFixture::new();
    let payer = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);
    let stranger = Address::generate(&fix.env);

    let tx_hash = String::from_str(&fix.env, "0xguard_payment");
    let meta = String::from_str(&fix.env, "order_#5502");
    let payment_id = fix.client.record_payment(
        &payer,
        &payee,
        &1_000_000i128,
        &fix.token_id,
        &tx_hash,
        &meta,
    );

    // Stranger cannot request refund
    let reason = String::from_str(&fix.env, "I want free money");
    let res = fix.client.try_request_refund(
        &stranger,
        &payment_id,
        &1_000_000i128,
        &fix.token_id,
        &reason,
        &RefundReasonCode::Other,
    );
    assert!(res.is_err());

    // Amount exceeding payment amount fails
    let res = fix.client.try_request_refund(
        &payer,
        &payment_id,
        &2_000_000i128,
        &fix.token_id,
        &reason,
        &RefundReasonCode::ProductDefect,
    );
    assert!(res.is_err());

    // Payee requests valid refund
    let valid_reason = String::from_str(&fix.env, "Duplicate charge");
    let refund_id = fix.client.request_refund(
        &payee,
        &payment_id,
        &1_000_000i128,
        &fix.token_id,
        &valid_reason,
        &RefundReasonCode::DuplicateCharge,
    );

    // Owner rejects refund
    fix.client.reject_refund(&fix.owner, &refund_id);
    let rejected = fix.client.get_refund(&refund_id);
    assert_eq!(rejected.status, RefundStatus::Rejected);

    // Processing a rejected refund fails
    let res = fix.client.try_process_refund(&fix.owner, &refund_id);
    assert!(res.is_err());
}

#[test]
fn test_refund_reason_code_analytics() {
    let fix = TestFixture::new();
    let payer = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);

    let tx_hash = String::from_str(&fix.env, "0xanalytics_payment");
    let meta = String::from_str(&fix.env, "analytics");
    let pid = fix.client.record_payment(
        &payer,
        &payee,
        &10_000_000i128,
        &fix.token_id,
        &tx_hash,
        &meta,
    );

    // Create refunds with various reason codes
    let codes = [
        RefundReasonCode::ProductDefect,
        RefundReasonCode::ProductDefect,
        RefundReasonCode::NonDelivery,
        RefundReasonCode::DuplicateCharge,
        RefundReasonCode::Unauthorized,
        RefundReasonCode::CustomerRequest,
        RefundReasonCode::Other,
    ];

    for code in codes.iter() {
        let reason_str = String::from_str(&fix.env, "reason");
        fix.client
            .request_refund(&payer, &pid, &100_000i128, &fix.token_id, &reason_str, code);
    }

    let analytics = fix.client.get_reason_code_analytics();
    // 6 distinct reason codes
    assert_eq!(analytics.len(), 6);
    // ProductDefect (code 0) has 2 occurrences
    assert_eq!(analytics.get(0).unwrap().1, 2);
    // NonDelivery (code 1) has 1 occurrence
    assert_eq!(analytics.get(1).unwrap().1, 1);
    // DuplicateCharge (code 2) has 1 occurrence
    assert_eq!(analytics.get(2).unwrap().1, 1);
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. GOVERNANCE FLOW TESTS
// ═══════════════════════════════════════════════════════════════════════════

#[test]
fn test_governance_proposal_passing_flow() {
    let fix = TestFixture::new();
    let proposer = Address::generate(&fix.env);
    let voter_1 = Address::generate(&fix.env);
    let voter_2 = Address::generate(&fix.env);
    let voter_3 = Address::generate(&fix.env);

    // 1. Configure governance
    fix.client.configure_governance(
        &fix.owner,
        &500_000i128, // min proposal deposit: 500k
        &86400u64,    // voting period: 24 hours
        &5000u32,     // quorum: 50%
        &true,
    );

    let config = fix.client.get_governance_config().unwrap();
    assert_eq!(config.min_proposal_deposit, 500_000);
    assert_eq!(config.voting_period, 86400);
    assert_eq!(config.enabled, true);

    // 2. Fund proposer with deposit tokens
    fix.mint(&proposer, 1_000_000);

    // 3. Propose action
    let title = String::from_str(&fix.env, "Update Fee Config");
    let desc = String::from_str(&fix.env, "Reduce payment fees by 10 bps");
    let action_type = String::from_str(&fix.env, "set_fee_config");
    let target = String::from_str(&fix.env, "fee_manager");
    let data = String::from_str(&fix.env, "{\"payment_fee_bps\":15}");

    let proposal_id = fix.client.create_proposal(
        &proposer,
        &title,
        &desc,
        &action_type,
        &target,
        &data,
        &fix.token_id,
        &500_000i128,
    );
    assert_eq!(proposal_id, 1);
    assert_eq!(fix.client.get_proposal_count(), 1);

    // Proposer balance decreased by deposit
    assert_eq!(fix.token_client.balance(&proposer), 500_000);

    let proposal = fix.client.get_proposal(&1);
    assert_eq!(proposal.title, title);
    assert_eq!(proposal.yes_votes, 0);
    assert_eq!(proposal.no_votes, 0);
    assert_eq!(proposal.executed, false);

    // 4. Voters cast votes
    fix.client.vote_on_proposal(&voter_1, &1, &true);
    fix.client.vote_on_proposal(&voter_2, &1, &true);
    fix.client.vote_on_proposal(&voter_3, &1, &false);

    // Duplicate vote attempt fails
    let res = fix.client.try_vote_on_proposal(&voter_1, &1, &true);
    assert!(res.is_err());

    let proposal_after_votes = fix.client.get_proposal(&1);
    assert_eq!(proposal_after_votes.yes_votes, 2);
    assert_eq!(proposal_after_votes.no_votes, 1);

    // 5. Early execution fails before voting period ends
    let res = fix.client.try_execute_proposal(&1);
    assert!(res.is_err());

    // 6. Fast-forward time past voting period (24h + 1s)
    fix.env
        .ledger()
        .set_timestamp(fix.env.ledger().timestamp() + 86401);

    // 7. Execute proposal
    let passed = fix.client.execute_proposal(&1);
    assert_eq!(passed, true);

    // Verify proposal marked executed
    let proposal_final = fix.client.get_proposal(&1);
    assert_eq!(proposal_final.executed, true);

    // Verify deposit refunded to proposer
    assert_eq!(fix.token_client.balance(&proposer), 1_000_000);

    // Double execution fails
    let res = fix.client.try_execute_proposal(&1);
    assert!(res.is_err());
}

#[test]
fn test_governance_proposal_defeated_flow() {
    let fix = TestFixture::new();
    let proposer = Address::generate(&fix.env);
    let voter_1 = Address::generate(&fix.env);
    let voter_2 = Address::generate(&fix.env);

    fix.client
        .configure_governance(&fix.owner, &100_000i128, &3600u64, &1000u32, &true);

    fix.mint(&proposer, 200_000);

    let title = String::from_str(&fix.env, "Defeated Prop");
    let desc = String::from_str(&fix.env, "This should fail");
    let action_type = String::from_str(&fix.env, "test");
    let target = String::from_str(&fix.env, "test");
    let data = String::from_str(&fix.env, "{}");

    let pid = fix.client.create_proposal(
        &proposer,
        &title,
        &desc,
        &action_type,
        &target,
        &data,
        &fix.token_id,
        &100_000i128,
    );

    // Vote no
    fix.client.vote_on_proposal(&voter_1, &pid, &false);
    fix.client.vote_on_proposal(&voter_2, &pid, &false);

    fix.env
        .ledger()
        .set_timestamp(fix.env.ledger().timestamp() + 3601);

    // Defeated proposal returns false
    let passed = fix.client.execute_proposal(&pid);
    assert_eq!(passed, false);

    // Proposer deposit is still refunded
    assert_eq!(fix.token_client.balance(&proposer), 200_000);
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. EMITTER AND CROSS-CONTRACT ORCHESTRATION TESTS
// ═══════════════════════════════════════════════════════════════════════════

#[test]
fn test_cross_contract_emitter_linking_and_events() {
    let fix = TestFixture::new();
    let (emitter_id, emitter_client) = fix.setup_emitter();

    // Link emitter to OphirPay contract
    fix.client.set_emitter(&fix.owner, &emitter_id);
    assert_eq!(fix.client.get_emitter(), Some(emitter_id.clone()));

    // Set allow-list on emitter to only accept OphirPay
    emitter_client.set_allowed_source(&fix.owner, &Some(fix.contract_id.clone()));
    assert_eq!(
        emitter_client.get_allowed_source(),
        Some(fix.contract_id.clone())
    );

    // Emit event directly from owner (allowed by owner bypass)
    let payer = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);
    let source = String::from_str(&fix.env, "OphirPay");
    let tx_hash = String::from_str(&fix.env, "0xemit_1");

    let event_id =
        emitter_client.emit_payment(&fix.owner, &source, &payer, &payee, &500_000i128, &tx_hash);
    assert_eq!(event_id, 1);
    assert_eq!(emitter_client.get_event_count(), 1);

    let evt = emitter_client.get_event(&1);
    assert_eq!(evt.payer, payer);
    assert_eq!(evt.payee, payee);
    assert_eq!(evt.amount, 500_000);
}

#[test]
fn test_cross_contract_emergency_pause_orchestration() {
    let fix = TestFixture::new();
    let (emitter_id, emitter_client) = fix.setup_emitter();

    fix.client.set_emitter(&fix.owner, &emitter_id);

    // Initial state: unpaused
    assert_eq!(fix.client.is_paused(), false);
    assert_eq!(emitter_client.is_paused(), false);

    // Emergency pause all
    fix.client.emergency_pause_all(&fix.owner);
    assert_eq!(fix.client.is_paused(), true);
    assert_eq!(emitter_client.is_paused(), true);

    // Attempting to emit on paused emitter fails
    let payer = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);
    let source = String::from_str(&fix.env, "OphirPay");
    let tx_hash = String::from_str(&fix.env, "0xpaused_emit");

    let res =
        emitter_client.try_emit_payment(&fix.owner, &source, &payer, &payee, &100i128, &tx_hash);
    assert!(res.is_err());

    // Emergency unpause all
    fix.client.emergency_unpause_all(&fix.owner);
    assert_eq!(fix.client.is_paused(), false);
    assert_eq!(emitter_client.is_paused(), false);

    // Emitting succeeds again
    let evt_id =
        emitter_client.emit_payment(&fix.owner, &source, &payer, &payee, &100i128, &tx_hash);
    assert_eq!(evt_id, 1);
}

// ═══════════════════════════════════════════════════════════════════════════
// 13. STREAM VESTING OVERFLOW (AUDIT LOW-1 / issue #691)
// ═══════════════════════════════════════════════════════════════════════════

/// A stream large enough that `total_amount * elapsed` overflows `i128` must
/// still vest linearly: the recipient is paid the correct remaining balance at
/// every step, is never silently under-vested, and is never over-paid (INV-5).
#[test]
fn test_stream_vesting_overflow_pays_correct_balance_end_to_end() {
    let fix = TestFixture::new();
    let creator = Address::generate(&fix.env);
    let recipient = Address::generate(&fix.env);

    let total = i128::MAX;
    fix.mint(&creator, total);

    let now = fix.env.ledger().timestamp();
    let stream_id = fix.client.create_stream(
        &creator,
        &recipient,
        &total,
        &fix.token_id,
        &now,
        &(now + 100),
        &String::from_str(&fix.env, "overflow e2e"),
    );
    assert_eq!(stream_id, 1);

    // Half-way through the schedule: `total * 50` overflows i128. Before the
    // fix this vested 0, so the recipient could claim nothing at all.
    fix.env.ledger().set_timestamp(now + 50);
    let claimed = fix.client.claim_stream(&recipient, &stream_id);
    assert!(claimed > 0, "overflow must not collapse vesting to zero");
    assert_eq!(claimed, total / 2);

    // Past the end time the remainder is claimable and drains the stream.
    fix.env.ledger().set_timestamp(now + 150);
    let remainder = fix.client.claim_stream(&recipient, &stream_id);
    assert_eq!(remainder, total - (total / 2));

    assert_eq!(fix.token_client.balance(&recipient), total);
    assert_eq!(fix.client.get_stream(&stream_id).claimed_amount, total);

    // A fully claimed stream rejects further claims and stays fully paid — no
    // double-spend and no over-payment.
    let res = fix.client.try_claim_stream(&recipient, &stream_id);
    assert!(res.is_err());
    assert_eq!(fix.token_client.balance(&recipient), total);

    // Cancelling a fully vested stream refunds nothing to the creator.
    let refunded = fix.client.cancel_stream(&creator, &stream_id);
    assert_eq!(refunded, 0);
    assert_eq!(fix.token_client.balance(&recipient), total);
}

// ═══════════════════════════════════════════════════════════════════════════
// SCOPED PAUSE TESTS (issue #826)
//
// Scopes are exposed as numeric ids so the contract can reject an unknown id
// with a clear error: Payments = 0, Escrows = 1, Streams = 2, Recurring = 3,
// Refunds = 4, Governance = 5, Hooks = 6, Batches = 7.
// ═══════════════════════════════════════════════════════════════════════════

/// Pausing one scope blocks only that scope's mutating entrypoints; every
/// other scope and all getters keep working, and resuming restores writes.
#[test]
fn test_scoped_pause_blocks_only_that_scope() {
    let fix = TestFixture::new();
    let payer = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);
    fix.mint(&payer, 1_000_000);

    // Pause only the Payments scope (id 0).
    fix.client.set_scope_paused(&fix.owner, &0u32, &true);
    assert_eq!(fix.client.is_paused(), false);
    assert_eq!(fix.client.is_scope_paused(&0u32), true);

    let paused = fix.client.get_paused_scopes();
    assert_eq!(paused.len(), 1);
    assert_eq!(paused.get(0), Some(0u32));

    // A payments write is rejected...
    let tx = String::from_str(&fix.env, "0xscoped_pause");
    let meta = String::from_str(&fix.env, "scope test");
    let blocked =
        fix.client
            .try_record_payment(&payer, &payee, &1_000i128, &fix.token_id, &tx, &meta);
    assert_eq!(blocked, Err(Ok(PaymentError::ContractPaused)));

    // ...but escrows (a different scope) still move funds.
    let escrow_id = fix.client.create_escrow(
        &payer,
        &payee,
        &Option::<Address>::None,
        &500i128,
        &fix.token_id,
        &(fix.env.ledger().timestamp() + 86_400),
        &String::from_str(&fix.env, "still open"),
    );
    assert_eq!(escrow_id, 1);

    // Getters keep answering while a scope is paused.
    assert_eq!(fix.client.get_payment_count(), 0);
    assert_eq!(fix.client.get_escrow_count(), 1);

    // Resuming the scope restores payments.
    fix.client.set_scope_paused(&fix.owner, &0u32, &false);
    assert_eq!(fix.client.is_scope_paused(&0u32), false);
    assert_eq!(fix.client.get_paused_scopes().len(), 0);
    let payment_id =
        fix.client
            .record_payment(&payer, &payee, &1_000i128, &fix.token_id, &tx, &meta);
    assert_eq!(payment_id, 1);
}

/// The global emergency pause overrides the scope flags: with no scope paused,
/// it blocks every mutating path while getters keep answering.
#[test]
fn test_global_pause_overrides_scopes() {
    let fix = TestFixture::new();
    let payer = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);
    fix.mint(&payer, 1_000_000);

    // No scope is individually paused before the emergency pause.
    assert_eq!(fix.client.get_paused_scopes().len(), 0);

    fix.client.emergency_pause_all(&fix.owner);
    assert_eq!(fix.client.is_paused(), true);

    let tx = String::from_str(&fix.env, "0xglobal_override");
    let meta = String::from_str(&fix.env, "global");
    let payments =
        fix.client
            .try_record_payment(&payer, &payee, &100i128, &fix.token_id, &tx, &meta);
    assert_eq!(payments, Err(Ok(PaymentError::ContractPaused)));

    let escrow = fix.client.try_create_escrow(
        &payer,
        &payee,
        &Option::<Address>::None,
        &100i128,
        &fix.token_id,
        &(fix.env.ledger().timestamp() + 86_400),
        &String::from_str(&fix.env, "global"),
    );
    assert_eq!(escrow, Err(Ok(PaymentError::ContractPaused)));

    // Read-only getters still answer during a global pause.
    assert_eq!(fix.client.get_payment_count(), 0);

    // Emergency unpause restores writes; scope flags were never touched.
    fix.client.emergency_unpause_all(&fix.owner);
    assert_eq!(fix.client.is_paused(), false);
    assert_eq!(fix.client.get_paused_scopes().len(), 0);
    let payment_id =
        fix.client
            .record_payment(&payer, &payee, &100i128, &fix.token_id, &tx, &meta);
    assert_eq!(payment_id, 1);
}

/// Unknown scope ids are rejected by both the setter and the reader, and no
/// state is written for them.
#[test]
fn test_unknown_pause_scope_is_rejected() {
    let fix = TestFixture::new();

    // 8 is the first id past the eight defined scopes.
    let set = fix.client.try_set_scope_paused(&fix.owner, &8u32, &true);
    assert_eq!(set, Err(Ok(PaymentError::InvalidPauseScope)));

    let read = fix.client.try_is_scope_paused(&8u32);
    assert_eq!(read, Err(Ok(PaymentError::InvalidPauseScope)));

    // Nothing was written for the unknown id.
    assert_eq!(fix.client.get_paused_scopes().len(), 0);
}

// ===========================================================================
// AUTOMATIC TTL EXTENSION FOR ACTIVE ESCROW & STREAM RECORDS (#1352)
// ===========================================================================

#[test]
fn test_escrow_and_stream_automatic_ttl_extension_on_read_and_claim() {
    use ophirpay_contract::{touch_record_ttl, ESCROW_KEY, STREAM_KEY, TTL_EXTEND_TO, TTL_THRESHOLD};

    assert_eq!(TTL_THRESHOLD, 10_000);
    assert_eq!(TTL_EXTEND_TO, 50_000);

    let fix = TestFixture::new();
    let depositor = Address::generate(&fix.env);
    let beneficiary = Address::generate(&fix.env);
    fix.mint(&depositor, 100_000);

    let now = fix.env.ledger().timestamp();
    let escrow_id = fix.client.create_escrow(
        &depositor,
        &beneficiary,
        &Option::<Address>::None,
        &25_000i128,
        &fix.token_id,
        &(now + 3600),
        &String::from_str(&fix.env, "ttl_escrow"),
    );
    let stream_id = fix.client.create_stream(
        &depositor,
        &beneficiary,
        &50_000i128,
        &fix.token_id,
        &now,
        &(now + 1000),
        &String::from_str(&fix.env, "ttl_stream"),
    );

    // Status reads via get_escrow and get_stream automatically touch record TTL
    let esc = fix.client.get_escrow(&escrow_id);
    assert_eq!(esc.amount, 25_000);
    let str_rec = fix.client.get_stream(&stream_id);
    assert_eq!(str_rec.total_amount, 50_000);

    // Direct helper invocation inside contract context succeeds without error
    fix.env.as_contract(&fix.contract_id, || {
        touch_record_ttl(&fix.env, &(ESCROW_KEY, escrow_id));
        touch_record_ttl(&fix.env, &(STREAM_KEY, stream_id));
    });

    // Partial stream claim and escrow release also refresh record TTLs
    fix.env.ledger().set_timestamp(now + 500);
    let claimed = fix.client.claim_stream(&beneficiary, &stream_id);
    assert_eq!(claimed, 25_000);

    fix.client.release_escrow(&fix.owner, &escrow_id);
    assert_eq!(fix.client.get_escrow(&escrow_id).released, true);
}

// ─────────────────────────────────────────────────────────────────────────────
// Stream Duration Bounds Enforcement (#1350)
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn test_create_stream_duration_too_short_fails() {
    let fix = TestFixture::new();
    let creator = Address::generate(&fix.env);
    let recipient = Address::generate(&fix.env);
    fix.mint(&creator, 100_000);

    let now = fix.env.ledger().timestamp();
    // 59 seconds duration (< MIN_STREAM_DURATION = 60s) fails with StreamDurationTooShort
    let res = fix.client.try_create_stream(
        &creator,
        &recipient,
        &10_000i128,
        &fix.token_id,
        &now,
        &(now + 59),
        &String::from_str(&fix.env, "meta_short"),
    );
    assert_eq!(res, Err(Ok(PaymentError::StreamDurationTooShort)));
}

#[test]
fn test_create_stream_duration_too_long_fails() {
    let fix = TestFixture::new();
    let creator = Address::generate(&fix.env);
    let recipient = Address::generate(&fix.env);
    fix.mint(&creator, 100_000);

    let now = fix.env.ledger().timestamp();
    let five_years = 5 * 365 * 86_400;
    // 5 years + 1 second (> MAX_STREAM_DURATION) fails with StreamDurationTooLong
    let res = fix.client.try_create_stream(
        &creator,
        &recipient,
        &10_000i128,
        &fix.token_id,
        &now,
        &(now + five_years + 1),
        &String::from_str(&fix.env, "meta_long"),
    );
    assert_eq!(res, Err(Ok(PaymentError::StreamDurationTooLong)));
}

#[test]
fn test_create_stream_valid_boundaries_succeed() {
    let fix = TestFixture::new();
    let creator = Address::generate(&fix.env);
    let recipient = Address::generate(&fix.env);
    fix.mint(&creator, 200_000);

    let now = fix.env.ledger().timestamp();
    let five_years = 5 * 365 * 86_400;

    // Boundary 1: Exactly 60 seconds (MIN_STREAM_DURATION) succeeds
    let min_stream_id = fix.client.create_stream(
        &creator,
        &recipient,
        &10_000i128,
        &fix.token_id,
        &now,
        &(now + 60),
        &String::from_str(&fix.env, "meta_min"),
    );
    assert_eq!(min_stream_id, 1);

    // Boundary 2: Exactly 5 years (MAX_STREAM_DURATION) succeeds
    let max_stream_id = fix.client.create_stream(
        &creator,
        &recipient,
        &10_000i128,
        &fix.token_id,
        &now,
        &(now + five_years),
        &String::from_str(&fix.env, "meta_max"),
    );
    assert_eq!(max_stream_id, 2);
}

// ─────────────────────────────────────────────────────────────────────────────
// Fee Configuration & Collector Update On-Chain Events (#1349)
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn test_fee_config_and_collector_update_emits_on_chain_event() {
    let fix = TestFixture::new();
    let collector_1 = Address::generate(&fix.env);
    let collector_2 = Address::generate(&fix.env);

    // Initial fee configuration emits on-chain event
    fix.client.set_fee_config(
        &fix.owner,
        &50u32,
        &100u32,
        &150u32,
        &10i128,
        &1i128,
        &true,
    );
    use soroban_sdk::testutils::Events as _;
    let events = fix.env.events().all();
    assert!(!events.events().is_empty());

    let config = fix.client.get_fee_config().unwrap();
    assert_eq!(config.payment_fee_bps, 50);

    // Set collector emits on-chain event
    fix.client.set_fee_collector(&fix.owner, &collector_1);
    let events = fix.env.events().all();
    assert!(!events.events().is_empty());
    assert_eq!(fix.client.get_fee_collector(), Some(collector_1.clone()));

    // Update collector emits on-chain event
    fix.client.set_fee_collector(&fix.owner, &collector_2);
    let events = fix.env.events().all();
    assert!(!events.events().is_empty());
    assert_eq!(fix.client.get_fee_collector(), Some(collector_2.clone()));

    // Update fee config again emits on-chain event
    fix.client.set_fee_config(
        &fix.owner,
        &100u32,
        &200u32,
        &300u32,
        &20i128,
        &2i128,
        &true,
    );
    let events = fix.env.events().all();
    assert!(!events.events().is_empty());

    let updated_config = fix.client.get_fee_config().unwrap();
    assert_eq!(updated_config.payment_fee_bps, 100);
}

// ─────────────────────────────────────────────────────────────────────────────
// Token Decimal Precision Validation (#1347)
// ─────────────────────────────────────────────────────────────────────────────

#[test]
fn test_record_payment_standard_7_decimals_succeeds() {
    let fix = TestFixture::new();
    let payer = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);

    // Default asset (7 decimals) accepts any valid stroop amount
    let id1 = fix.client.record_payment(
        &payer,
        &payee,
        &1i128,
        &fix.token_id,
        &String::from_str(&fix.env, "tx_1"),
        &String::from_str(&fix.env, "meta_1"),
    );
    assert_eq!(id1, 1);

    let id2 = fix.client.record_payment(
        &payer,
        &payee,
        &12_345_678i128,
        &fix.token_id,
        &String::from_str(&fix.env, "tx_2"),
        &String::from_str(&fix.env, "meta_2"),
    );
    assert_eq!(id2, 2);
}

#[test]
fn test_record_payment_custom_decimals_precision_enforced() {
    let fix = TestFixture::new();
    let payer = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);
    let custom_asset = Address::generate(&fix.env);

    // Configure 2 decimals for fiat-like token (1 cent = 100_000 stroops)
    fix.client.set_token_decimals(&fix.owner, &custom_asset, &2u32);
    assert_eq!(fix.client.get_token_decimals(&custom_asset), 2);

    // Exact cent multiple (5 cents = 500_000 stroops) succeeds
    let id = fix.client.record_payment(
        &payer,
        &payee,
        &500_000i128,
        &custom_asset,
        &String::from_str(&fix.env, "tx_cents_valid"),
        &String::from_str(&fix.env, "cents_ok"),
    );
    assert_eq!(id, 1);

    // Sub-cent fractional amount (500_001 stroops) violates decimal precision
    let res = fix.client.try_record_payment(
        &payer,
        &payee,
        &500_001i128,
        &custom_asset,
        &String::from_str(&fix.env, "tx_cents_invalid"),
        &String::from_str(&fix.env, "cents_fail"),
    );
    assert_eq!(res, Err(Ok(PaymentError::InvalidDecimalPrecision)));
}

#[test]
fn test_record_payment_indivisible_0_decimals_enforced() {
    let fix = TestFixture::new();
    let payer = Address::generate(&fix.env);
    let payee = Address::generate(&fix.env);
    let indivisible_asset = Address::generate(&fix.env);

    // Configure 0 decimals (indivisible units: 1 unit = 10_000_000 stroops)
    fix.client.set_token_decimals(&fix.owner, &indivisible_asset, &0u32);
    assert_eq!(fix.client.get_token_decimals(&indivisible_asset), 0);

    // Whole unit (3 units = 30_000_000 stroops) succeeds
    let id = fix.client.record_payment(
        &payer,
        &payee,
        &30_000_000i128,
        &indivisible_asset,
        &String::from_str(&fix.env, "tx_whole"),
        &String::from_str(&fix.env, "whole_ok"),
    );
    assert_eq!(id, 1);

    // Fractional unit (10_500_000 stroops) fails
    let res = fix.client.try_record_payment(
        &payer,
        &payee,
        &10_500_000i128,
        &indivisible_asset,
        &String::from_str(&fix.env, "tx_fractional"),
        &String::from_str(&fix.env, "fractional_fail"),
    );
    assert_eq!(res, Err(Ok(PaymentError::InvalidDecimalPrecision)));
}

#[test]
fn test_set_token_decimals_bounds_and_auth() {
    let fix = TestFixture::new();
    let non_owner = Address::generate(&fix.env);
    let asset = Address::generate(&fix.env);

    // Non-owner unauthorized
    let res_auth = fix.client.try_set_token_decimals(&non_owner, &asset, &6u32);
    assert_eq!(res_auth, Err(Ok(PaymentError::Unauthorized)));

    // Decimals exceeding MAX_TOKEN_DECIMALS (18) fails
    let res_bounds = fix.client.try_set_token_decimals(&fix.owner, &asset, &19u32);
    assert_eq!(res_bounds, Err(Ok(PaymentError::InvalidDecimalPrecision)));

    // Decimals at boundary 18 succeeds
    fix.client.set_token_decimals(&fix.owner, &asset, &18u32);
    assert_eq!(fix.client.get_token_decimals(&asset), 18);
}




// ═══════════════════════════════════════════════════════════════════════════
// TIMELOCK DISPATCH
// ═══════════════════════════════════════════════════════════════════════════

#[test]
fn test_admin_fee_config_is_timelocked_and_dispatched() {
    let fix = TestFixture::new();
    // The fixture opts out for legacy tests; exercise the production default.
    fix.client.set_timelock_enabled(&fix.owner, &true);
    let now = fix.env.ledger().timestamp();

    fix.client
        .set_fee_config(&fix.owner, &42u32, &100u32, &200u32, &10i128, &1i128, &true);

    // Queued, not applied.
    assert!(fix.client.get_fee_config().is_none());
    assert_eq!(fix.client.get_timelock_count(), 1);

    // Premature execution is rejected.
    assert_eq!(
        fix.client.try_execute_timelocked_action(&1),
        Err(Ok(PaymentError::TimelockNotDue))
    );

    fix.env.ledger().set_timestamp(now + 86_400);
    fix.client.execute_timelocked_action(&1);

    let config = fix.client.get_fee_config().expect("fee config applied");
    assert_eq!(config.payment_fee_bps, 42);
    assert!(fix.client.get_timelocked_action(&1).executed);
}

#[test]
fn test_set_token_decimals_audited_when_timelock_disabled() {
    let fix = TestFixture::new();
    let asset = Address::generate(&fix.env);
    let before = fix.client.get_audit_log_count();

    fix.client.set_token_decimals(&fix.owner, &asset, &18u32);
    assert!(has_audit_event(&fix.env, "token_decimals_set"));

    assert_eq!(fix.client.get_token_decimals(&asset), 18);
    assert_eq!(fix.client.get_timelock_count(), 0);
    assert_eq!(fix.client.get_audit_log_count(), before + 1);

    let entry = fix.client.get_audit_entry(&(before + 1));
    assert_eq!(
        entry.action,
        String::from_str(&fix.env, "token_decimals_set")
    );
    assert_eq!(entry.actor, fix.owner);
    assert_eq!(entry.target_id, 0);
}

#[test]
fn test_set_token_decimals_is_timelocked_and_audited_after_delay() {
    let fix = TestFixture::new();
    fix.client.set_timelock_enabled(&fix.owner, &true);
    let asset = Address::generate(&fix.env);
    let now = fix.env.ledger().timestamp();

    fix.client.set_token_decimals(&fix.owner, &asset, &18u32);
    assert!(!has_audit_event(&fix.env, "token_decimals_set"));

    // Queued, not applied, and no token_decimals_set audit yet.
    assert_eq!(fix.client.get_token_decimals(&asset), 7);
    assert_eq!(fix.client.get_timelock_count(), 1);

    let queued = fix.client.get_timelocked_action(&1);
    assert_eq!(
        queued.action_type,
        String::from_str(&fix.env, "set_token_decimals")
    );
    assert!(!queued.executed);
    match queued.action {
        TimelockAction::TokenDecimals(action) => {
            assert_eq!(action.asset, asset);
            assert_eq!(action.decimals, 18);
        }
        _ => panic!("expected TokenDecimals timelock action"),
    }

    assert_eq!(
        fix.client.try_execute_timelocked_action(&1),
        Err(Ok(PaymentError::TimelockNotDue))
    );

    fix.env.ledger().set_timestamp(now + 86_400);
    fix.client.execute_timelocked_action(&1);
    assert!(has_audit_event(&fix.env, "token_decimals_set"));

    assert_eq!(fix.client.get_token_decimals(&asset), 18);
    assert!(fix.client.get_timelocked_action(&1).executed);

    let audit_count = fix.client.get_audit_log_count();
    let entries = fix.client.get_audit_log_range(&1, &audit_count);
    let mut applied_entry_found = false;
    for index in 0..entries.len() {
        let entry = entries.get(index).unwrap();
        if entry.action == String::from_str(&fix.env, "token_decimals_set") {
            assert_eq!(entry.actor, fix.owner);
            assert_eq!(entry.target_id, 0);
            applied_entry_found = true;
        }
    }
    assert!(
        applied_entry_found,
        "token_decimals_set audit entry not found"
    );
}

// ═══════════════════════════════════════════════════════════════════════════
// ISSUE #1286: ERROR CODE SEMANTICS (HOOKS & OWNERSHIP)
// ═══════════════════════════════════════════════════════════════════════════

#[test]
fn test_unregister_nonexistent_hook_returns_hook_not_found() {
    let fix = TestFixture::new();
    let caller = Address::generate(&fix.env);

    // Attempting to unregister a hook that does not exist must return HookNotFound
    let res = fix.client.try_unregister_hook(&caller, &999);
    assert_eq!(res, Err(Ok(PaymentError::HookNotFound)));
}

#[test]
fn test_accept_ownership_without_pending_transfer_returns_ownership_error() {
    let fix = TestFixture::new();
    let caller = Address::generate(&fix.env);

    // Attempting to accept ownership when no transfer was proposed must return NoPendingOwner / OwnershipTransferNotProposed
    let res = fix.client.try_accept_ownership(&caller);
    assert_eq!(res, Err(Ok(PaymentError::NoPendingOwner)));
    assert_eq!(res, Err(Ok(PaymentError::OwnershipTransferNotProposed)));
}
