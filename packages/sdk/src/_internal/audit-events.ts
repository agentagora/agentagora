/**
 * Helper for emitting chained, signed audit events into an AuditLog.
 *
 * Lives in _internal because the chaining + signing pipeline is not
 * meant to be exposed directly to users — they interact with the SDK
 * via `client.callRich()` / `agent.getAuditLog()` instead.
 */

import type { AuditEvent } from "@agentagora/protocol";
import { type AuditLog, hashEvent } from "../audit.js";
import { signAuditEvent } from "../signing.js";
import { makeId, makeTimestamp } from "./ids.js";

/** Tail of the pending writes for each log, so writes run one at a time. */
const pending = new WeakMap<AuditLog, Promise<unknown>>();

/**
 * Create a signed event chained off the log's tail and append it.
 * Returns the appended event.
 *
 * Writes to one log are queued: reading the tail, signing and appending
 * must not interleave with another write, or both would chain off the same
 * event and the second append would be refused.
 */
export function writeEvent(
  log: AuditLog,
  options: Parameters<typeof writeEventNow>[1],
): Promise<AuditEvent> {
  const run = (pending.get(log) ?? Promise.resolve()).then(
    () => writeEventNow(log, options),
    () => writeEventNow(log, options),
  );
  pending.set(log, run);
  return run;
}

async function writeEventNow(
  log: AuditLog,
  options: {
    /** Core types come from `AuditEventTypes`; extensions name their own. */
    type: string;
    actorAid: string;
    privateKey: Uint8Array;
    keyId: string;
    data?: Record<string, unknown>;
  },
): Promise<AuditEvent> {
  const previous =
    log.events.length === 0 ? null : hashEvent(log.events[log.events.length - 1] as AuditEvent);

  const event: AuditEvent = {
    event_id: makeId("evt_"),
    conversation_id: log.conversationId,
    type: options.type,
    timestamp: makeTimestamp(),
    actor_aid: options.actorAid as never,
    previous_event_hash: previous,
    data: options.data ?? {},
    signature: { alg: "EdDSA", key_id: options.keyId, value: "" },
  };

  await signAuditEvent(event, { privateKey: options.privateKey, keyId: options.keyId });
  log.append(event);
  return event;
}
