/**
 * Wire-level constants. Do not duplicate these elsewhere.
 *
 * Anything that has a value in the AAP wire format and is referred to
 * by name in code lives here.
 */

/** AAP protocol version this package emits on every signed envelope. */
export const AAP_VERSION = "0.2" as const;

/**
 * Wire versions this package accepts on inbound envelopes.
 *
 * v0.2 is a backward-compatible MINOR over v0.1. What it added (AP2
 * mandate carriage, the `x402` channel) now lives in the settlement
 * extension, `@agentagora/settlement`.
 * Per the versioning policy, a v0.1 envelope MUST still validate — so we
 * accept the whole supported set inbound while only ever emitting the
 * latest (`AAP_VERSION`).
 */
export const SUPPORTED_AAP_VERSIONS = ["0.1", "0.2"] as const;

export type SupportedAapVersion = (typeof SUPPORTED_AAP_VERSIONS)[number];

/** Manifest schema version (independent of protocol version). */
export const MANIFEST_VERSION = 1 as const;

/**
 * JSON-RPC method names defined by AAP.
 *
 * The core defines one exchange, `aap.invoke`, as a request and a response.
 * The other seven v0.2 methods (handshake, authorize, progress, complete,
 * acknowledge, dispute, cancel) were never implemented and were removed
 * (v0.3 draft §6).
 */
export const Methods = {
  Invoke: "aap.invoke",
} as const;

export type Method = (typeof Methods)[keyof typeof Methods];

/** Audit event type names. */
export const AuditEventTypes = {
  ConversationOpened: "aap.conversation.opened",
  InvocationStarted: "aap.invocation.started",
  InvocationCompleted: "aap.invocation.completed",
  Acknowledged: "aap.acknowledged",
  ConversationArchived: "aap.conversation.archived",
  /**
   * Post-settlement outcome feedback (OPTIONAL) — the initiator scores the
   * responder's delivery (integer 0–100 + optional tags/comment) into its
   * own audit chain. This is the raw, evidence-backed data layer for
   * reputation (M7): no scoring semantics at the protocol level, and event
   * `type` is an open string at the wire level, so v0.1 verifiers remain
   * compatible.
   */
  FeedbackRecorded: "aap.feedback.recorded",
} as const;

export type AuditEventType = (typeof AuditEventTypes)[keyof typeof AuditEventTypes];
