/**
 * Wire-level constants. Do not duplicate these elsewhere.
 *
 * Anything that has a value in the AAP wire format and is referred to
 * by name in code lives here.
 */

/** AAP protocol version this package emits on every signed envelope. */
export const AAP_VERSION = "0.3" as const;

/**
 * Wire versions this package accepts on inbound envelopes.
 *
 * v0.3 is a breaking revision of v0.2 (v0.3 draft §9, §13): the result
 * digest is salted and the nonce has a fixed format, so a v0.1 or v0.2
 * peer computes different digests. An implementation is not expected to
 * speak both, and a receiver refuses any other version with -32009.
 */
export const SUPPORTED_AAP_VERSIONS = ["0.3"] as const;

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
  /**
   * Single-party records (v0.3 draft §7.9): one party's own signed statement
   * of a call whose other side signs nothing. Never a receipt (§7.5).
   */
  OutboundRecorded: "aap.outbound.recorded",
  InboundRecorded: "aap.inbound.recorded",
  ToolCalled: "aap.tool.called",
  ToolServed: "aap.tool.served",
} as const;

export type AuditEventType = (typeof AuditEventTypes)[keyof typeof AuditEventTypes];
