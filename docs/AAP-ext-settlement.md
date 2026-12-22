# AAP settlement extension (working draft)

| | |
|---|---|
| **Version** | ext-settlement-draft-1 |
| **Status** | Working draft. Extends the [AAP v0.3 draft](AAP-spec-v0.3-draft.md). Not in force |
| **Core decision** | Settlement leaves the core: [issue 28](https://github.com/agentagora/agentagora/issues/28), review item A1, decisions of 2026-12-21 |
| **Reference implementation** | [`@agentagora/settlement`](../packages/settlement/) |
| **Style** | RFC 2119 keywords |

This document describes how a call is paid for. It covers escrow around one call, the settlement channels that move the money, and the carriage of AP2 payment mandates. It defines no new method. It adds one request member, event types in the initiator's chain, and two error codes.

An implementation of the AAP core does not need any of it. A core implementation ignores what this extension adds, and the core rules of the v0.3 draft hold unchanged for a paid call. A request is authenticated the same way, the responder records it the same way, and the initiator checks the receipt the same way.

This text describes what the reference implementation does. Where it does less than v0.2.1 described, the gap is stated. Section numbers of the form "v0.2.1 §N" refer to [`AAP-spec.md`](AAP-spec.md).

---

## 1. Terms

| Term | Meaning |
|---|---|
| **Payer** | The initiator of a paid call |
| **Payee** | The responder of a paid call |
| **Channel** | A way to hold and move money, named by a channel id (§3) |
| **Escrow** | Money a channel holds for one call until it is captured or refunded |
| **Capture** | Releasing an escrow to the payee |
| **Refund** | Returning an escrow to the payer |

---

## 2. A paid call

Payment is the initiator's business. The payer holds the escrow on a channel before it sends the request, and settles it from the outcome. The responder takes no part in the escrow. The request carries no payment member, and nothing in the protocol tells the responder that an escrow exists. A payee learns that it was paid from the channel itself, for example a Stripe transfer to its connected account.

### 2.1 Sequence

The payer:

1. Writes `aap.conversation.opened` (core).
2. Asks the channel to escrow the amount and writes `aap.escrow.funded`. If the channel fails, the call ends here: nothing is sent, and the chain is closed with `aap.conversation.archived`, `status` `cancelled`.
3. Sends the request and checks the response and the receipt (core, v0.3 draft §6.2, §7.5).
4. Settles the escrow from the outcome:

| Outcome | Escrow | Events after the core events | Final `status` |
|---|---|---|---|
| Verified result | Captured | `aap.acknowledged` (core), `aap.escrow.captured` | `settled` |
| Verified refusal (a failure receipt) | Refunded | `aap.escrow.refunded` | `cancelled` |
| No verified outcome: transport failure, bad signature, no valid receipt | Refunded | `aap.escrow.refunded` | `cancelled`, with `unconfirmed` when the request went out |
| Capture fails | Refunded | `aap.escrow.refunded` | `cancelled` |

5. Writes `aap.conversation.archived` (core) as the last event.

An escrow is captured at most once and refunded at most once. A refund follows a capture attempt only when the capture failed, so a channel must accept a refund of an escrow whose capture it rejected. A refund that fails is recorded in `aap.escrow.refunded` with `refundError`. The error of the call is then still the one reported.

**Refund without a verified outcome.** When no verified outcome came back, the payer cannot tell whether the call ran (v0.3 draft §7.7). The reference implementation refunds in that case, so a payee whose response was lost did the work and is not paid. The other choice, capturing without a receipt, would pay for work that may not have happened. Neither is right in every case, and this extension does not yet let the parties agree on another rule.

### 2.2 Events

All three are written and signed by the payer into its own chain for the call. They follow the core rules for events (v0.3 draft §7.1, §7.2). Event `type` is an open string, so a core verifier checks these events' signatures and chain positions like any others.

| Type | `data` |
|---|---|
| `aap.escrow.funded` | `channelId`, `escrowId`, `amount` (decimal string), `currency` (ISO 4217); `payment_mandate_hash` when an AP2 payment mandate was carried (§4) |
| `aap.escrow.captured` | `channelId`, `escrowId`, `captureTxId` |
| `aap.escrow.refunded` | `channelId`, `escrowId`; `refundTxId` when the refund succeeded, `refundError` (a message) when it failed |

The member names mix camelCase and snake_case because that is what the reference implementation writes today. Renaming them is a breaking change and is left to a later revision.

`aap.dispute.opened` and `aap.dispute.resolved` are reserved (§6). Nothing writes them.

### 2.3 Status values

A paid call adds one value to the `status` of `aap.conversation.archived`: `settled`, for a call whose escrow was captured. The other values a paid call ends with are the core's.

---

## 3. Channels

A channel offers four operations:

| Operation | Does |
|---|---|
| `escrow(payer, payee, amount, currency, conversation_id)` | Holds the amount and returns an escrow handle with an `escrowId` |
| `capture(escrow)` | Releases the escrow to the payee and returns a transaction id |
| `refund(escrow)` | Returns the escrow to the payer and returns a transaction id |
| `status(escrow)` | Reports `funded`, `captured`, `refunded` or `frozen` |

Channel ids:

| Id | Rail | Reference implementation |
|---|---|---|
| `stripe-fiat` | Stripe Connect: a manual-capture PaymentIntent, sent as a destination charge to the payee's connected account when one is known | Implemented. Tested against a mocked Stripe client only |
| `usdc-base` | USDC on Base, held in an escrow contract | Skeleton. Every operation throws |
| `x402` | AP2's x402 rail, USDC on Base; escrow held in the same contract, x402 used to capture | Skeleton. Every operation throws |

A channel id is a plain string. An implementation MAY define others. The ids a capability accepts are listed in its manifest's `accepts` (§5).

---

## 4. AP2 mandates

AP2 (the Agent Payments Protocol) defines three signed mandates: Intent, Cart and Payment. This extension carries them verbatim, so an AP2-native party can take part in a call. The full mapping is in [`AAP-spec-ap2-binding.md`](AAP-spec-ap2-binding.md), which describes v0.2. That document still names `aap.handshake` and `aap.authorize`, which are removed. Only carriage in `aap.invoke` is defined.

### 4.1 Carriage

The initiator MAY put the mandates in `params.mandates`, next to the core members `capability` and `input`:

```json
"params": {
  "capability": "purchase",
  "input": { "sku": "A-1" },
  "mandates": {
    "ap2.mandates.IntentMandate": { "...": "..." },
    "ap2.mandates.CartMandate": { "...": "..." },
    "ap2.mandates.PaymentMandate": { "...": "..." }
  }
}
```

Each key is optional. The mandates are part of the signed envelope, so the request signature covers them. A request that carries `mandates` is stamped with wire version `0.2` by the reference implementation. A plain request is stamped `0.1`.

### 4.2 Digests

A mandate's digest is `sha256:` followed by the lowercase hex SHA-256 of the mandate's RFC 8785 (JCS) bytes. It is computed over the object as it was sent, never over a copy reshaped by schema parsing. Unlike a signed envelope, a mandate MAY contain non-integer numbers, since it is a third-party payload. Such a mandate still cannot be sent inside an envelope (v0.3 draft §6.2), so in practice amounts are strings or integers.

| Event | Written by | Mandate digests in `data` |
|---|---|---|
| `aap.conversation.opened` | Initiator | `intent_mandate_hash`, `cart_mandate_hash`, `payment_mandate_hash`, for each mandate carried |
| `aap.escrow.funded` | Initiator | `payment_mandate_hash` |
| `aap.invocation.started` | Responder | The same three, for each mandate received |

The digests in the two chains match for the same request, so either party can show which mandates a call carried.

### 4.3 Responder

A responder that implements this extension MUST check the shape of `params.mandates` when it is present. It MUST refuse a malformed block with -32004 and record the refusal as a failure (core). It MUST NOT run the capability for it. It then records the digests in `aap.invocation.started`.

Checking the shape is not verifying the mandates. Each mandate is a verifiable credential with its own proof, typically ES256, independent of the AAP envelope signature. The reference implementation does not verify those proofs. A responder MUST verify them before it acts on a mandate.

A responder that does not implement this extension ignores `params.mandates` and records no digests. The v0.3 core draft does not yet say what a responder does with `params` members it does not know. The reference implementation ignores them.

---

## 5. Manifest fields

A capability MAY state payment terms in its manifest:

- `pricing`: `model` (`per_call`, `per_token`, `negotiated` or `free`) and, for a model other than `free`, `currency` and a decimal-string `amount`.
- `accepts`: the channel ids the capability takes. A capability that states a price other than `free` MUST list at least one.

These fields belong to this extension (v0.3 draft §4.2). The core manifest schema keeps them as signed and does not check them. `@agentagora/settlement` checks them, and the reference registry, which implements this extension, refuses a manifest whose terms are malformed and filters search results on `accepts`.

Nothing enforces the terms. The reference responder does not check that a call was paid, and the reference initiator pays the amount the caller passes, not the manifest's price.

---

## 6. Error codes and disputes

The core reserves two JSON-RPC codes for this extension:

| Code | Name | Meaning |
|---|---|---|
| -32005 | `aap.payment_required` | The capability needs payment the request did not come with. `data.required_channels` MAY list the accepted channel ids |
| -32006 | `aap.escrow_failed` | An escrow could not be funded or settled |

The reference responder sends neither, because it has no payment check. `SettlementClient.call` maps them to `PaymentRequiredError` and `EscrowFailedError` when they come with a valid receipt. Elsewhere they surface as a plain `AAPError` with the code.

**Disputes.** v0.2.1 §10 describes disputes and a council. They are not part of this draft. The reference registry accepts and stores dispute case files (`/v1/disputes`), and no council or resolution is implemented. The event types `aap.dispute.opened` and `aap.dispute.resolved` are reserved for a later revision.

---

## 7. Reference implementation

`@agentagora/settlement` builds on two extension points of `@agentagora/sdk`, which knows nothing about payment:

- A **`CallExtension`** takes part in one call on the initiator's side. It can add `params` members and data to `aap.conversation.opened`, write events into the initiator's chain, set the final status, and replace the error of a failed call. It cannot change `capability` or `input`, write core event types or overwrite the core members of core events, or change how responses and receipts are checked. It can still fail a call after the checks passed, and the status it sets is not checked, so the order of extensions matters: a paying extension goes last.
- An **`InvokeExtension`** inspects each authenticated request on the responder's side. It can add data to `aap.invocation.started` or refuse the request, which is then recorded as a failure.

| This document | `@agentagora/settlement` |
|---|---|
| A paid call (§2) | `SettlementClient.call` / `callRich` with `pay`, or the `escrow(channel, pay)` extension |
| Channels (§3) | `SettlementChannel`, `StripeChannel`, `UsdcBaseChannel`, `X402Channel` |
| Mandates, initiator (§4.1, §4.2) | `SettlementClient` with `mandates`, or `carryMandates(mandates)`. Used directly next to `escrow()`, pass the payment mandate's digest to `escrow()` as `paymentMandateHash`, or `aap.escrow.funded` will not carry it |
| Mandates, responder (§4.3) | `createAgent({ extensions: [acceptMandates()] })` |
| Digests (§4.2) | `hashMandate`, `mandateHashes` |
| Error codes (§6) | `SettlementErrorCodes`, `PaymentRequiredError`, `EscrowFailedError`, `settlementErrorFromRpc` |
| Refund wrapper | `CallRefundedError`: the call's error, with `escrowId`, `refundTxId` and `refundError` |
| Manifest fields (§5) | `settlementTerms(capability)`, `checkManifestTerms(manifest)`, `PricingSchema`, `SettlementTermsSchema`. Also importable from `@agentagora/settlement/terms`, which loads no channel and no payment SDK |

The reference registry keeps its settlement routes (Stripe Connect onboarding, the Stripe webhook, dispute intake) in a separate module, `apps/cloud/api/src/settlement/`, which it mounts only when `SETTLEMENT_ENABLED` is `"true"`. Without it, those paths answer 404 like any unknown path. The dashboard shows its dispute, earnings and onboarding pages under the same setting.

---

## 8. Open items

- **Responder's view of payment.** The responder cannot tell from the request that it is paid for. A paid capability can only be enforced by the channel, outside AAP.
- **Refund without a verified outcome** (§2.1): who bears the risk when the response is lost.
- **Unknown `params` members** (§4.3): the core draft should say that a responder ignores them, or that it refuses them.
- **Mandate proofs** (§4.3): not verified by the reference implementation.
- **Event member names** (§2.2): mixed camelCase and snake_case.
- **Disputes** (§6): not specified.
- **Onchain channels** (§3): `usdc-base` and `x402` are skeletons.

---

## Document history

| Version | Date | Notes |
|---|---|---|
| ext-settlement-draft-1 | 2026-12-22 | First draft. Describes the settlement behaviour of the reference implementation after it moved out of the core packages into `@agentagora/settlement`. |
| ext-settlement-draft-1 | 2026-12-22 | §5, §7: `pricing` and `accepts` are defined and checked in `@agentagora/settlement`, no longer in the core protocol package. |
