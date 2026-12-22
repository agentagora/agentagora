/**
 * @agentagora/settlement — the AAP settlement extension.
 *
 * Escrow, capture and refund around a call, the settlement channels that
 * move the money, and AP2 mandate carriage. None of it is part of the AAP
 * core: a core implementation ignores the members and events defined here.
 * See ../../docs/AAP-ext-settlement.md.
 *
 * Public API:
 *   - SettlementClient       — paid calls on top of an AgentAgoraClient
 *   - escrow()               — the CallExtension behind a paid call
 *   - carryMandates() / acceptMandates() — AP2 mandates, both sides
 *   - SettlementChannel      — the channel contract, and its implementations
 *   - CallRefundedError, PaymentRequiredError, EscrowFailedError
 *   - settlementTerms() / checkManifestTerms() — a capability's `pricing`
 *     and `accepts` (also at @agentagora/settlement/terms)
 */

export {
  Ap2,
  MANDATES_PARAM,
  SettlementChannels,
  SettlementErrorCodes,
  SettlementErrorNames,
  SettlementEventTypes,
} from "./constants.js";
export type { SettlementChannelId, SettlementEventType } from "./constants.js";
export {
  CallRefundedError,
  EscrowFailedError,
  PaymentRequiredError,
  settlementErrorFromRpc,
} from "./errors.js";
export { SettlementClient, escrow } from "./client.js";
export type {
  EscrowExtension,
  PaidConversationSnapshot,
  PaymentRecord,
  PayOptions,
  SettlementCallOptions,
  SettlementClientOptions,
} from "./client.js";
export { acceptMandates, carryMandates, hashMandate, mandateHashes } from "./ap2.js";
export * from "./ap2-schemas.js";
export {
  PricingModelSchema,
  PricingSchema,
  SettlementTermsSchema,
  checkManifestTerms,
  settlementTerms,
} from "./terms.js";
export type { Pricing, PricingModel, SettlementTerms } from "./terms.js";
export type {
  EscrowHandle,
  EscrowState,
  EscrowStatus,
  SettlementChannel,
} from "./channel.js";
export {
  type StripeChannelFromKeyOptions,
  type StripeChannelOptions,
  type StripeLike,
  StripeChannel,
  cloudPayeeAccountResolver,
  createStripeChannelFromKey,
  stripeChannelFromEnv,
} from "./channels/stripe.js";
export { UsdcBaseChannel } from "./channels/usdc-base.js";
export type { UsdcBaseChannelOptions } from "./channels/usdc-base.js";
export { X402Channel } from "./channels/x402.js";
export type { X402ChannelOptions } from "./channels/x402.js";
