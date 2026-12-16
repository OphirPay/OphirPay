# Smart Contract Reference: SSE Event Emission

This document describes how the OphirPay `PaymentEventEmitter` Soroban smart contract emits events that power the Server-Sent Events (SSE) stream consumed by clients.

## Contract

- **Contract:** `PaymentEventEmitter`
- **Source:** `contracts/emitter/src/lib.rs`
- **Event topic:** `payment_event`

## Data Model

### `PaymentEvent`

Stored under its event ID in contract persistent storage. Entries are **not
permanent**: Soroban archives storage whose TTL lapses. Each event is bumped to
`EVENT_TTL_EXTEND_TO` when it is emitted (see [Storage retention](#storage-retention)),
so it remains readable for roughly three days after its own write; later
emitter writes do not refresh older event entries.

| Field       | Type      | Description                                             |
| ----------- | --------- | ------------------------------------------------------- |
| `id`        | `u64`     | Monotonic event identifier (1-based).                   |
| `source`    | `String`  | Human-readable source label, e.g. `"OphirPay"`.         |
| `payer`     | `Address` | Stellar account or contract that initiated the payment. |
| `payee`     | `Address` | Stellar account or contract receiving the payment.      |
| `amount`    | `i128`    | Payment amount in stroops or token-specific units.      |
| `tx_hash`   | `String`  | On-chain transaction hash.                              |
| `timestamp` | `u64`     | Ledger timestamp when the event was recorded.           |

## Storage Retention

The emitter keeps its storage policy in named constants in
`contracts/emitter/src/lib.rs`:

| Constant                 | Value    | Scope                                |
| ------------------------ | -------- | ------------------------------------ |
| `EVENT_TTL_THRESHOLD`    | `5_000`  | Persistent event entry bump trigger  |
| `EVENT_TTL_EXTEND_TO`    | `50_000` | Persistent event entry TTL ceiling   |
| `INSTANCE_TTL_THRESHOLD` | `5_000`  | Instance storage (owner/config) bump |
| `INSTANCE_TTL_EXTEND_TO` | `50_000` | Instance storage TTL ceiling         |

At roughly five seconds per Stellar ledger, `50_000` ledgers is about
**three days**. Every successful `emit_payment` extends the TTL of the newly
stored event and the instance entry back to that ceiling. Because each event
has its own persistent key, the retention window is measured from when **that
event** was emitted: emitting newer events does not keep older entries alive,
so each event archives once its individual TTL lapses. The instance entry
(owner/config/counter) remains active as long as contract writes keep extending
it.

Once an event's persistent entry is archived:

- `get_event(id)` and the affected IDs in `get_events(start, limit)` no longer
  return it (archived entries read as missing; `get_events` skips them while
  keeping the IDs of surviving entries stable).
- The event can be recovered by restoring its archived ledger entry through
  Soroban RPC before calling the getter again.
- For complete historical event history, off-chain indexers should subscribe to
  the native `payment_event` topic (see below) and persist normalized events in
  their own durable store rather than relying on contract storage as an archive.

## Contract Functions

### Initialization

```rust
pub fn __constructor(env: Env, owner: Address)
```

- Runs atomically during contract deployment (`stellar contract deploy -- --owner <OWNER_ADDRESS>`).
- Sets `owner` as the contract owner and `EVENT_COUNT` to `0` before any
  external call can reach the contract, so there is no deploy-to-init window to
  front-run. The constructor does not require a separate owner signature: the
  deployment transaction itself is authenticated and atomic.
- Sets the instance TTL to `INSTANCE_TTL_EXTEND_TO`.

A legacy initializer is retained for ABI compatibility:

```rust
pub fn init(env: Env, owner: Address) -> Result<u32, EmitterError>
```

- On a contract deployed with the constructor it always returns
  `AlreadyInitialized` (2).
- On any legacy deployment that was not constructed with an owner it
  initializes once, requires `owner` authorization, and sets `EVENT_COUNT` to
  `0`.

**Errors:**

- `AlreadyInitialized` — contract was already initialized (always true for
  constructor-deployed contracts).

### Emit a Payment Event

```rust
pub fn emit_payment(
    env: Env,
    caller: Address,
    source: String,
    payer: Address,
    payee: Address,
    amount: i128,
    tx_hash: String,
) -> Result<u64, EmitterError>
```

- `caller` must authorize the transaction.
- Authorization is **fail-closed**:
  - the owner may always emit;
  - when an allow-listed source is configured, that source may also emit;
  - before an allowed source is configured, **only the owner** may emit — every
    other address is rejected with `Unauthorized`.
- Rejects emits while the contract is paused.
- Increments `EVENT_COUNT`, persists the `PaymentEvent`, and emits a native contract event.
- Returns the newly assigned event ID.

**Authorization:**

- `caller.require_auth()` is enforced.
- The fail-closed allow-list prevents arbitrary accounts from fabricating
  events even before an allowed source has been configured.

**Errors:**

- `Unauthorized` — caller is not the owner or allow-listed source.
- `ContractPaused` — emits are currently paused.
- `InvalidAmount` — amount validation failed (if enabled).
- `DuplicateEvent` — event already exists.
- `MaxEventsReached` — storage limit reached.

### Read Functions

```rust
pub fn get_event(env: Env, event_id: u64) -> Result<PaymentEvent, EmitterError>
pub fn get_event_count(env: Env) -> u64
pub fn get_owner(env: Env) -> Result<Address, EmitterError>
pub fn get_allowed_source(env: Env) -> Option<Address>
```

## Native Event Emission

When `emit_payment` succeeds, the contract publishes a native Soroban event:

```rust
env.events().publish(
    (Symbol::new(&env, "payment_event"), payer, payee),
    (amount, tx_hash),
);
```

### Event Topics

| Topic Index | Type      | Value             |
| ----------- | --------- | ----------------- |
| 0           | `Symbol`  | `"payment_event"` |
| 1           | `Address` | `payer`           |
| 2           | `Address` | `payee`           |

### Event Data

| Data Index | Type     | Value     |
| ---------- | -------- | --------- |
| 0          | `i128`   | `amount`  |
| 1          | `String` | `tx_hash` |

## SSE Integration Flow

```
┌─────────────────┐     emit_payment      ┌─────────────────────┐
│  OphirPay       │ ─────────────────────>│  PaymentEventEmitter  │
│  orchestrator   │                       │  contract             │
└─────────────────┘                       └─────────────────────┘
                                                   │
                                                   │ native event
                                                   │ payment_event
                                                   ▼
                                          ┌─────────────────────┐
                                          │  Backend indexer    │
                                          │  listens to events  │
                                          └─────────────────────┘
                                                   │
                                                   │ normalized payload
                                                   ▼
                                          ┌─────────────────────┐
                                          │  SSE endpoint       │
                                          │  /api/events        │
                                          └─────────────────────┘
```

## Allow-List Management

```rust
pub fn set_allowed_source(
    env: Env,
    caller: Address,
    source: Option<Address>,
) -> Result<(), EmitterError>
```

- Owner-only function.
- Sets the non-owner address (normally the OphirPay orchestrator contract) that
  may call `emit_payment`.
- **Set this during deployment** after deploying both contracts:

  ```bash
  stellar contract invoke --id <EMITTER_CONTRACT_ID> --source <OWNER_KEY> \
    --network testnet \
    -- set_allowed_source --caller <OWNER_ADDRESS> --source <OPHIRPAY_CONTRACT_ID>
  ```

- Pass `None` to clear the allow-list. Clearing it fails closed: only the owner
  can emit until a source is configured again (not recommended in production).

## Pause / Upgrade

| Function          | Access | Purpose                                  |
| ----------------- | ------ | ---------------------------------------- |
| `propose_upgrade` | owner  | Set new WASM hash with 24-hour timelock. |
| `execute_upgrade` | anyone | Execute upgrade after timelock expires.  |
| `cancel_upgrade`  | owner  | Cancel pending upgrade.                  |

The contract rejects `emit_payment` while paused (pause is controlled by the orchestrator via a separate admin path).

## Error Codes

| Code | Error                     | Meaning                            |
| ---- | ------------------------- | ---------------------------------- |
| 1    | `NotInitialized`          | Contract has not been initialized. |
| 2    | `AlreadyInitialized`      | Contract already initialized.      |
| 3    | `EventNotFound`           | Requested event ID does not exist. |
| 4    | `Unauthorized`            | Caller lacks permission.           |
| 5    | `UpgradeNotProposed`      | No upgrade has been proposed.      |
| 6    | `UpgradeTimelockActive`   | Upgrade timelock has not expired.  |
| 7    | `ContractPaused`          | Contract is paused.                |
| 8    | `InvalidAmount`           | Invalid payment amount.            |
| 9    | `DuplicateEvent`          | Duplicate event ID.                |
| 10   | `MaxEventsReached`        | Maximum event count reached.       |
| 11   | `ReentrantCall`           | Reentrant call detected.           |
| 12   | `InvalidTxHash`           | Invalid transaction hash.          |
| 13   | `EmitFailed`              | Generic emit failure.              |
| 14   | `CrossContractCallFailed` | Cross-contract call failed.        |
| 15   | `InvalidPageBounds`       | Invalid pagination bounds.         |
| 16   | `PageLimitExceeded`       | `limit` exceeds `MAX_PAGE_LIMIT`.  |

## Subscribing via Stellar RPC (Code Example)

While OphirPay provides high-level Server-Sent Events (SSE) via `/api/events`, backend indexers and automated services can also subscribe directly to native on-chain contract events via Soroban RPC using `@stellar/stellar-sdk`.

An executable TypeScript example is provided in [examples/subscribe-events.ts](../examples/subscribe-events.ts).

### Running the Example

```bash
# Run with default testnet settings
npx tsx examples/subscribe-events.ts

# Or run with custom RPC and contract parameters
NEXT_PUBLIC_STELLAR_RPC_URL="https://soroban-testnet.stellar.org" \
NEXT_PUBLIC_EMITTER_CONTRACT_ID="CDAVU2XJ7C2Y52GRJZKRG3HDI7AJ2K2FHAFH5FPDTSUQAV7XNBQNNVAN" \
START_LEDGER=123456 \
npx tsx examples/subscribe-events.ts
```

### Soroban RPC Query Mechanism

The example connects via `rpc.Server` and queries `server.getEvents`:

```typescript
import { rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

const server = new rpc.Server("https://soroban-testnet.stellar.org");

const response = await server.getEvents({
  startLedger: 100000,
  filters: [
    {
      type: "contract",
      contractIds: [contractId],
    },
  ],
  limit: 100,
});

for (const event of response.events) {
  // Topics: [payment_event, payer_address, payee_address]
  const topics = event.topic.map((t) => scValToNative(xdr.ScVal.fromXDR(t, "base64")));
  // Value: [amount, tx_hash]
  const value = scValToNative(xdr.ScVal.fromXDR(event.value, "base64"));
}
```

## Related Documentation

- [examples/subscribe-events.ts](../examples/subscribe-events.ts) — executable event listener script.
- `docs/SSE.md` — normalized SSE payloads delivered to clients.
- `docs/SSE_DOCUMENTATION.md` — client integration, reconnection, and endpoint guidance.
- `docs/integration-guide.md` — end-to-end integration overview.
