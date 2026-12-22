/**
 * Extension points for protocol extensions such as settlement
 * (`@agentagora/settlement`).
 *
 * The AAP core defines one exchange, `aap.invoke`, and the records both
 * sides keep of it. An extension can add members to the request's
 * `params`, add data to the events the core writes, write events of its own
 * into the initiator's chain, and refuse a request on the responder side.
 * It cannot change the request's `capability` or `input`, write core event
 * types, overwrite the core members of core events, or change how responses
 * and receipts are checked. Two extensions may not set the same `params` or
 * event member. An extension can still fail a call after the checks passed,
 * and the status it returns is not checked, so the order of extensions
 * matters.
 */

import type { AuditEvent, ConversationStatus } from "@agentagora/protocol";

/** `params` members owned by the core. An extension may not set them. */
export const CORE_PARAMS = ["capability", "input"] as const;

/** What an initiator-side extension knows about the call it takes part in. */
export interface CallInfo {
  readonly conversationId: string;
  /** AID of the initiator (the client's `fromAid`). */
  readonly initiator: string;
  /** AID of the responder. */
  readonly responder: string;
  readonly capability: string;
}

export interface CallContext extends CallInfo {
  /**
   * Append an event signed by the initiator to its chain for this call.
   * Events are written in call order, after `aap.conversation.opened` and
   * before `aap.conversation.archived`. Rejects a core event type, and any
   * write once the chain is archived.
   */
  record(type: string, data: Record<string, unknown>): Promise<AuditEvent>;
}

/** A verified outcome: the response and its receipt passed every check. */
export type CallOutcome =
  | { readonly ok: true; readonly result: unknown; readonly receipt: AuditEvent }
  | {
      readonly ok: false;
      readonly error: { code: number; message: string; data?: Record<string, unknown> };
      readonly receipt: AuditEvent;
    };

/**
 * Takes part in one call made with `AgentAgoraClient.callRich`. Pass it in
 * `CallOptions.extensions`. Hooks run in the order the extensions are given.
 */
export interface CallExtension {
  /**
   * Before anything is written or sent. `params` is merged into the request
   * next to `capability` and `input`, and `opened` into the data of
   * `aap.conversation.opened`. Throwing aborts the call before it starts:
   * no event is written.
   */
  prepare?(
    call: CallInfo,
  ): { params?: Record<string, unknown>; opened?: Record<string, unknown> } | undefined;
  /**
   * After `aap.conversation.opened` is written and before the request is
   * sent. Throwing aborts the call: `onAbort` runs, the chain is closed as
   * cancelled, and nothing is sent.
   */
  beforeSend?(ctx: CallContext): Promise<void>;
  /**
   * After a verified outcome, before `aap.conversation.archived`. The
   * returned `status` replaces the one the archived event and the snapshot
   * would carry. Throwing turns the call into a failure: `onAbort` runs.
   */
  afterOutcome?(
    ctx: CallContext,
    outcome: CallOutcome,
  ): Promise<{ status?: ConversationStatus } | undefined>;
  /**
   * The call failed without a verified outcome, or a hook threw. Returns an
   * error to throw in place of the current one, or undefined to keep it.
   * Runs for every extension of the call, whether or not its earlier hooks
   * ran, so it must check its own state. It should not throw; if it does,
   * the call's error is kept.
   */
  onAbort?(ctx: CallContext, error: unknown): Promise<unknown>;
}

/** What a responder-side extension knows about an authenticated request. */
export interface InvokeInfo {
  readonly conversationId: string;
  /** AID of the initiator. The request's signature has been verified. */
  readonly from: string;
  readonly capability: string;
  /** Digest of the signed request, as recorded in the core events. */
  readonly requestHash: string;
}

/** A refusal, recorded and returned like any other failure. */
export interface InvokeRefusal {
  readonly code: number;
  readonly message: string;
  readonly data?: Record<string, unknown>;
}

/**
 * Takes part in every request an agent handles. Pass it in
 * `AgentOptions.extensions`.
 */
export interface InvokeExtension {
  /**
   * Called for an authenticated request after its input is validated and
   * before the handler runs. `params` is the request's `params` as received.
   * Return data to add to `aap.invocation.started`, or a refusal: the
   * request then ends in `aap.invocation.failed` and the handler does not
   * run. Throwing counts as a refusal with code -32099.
   */
  inspect(
    params: Readonly<Record<string, unknown>>,
    request: InvokeInfo,
  ):
    | Promise<{ started?: Record<string, unknown> } | { refuse: InvokeRefusal }>
    | { started?: Record<string, unknown> }
    | { refuse: InvokeRefusal };
}
