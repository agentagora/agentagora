# Changelog — `@agentagora/settlement`

All notable changes to the settlement extension are recorded here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

## [Unreleased]

### Changed

- `hashMandate` uses the SDK's `hashJson`: the same unsalted digest as before. Mandate requests are stamped `0.3` like any other, since the SDK now speaks only that version.

### Added

- First version. Settlement leaves the AAP core ([issue 28](https://github.com/agentagora/agentagora/issues/28), decision A1), and this package takes what `@agentagora/sdk` and `@agentagora/protocol` held:
  - from the SDK: `StripeChannel`, `createStripeChannelFromKey`, `stripeChannelFromEnv`, `cloudPayeeAccountResolver`, `UsdcBaseChannel`, `X402Channel`, the `SettlementChannel` types, `CallRefundedError`, `PaymentRequiredError`, `EscrowFailedError`, `hashMandate`, `mandateHashes`;
  - from the protocol package: the AP2 mandate schemas, `Ap2`, `SettlementChannels`, the `aap.escrow.*` and `aap.dispute.*` event type names (`SettlementEventTypes`), and error codes -32005 and -32006 (`SettlementErrorCodes`).
- `SettlementClient` wraps an `AgentAgoraClient`. It takes the `pay` and `mandates` call options that `AgentAgoraClient` used to take, and the channels that used to be its `settlement` option.
- `escrow(channel, pay)` and `carryMandates(mandates)`: the same behaviour as `CallExtension`s, for use with the core client directly. An `escrow()` extension holds one escrow and refuses a second call. `SettlementClient` runs it after the caller's own extensions, so it captures only once they accepted the outcome.
- `acceptMandates()`: the responder's mandate check, as an `InvokeExtension`. The SDK's agent did this itself before.
- `settlementErrorFromRpc`: `AAPError.fromRpc` plus the two settlement codes.
- The manifest's payment terms, from the protocol package: `PricingSchema`, `PricingModelSchema`, `SettlementTermsSchema`, `settlementTerms(capability)` and `checkManifestTerms(manifest)`. Also exported from `@agentagora/settlement/terms`, which loads no channel and no payment SDK, for registries and UIs. A channel id must now be a non-empty string; the protocol package accepted `""`.
- `docs/AAP-ext-settlement.md`: the extension's working draft.

### Changed from the SDK's behaviour

- A paid call's snapshot reports payment in `payment` (`channelId`, `amount`, `currency`, `escrowId`, `captureTxId`, `refund`) instead of `priceAmount`, `currency`, `channel` and `refund`.
- When the channel fails to fund the escrow, the initiator's chain is now closed with `aap.conversation.archived` (`cancelled`). It used to stop after `aap.conversation.opened`.
