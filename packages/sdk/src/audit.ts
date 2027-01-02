/**
 * Local-first audit log.
 *
 * Each event chains via `previous_event_hash` to the previous event's
 * canonical bytes (excluding signature.value). This makes the log
 * tamper-evident: any retroactive edit invalidates every subsequent
 * hash.
 *
 * Storage of the log itself is delegated to a pluggable adapter so
 * the SDK works on Node (filesystem), Workers (KV / R2), and tests
 * (in-memory).
 */

import type { AuditEvent, RpcRequestEnvelope, RpcResponseEnvelope } from "@agentagora/protocol";
import { sha256 } from "@noble/hashes/sha256";
import { canonicalizeForSigning, canonicalizeJson } from "./canonical.js";

/**
 * Event type for an authenticated request that was refused or that failed.
 * Not in AAP v0.2.1, whose event list has no failure record; event `type`
 * is an open string on the wire. See docs/invocation-records.md.
 */
export const INVOCATION_FAILED = "aap.invocation.failed";

/** Hash an event's canonical bytes (with signature.value cleared). */
export function hashEvent(event: AuditEvent): string {
  const cloned = JSON.parse(JSON.stringify(event)) as AuditEvent;
  // Exactly the fields the signature covers, so an extra member added to
  // `signature` after signing cannot change the hash of a valid event.
  cloned.signature = { alg: cloned.signature.alg, key_id: cloned.signature.key_id, value: "" };
  const bytes = canonicalizeForSigning(cloned);
  const digest = sha256(bytes);
  return `sha256:${toHex(digest)}`;
}

/**
 * Digest of a signed envelope: SHA-256 over the bytes its signature covers
 * (the RFC 8785 form of the envelope with `aap.signature.value` cleared).
 * Whoever holds the envelope can recompute it, and a valid signature on the
 * envelope is a signature over exactly these bytes. Recorded as
 * `request_hash` in audit events so a chain states which request it is about.
 */
export function hashEnvelope(envelope: RpcRequestEnvelope | RpcResponseEnvelope): string {
  const cloned = JSON.parse(JSON.stringify(envelope)) as typeof envelope;
  const sig = cloned.aap.signature;
  cloned.aap.signature = { alg: sig.alg, key_id: sig.key_id, value: "" };
  return `sha256:${toHex(sha256(canonicalizeForSigning(cloned)))}`;
}

/**
 * SHA-256 over the RFC 8785 bytes of any JSON value, as `sha256:<hex>`.
 * Plain JCS: unlike a signed envelope, the value may hold any JSON number.
 */
export function hashJson(value: unknown): string {
  return `sha256:${toHex(sha256(canonicalizeJson(value)))}`;
}

/**
 * The salt of a result digest: SHA-256 of the UTF-8 bytes of `aap.result:`
 * followed by the request's nonce, as `sha256:<hex>` (v0.3 draft §7.3). A
 * party that proves a result later discloses this salt, never the nonce,
 * which would let the recipient test guesses of the input.
 */
export function resultSalt(nonce: string): string {
  return `sha256:${toHex(sha256(new TextEncoder().encode(`aap.result:${nonce}`)))}`;
}

/**
 * Digest of a result value, recorded as `result_hash`: SHA-256 over the
 * RFC 8785 bytes of `{ salt, result }`, with the salt derived from the
 * request's nonce (v0.3 draft §7.3). It covers the value only, not the
 * envelope that carried it, so a record can be checked against a result and
 * its salt without the transport message. Without the salt, a guessed short
 * result cannot be confirmed, and equal results of different calls have
 * different digests. An absent result (`undefined`, which JSON cannot carry)
 * is hashed as `null`.
 *
 * Pass the request's `nonce`, or `{ salt }` when only the salt was disclosed.
 */
export function hashResult(result: unknown, key: string | { salt: string }): string {
  const salt = typeof key === "string" ? resultSalt(key) : key.salt;
  if (!/^sha256:[0-9a-f]{64}$/.test(salt)) {
    throw new Error("hashResult: a salt is sha256:<64 lowercase hex digits>");
  }
  return hashJson({ salt, result: result === undefined ? null : result });
}

function toHex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

export class AuditLog {
  readonly conversationId: string;
  private readonly _events: AuditEvent[] = [];

  constructor(conversationId: string) {
    this.conversationId = conversationId;
  }

  get events(): readonly AuditEvent[] {
    return this._events;
  }

  /**
   * Append an event. Throws if it doesn't chain to the current tail
   * or if the conversation_id mismatches.
   */
  append(event: AuditEvent): void {
    if (event.conversation_id !== this.conversationId) {
      throw new Error(
        `event conversation_id ${event.conversation_id} does not match log ${this.conversationId}`,
      );
    }
    const expectedPrev =
      this._events.length === 0
        ? null
        : hashEvent(this._events[this._events.length - 1] as AuditEvent);
    if (event.previous_event_hash !== expectedPrev) {
      throw new Error(
        `event ${event.event_id} previous_event_hash mismatch: expected ${expectedPrev}, got ${event.previous_event_hash}`,
      );
    }
    this._events.push(event);
  }

  /** Verify the chain integrity end-to-end. */
  verifyChain(): boolean {
    let prev: string | null = null;
    for (const ev of this._events) {
      if (ev.previous_event_hash !== prev) return false;
      prev = hashEvent(ev);
    }
    return true;
  }
}
