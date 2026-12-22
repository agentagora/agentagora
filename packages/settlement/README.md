# @agentagora/settlement

The settlement extension of the [AgentAgora Protocol (AAP)](https://github.com/agentagora/agentagora/blob/main/docs/AAP-spec-v0.3-draft.md): escrow around a call, the settlement channels that move the money, and carriage of [AP2](https://ap2-protocol.org) payment mandates.

The AAP core does not include payment. `@agentagora/sdk` signs calls, checks receipts and keeps the audit chains, and knows nothing about money. This package plugs into the SDK's extension points and adds payment on top. The behaviour is written down in [`docs/AAP-ext-settlement.md`](https://github.com/agentagora/agentagora/blob/main/docs/AAP-ext-settlement.md).

**Status: pre-alpha, not published to npm.** Use it from this repository's workspace (`"@agentagora/settlement": "workspace:*"`). Only the Stripe channel is implemented, and it has been tested against a mocked Stripe client only.

## A paid call

```ts
import { AgentAgoraClient } from "@agentagora/sdk";
import { SettlementClient, createStripeChannelFromKey } from "@agentagora/settlement";

const client = new AgentAgoraClient({ /* transport, registryResolver, fromAid, signingKey, ... */ });

const stripe = await createStripeChannelFromKey({
  stripeKey: process.env.STRIPE_SECRET_KEY!, // sk_test_...
  payeeAccountResolver: async (payeeAid) => lookUpConnectedAccount(payeeAid), // "acct_..."
});
const paying = new SettlementClient(client, { channels: [stripe] });

const result = await paying.call(
  "aid:agentagora:bob/translator",
  "translate",
  { text: "hello", targetLang: "fr" },
  { pay: { amount: "0.50", currency: "USD" } },
);
```

What happens, in the initiator's audit chain:

| Outcome | Escrow | Events | Status |
|---|---|---|---|
| Verified result | Captured | `opened`, `escrow.funded`, `acknowledged`, `escrow.captured`, `archived` | `settled` |
| Verified refusal | Refunded | `opened`, `escrow.funded`, `escrow.refunded`, `archived` | `cancelled` |
| No verified outcome, or the capture failed | Refunded | `opened`, `escrow.funded`, `escrow.refunded`, `archived` | `cancelled` |

A paid call through `SettlementClient.call` that fails throws `CallRefundedError`. It carries the call's own error as `cause` and its `code`, and adds `escrowId`, `refundTxId` and, when the refund itself failed, `refundError`. `callRich` returns the snapshot with a `payment` member instead of throwing on a verified refusal.

Calls without `pay` or `mandates` behave exactly as on the wrapped client.

The responder needs nothing from this package to be paid: the money goes through the channel, and the request carries no payment member. The payee sees the payment in the channel (for Stripe, a transfer to its connected account).

**A refund when nothing verified came back.** If the response is lost or fails its checks, the call may still have run. The payer is refunded anyway, so in that case the payee did the work unpaid. See [§2.1 of the extension draft](https://github.com/agentagora/agentagora/blob/main/docs/AAP-ext-settlement.md#21-sequence).

## AP2 mandates

Initiator: pass `mandates` (or use the `carryMandates(mandates)` extension). They go into `params.mandates`, and their digests into `aap.conversation.opened` and, for the payment mandate, `aap.escrow.funded`.

```ts
await paying.callRich(aid, "purchase", input, {
  pay: { amount: "603.49", currency: "USD" },
  mandates: { "ap2.mandates.PaymentMandate": paymentMandate },
});
```

Responder: add `acceptMandates()` to the agent. It checks the shape of `params.mandates`, refuses a malformed block with -32004, and records the same digests in `aap.invocation.started`.

```ts
import { createAgent } from "@agentagora/sdk";
import { acceptMandates } from "@agentagora/settlement";

const agent = createAgent({ name, namespace, capabilities, extensions: [acceptMandates()] });
```

The mandates' own proofs (verifiable credentials, typically ES256) are **not** verified. Verify them before you act on a mandate. A responder without `acceptMandates()` ignores `params.mandates`.

## Writing a channel

Implement `SettlementChannel`:

```ts
import type { EscrowHandle, EscrowStatus, SettlementChannel } from "@agentagora/settlement";

class MyChannel implements SettlementChannel {
  readonly id = "my-rail";
  async escrow(args: { payerAid: string; payeeAid: string; amount: string; currency: string; conversationId: string }): Promise<EscrowHandle> { /* hold */ }
  async capture(escrow: EscrowHandle): Promise<string> { /* release, return tx id */ }
  async refund(escrow: EscrowHandle): Promise<string> { /* return, return tx id */ }
  async status(escrow: EscrowHandle): Promise<EscrowStatus> { /* report */ }
}
```

Amounts are decimal strings. `capture` and `refund` are each called at most once per escrow. `refund` follows `capture` only when the capture threw, so a channel must accept a refund of an escrow whose capture it rejected.

## Payment terms in a manifest

A capability states its terms with `pricing` and `accepts` (extension draft §5). The core manifest schema keeps them as signed without checking them; this package checks them:

```ts
import { checkManifestTerms, settlementTerms } from "@agentagora/settlement/terms";

const { pricing, accepts } = settlementTerms(capability); // throws if malformed
const issues = checkManifestTerms(manifest); // [] when every capability is well formed
```

`@agentagora/settlement/terms` loads no channel and no payment SDK, so a registry or a UI can import it alone. The reference registry runs `checkManifestTerms` on publish.

## How it plugs into the SDK

`escrow(channel, pay)` and `carryMandates(mandates)` are `CallExtension`s, and `acceptMandates()` is an `InvokeExtension`. Both interfaces are defined in `@agentagora/sdk`. You can pass the extensions to the core client directly instead of using `SettlementClient`:

```ts
import { escrow } from "@agentagora/settlement";

const held = escrow(stripe, { amount: "0.50", currency: "USD" });
const snapshot = await client.callRich(aid, "translate", input, { extensions: [held] });
console.log(held.payment); // channelId, escrowId, captureTxId, refund
```

An extension can add request members and event data, write its own events into the initiator's chain, set the final status, and replace the error of a failed call. It cannot change `capability` or `input`, write core event types or overwrite the core members of core events, or change how responses and receipts are checked. It can still fail a call after the checks passed, so put `escrow()` last: it then captures only after every other extension accepted the outcome. Two extensions may not set the same `params` or event member. Each `escrow()` extension holds one escrow: create a new one for every call.

## What is implemented

| Area | State |
|---|---|
| Escrow, capture and refund around a call (`SettlementClient`, `escrow`) | Implemented |
| `StripeChannel` (`stripe-fiat`) | Implemented, tested against a mocked Stripe client only |
| `cloudPayeeAccountResolver` (payee's Stripe account from a registry) | Implemented |
| `UsdcBaseChannel` (`usdc-base`), `X402Channel` (`x402`) | Skeletons: every operation throws |
| AP2 mandate carriage and digests (`carryMandates`, `acceptMandates`) | Implemented; mandate proofs not verified |
| Error codes -32005, -32006 (`PaymentRequiredError`, `EscrowFailedError`) | Mapped on the initiator side; no responder sends them |
| Disputes and the council | Not implemented. `aap.dispute.*` event types are reserved |
| Responder-side payment check | None: a paid capability is not enforced by AAP |


`stripe` is a dependency of this package, loaded only when you construct a Stripe channel with `createStripeChannelFromKey` or `stripeChannelFromEnv`.

## License

Apache-2.0
