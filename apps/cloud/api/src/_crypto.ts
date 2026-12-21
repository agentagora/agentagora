/**
 * Detached-signature primitives for manifest publishes.
 *
 * Tiny copy of what the SDK does for envelope signing: canonicalize a
 * JSON value to bytes per RFC 8785 (JCS), and verify an Ed25519
 * signature over those bytes. Kept inside cloud-api so the control
 * plane doesn't pull in the client SDK; if a third consumer appears
 * the right move is to promote these primitives to @agentagora/protocol.
 */

import type { AuditEvent } from "@agentagora/protocol";
import * as ed from "@noble/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { sha512 } from "@noble/hashes/sha512";
import canonicalize from "canonicalize";

// @noble/ed25519 v2 needs a synchronous SHA-512 implementation.
ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

/**
 * RFC 8785 canonicalization. Throws on floats — AAP carries decimals
 * as strings to avoid cross-runtime precision drift.
 */
export function canonicalizeJsonBytes(value: unknown): Uint8Array {
  rejectFloats(value);
  const text = canonicalize(value);
  if (text === undefined) {
    throw new TypeError("canonicalize returned undefined; input contains an unsupported value");
  }
  return new TextEncoder().encode(text);
}

/** base64url decode. Accepts with or without padding. */
export function b64uDecode(value: string): Uint8Array {
  const pad = "=".repeat((4 - (value.length % 4)) % 4);
  const normalized = (value + pad).replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/**
 * Whether `publicKey` is a point a signature can mean something under.
 * Rejects encodings that are not on the curve and the eight small-order
 * points: under one of those, a fixed signature verifies for any message,
 * so a manifest "signed" with it could be replaced freely.
 */
export function isUsableEd25519Key(publicKey: Uint8Array): boolean {
  if (publicKey.length !== 32) return false;
  try {
    return !ed.ExtendedPoint.fromHex(publicKey, false).isSmallOrder();
  } catch {
    return false;
  }
}

/**
 * Verify `signature` over `bytes` using the given Ed25519 public key.
 * Returns false on any malformed input, and for a small-order key or R, rather
 * than throwing — the caller turns that into an HTTP 401.
 */
export async function verifyEd25519(
  signature: Uint8Array,
  bytes: Uint8Array,
  publicKey: Uint8Array,
): Promise<boolean> {
  if (signature.length !== 64 || !isUsableEd25519Key(publicKey)) return false;
  try {
    // A small-order R lets the key's holder make one signature that verifies
    // for every message. Lenient decoding also catches odd encodings of it.
    if (ed.ExtendedPoint.fromHex(signature.slice(0, 32), true).isSmallOrder()) return false;
    return await ed.verifyAsync(signature, bytes, publicKey);
  } catch {
    return false;
  }
}

/**
 * Verify an audit event's signature against `publicKey`. The event's
 * canonical bytes are computed with `signature.value` cleared, exactly
 * matching the SDK's signing path.
 */
export async function verifyAuditEvent(event: AuditEvent, publicKey: Uint8Array): Promise<boolean> {
  if (!event.signature?.value) return false;
  let sigBytes: Uint8Array;
  try {
    sigBytes = b64uDecode(event.signature.value);
  } catch {
    return false;
  }
  const cloned = JSON.parse(JSON.stringify(event)) as AuditEvent;
  cloned.signature = { ...cloned.signature, value: "" };
  let bytes: Uint8Array;
  try {
    // On the original: cloning turns a non-finite number into null.
    rejectFloats(event);
    bytes = canonicalizeJsonBytes(cloned);
  } catch {
    return false;
  }
  return verifyEd25519(sigBytes, bytes, publicKey);
}

/**
 * Hash an audit event's canonical bytes (with signature.value cleared).
 * Format mirrors the SDK: `sha256:<hex>`. Used for chain validation
 * (next event's previous_event_hash must equal this).
 */
export function hashAuditEvent(event: AuditEvent): string {
  const cloned = JSON.parse(JSON.stringify(event)) as AuditEvent;
  cloned.signature = { ...cloned.signature, value: "" };
  const bytes = canonicalizeJsonBytes(cloned);
  const digest = sha256(bytes);
  let hex = "";
  for (const b of digest) hex += b.toString(16).padStart(2, "0");
  return `sha256:${hex}`;
}

// One shared path array, joined only when throwing: copying it per element
// would make the cost depth x size on input nobody has authenticated yet.
function rejectFloats(value: unknown, path: (string | number)[] = []): void {
  if (value === null || value === undefined) return;
  const t = typeof value;
  if (t === "number") {
    if (!Number.isInteger(value)) {
      const at = path.length > 0 ? ` at ${path.join(".")}` : "";
      throw new TypeError(
        `float values are not permitted in canonical JSON${at}; encode decimals as strings`,
      );
    }
    return;
  }
  if (t === "string" || t === "boolean") return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      path.push(i);
      rejectFloats(value[i], path);
      path.pop();
    }
    return;
  }
  if (t === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      path.push(k);
      rejectFloats(v, path);
      path.pop();
    }
  }
}
