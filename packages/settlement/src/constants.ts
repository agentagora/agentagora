/**
 * Wire-level names of the settlement extension. See
 * `docs/AAP-ext-settlement.md`.
 */

/** Settlement channel identifiers, as listed in a manifest's `accepts`. */
export const SettlementChannels = {
  StripeFiat: "stripe-fiat",
  UsdcBase: "usdc-base",
  /**
   * AP2 x402 onchain stablecoin rail (USDC on Base). Escrow is held in an
   * escrow contract; x402 is the capture rail. See
   * `docs/AAP-spec-ap2-binding.md` §5.
   */
  X402: "x402",
} as const;

export type SettlementChannelId = (typeof SettlementChannels)[keyof typeof SettlementChannels];

/**
 * Event types the extension writes into the initiator's chain. Event
 * `type` is an open string on the wire, so a core verifier checks these
 * events like any other.
 */
export const SettlementEventTypes = {
  EscrowFunded: "aap.escrow.funded",
  EscrowCaptured: "aap.escrow.captured",
  EscrowRefunded: "aap.escrow.refunded",
  /** Reserved. Nothing writes it: disputes are not implemented. */
  DisputeOpened: "aap.dispute.opened",
  /** Reserved. Nothing writes it: disputes are not implemented. */
  DisputeResolved: "aap.dispute.resolved",
} as const;

export type SettlementEventType = (typeof SettlementEventTypes)[keyof typeof SettlementEventTypes];

/** JSON-RPC error codes the core reserves for this extension. */
export const SettlementErrorCodes = {
  PaymentRequired: -32005,
  EscrowFailed: -32006,
} as const;

export const SettlementErrorNames: Record<number, string> = {
  [SettlementErrorCodes.PaymentRequired]: "aap.payment_required",
  [SettlementErrorCodes.EscrowFailed]: "aap.escrow_failed",
};

/**
 * AP2 (Agent Payments Protocol) interop constants.
 *
 * AAP carries AP2 mandates verbatim. The mandate credentials carry their
 * own proof (typically ES256), verified independently of the EdDSA AAP
 * envelope. See `docs/AAP-spec-ap2-binding.md`.
 */
export const Ap2 = {
  /** Value for the `X-A2A-Extensions` header when AAP runs over an A2A transport. */
  ExtensionUri: "https://github.com/google-agentic-commerce/ap2/v1",
  /** `params.mandates` keys for each mandate type. */
  MandateKeys: {
    Intent: "ap2.mandates.IntentMandate",
    Cart: "ap2.mandates.CartMandate",
    Payment: "ap2.mandates.PaymentMandate",
  },
} as const;

/** The request `params` member that carries AP2 mandates. */
export const MANDATES_PARAM = "mandates";
