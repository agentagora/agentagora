/**
 * Ed25519 signing and verification of AAP envelopes.
 *
 * Uses @noble/ed25519 (pure JS, runs on every supported runtime
 * including Cloudflare Workers — no Node `crypto` dependency).
 */

import type {
  AuditEvent,
  RpcRequestEnvelope,
  RpcResponseEnvelope,
  Signature,
} from "@agentagora/protocol";
import * as ed from "@noble/ed25519";
import { canonicalizeForSigning, rejectFloats } from "./canonical.js";

// @noble/ed25519 v2 requires a synchronous SHA-512 implementation.
// We import it lazily so this file remains tree-shakeable for users
// who only use type imports.
import { sha512 } from "@noble/hashes/sha512";
ed.etc.sha512Sync = (...m) => sha512(ed.etc.concatBytes(...m));

const PLACEHOLDER_SIG: Signature = {
  alg: "EdDSA",
  key_id: "",
  value: "",
};

/** Generate a new Ed25519 private key. */
export function generatePrivateKey(): Uint8Array {
  return ed.utils.randomPrivateKey();
}

/** Derive the public key (raw 32 bytes) from a private key. */
export async function publicKeyFrom(privateKey: Uint8Array): Promise<Uint8Array> {
  return ed.getPublicKey(privateKey);
}

/** base64url encode (without padding). */
export function b64uEncode(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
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
 * False for encodings that are not on the curve and for the eight
 * small-order points: under one of those, a fixed signature verifies for
 * any message, so it identifies nobody.
 */
export function isUsablePublicKey(publicKey: Uint8Array): boolean {
  try {
    if (publicKey.length !== 32) return false;
    return !ed.ExtendedPoint.fromHex(publicKey, false).isSmallOrder();
  } catch {
    return false;
  }
}

/**
 * Verify an Ed25519 signature, refusing the degenerate cases the underlying
 * library lets through: a small-order public key, and a signature whose R is
 * a small-order point. With R = identity the key's holder can make one
 * signature that verifies for every message, which would be a receipt that
 * states nothing. Returns false on malformed input.
 */
export async function verifyEd25519(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): Promise<boolean> {
  try {
    if (signature.length !== 64 || !isUsablePublicKey(publicKey)) return false;
    // Lenient decoding, so that non-canonical encodings are caught as well.
    if (ed.ExtendedPoint.fromHex(signature.slice(0, 32), true).isSmallOrder()) return false;
    return await ed.verifyAsync(signature, message, publicKey);
  } catch {
    return false;
  }
}

/** A 64-byte signature in base64url. Checked before any costly work. */
const SIGNATURE_VALUE = /^[A-Za-z0-9_-]{86}(==)?$/;

/**
 * Sign an AAP envelope in place.
 *
 * The signature is computed over the JCS canonicalization of the
 * full envelope with `aap.signature.value` cleared. The resulting
 * signature is then written back into `aap.signature`.
 */
export async function signEnvelope<T extends RpcRequestEnvelope | RpcResponseEnvelope>(
  envelope: T,
  options: { privateKey: Uint8Array; keyId: string },
): Promise<T> {
  envelope.aap = {
    ...envelope.aap,
    signature: { ...PLACEHOLDER_SIG, key_id: options.keyId },
  };
  const bytes = canonicalizeForSigning(envelope);
  const sig = await ed.signAsync(bytes, options.privateKey);
  envelope.aap.signature = {
    alg: "EdDSA",
    key_id: options.keyId,
    value: b64uEncode(sig),
  };
  return envelope;
}

/**
 * Verify an AAP envelope's signature against a public key.
 * Returns `true` iff the signature is valid; see `verifyEd25519` for the
 * degenerate cases it refuses. Never throws on malformed input.
 */
export async function verifyEnvelope(
  envelope: RpcRequestEnvelope | RpcResponseEnvelope,
  publicKey: Uint8Array,
): Promise<boolean> {
  try {
    const sig = envelope.aap.signature;
    if (!SIGNATURE_VALUE.test(sig.value)) return false;
    const sigBytes = b64uDecode(sig.value);
    // On the original: cloning turns a non-finite number (`1e999` parses to
    // Infinity) into null, so it would pass for a null that was signed.
    rejectFloats(envelope);
    const cloned = JSON.parse(JSON.stringify(envelope)) as typeof envelope;
    cloned.aap.signature = { alg: sig.alg, key_id: sig.key_id, value: "" };
    // Inside the try: an envelope that cannot be canonicalized (it carries
    // a non-integer number) is an invalid envelope, not a crash.
    const bytes = canonicalizeForSigning(cloned);
    return await verifyEd25519(sigBytes, bytes, publicKey);
  } catch {
    return false;
  }
}

/**
 * Sign an audit event in place.
 *
 * Computes the signature over the JCS canonicalization of the event
 * with `signature.value` cleared, then writes the signature back into
 * `event.signature`.
 */
export async function signAuditEvent(
  event: AuditEvent,
  options: { privateKey: Uint8Array; keyId: string },
): Promise<AuditEvent> {
  event.signature = { ...PLACEHOLDER_SIG, key_id: options.keyId };
  const bytes = canonicalizeForSigning(event);
  const sig = await ed.signAsync(bytes, options.privateKey);
  event.signature = {
    alg: "EdDSA",
    key_id: options.keyId,
    value: b64uEncode(sig),
  };
  return event;
}

/**
 * Verify an audit event's signature against a public key.
 * Returns `true` iff the signature is valid; see `verifyEd25519` for the
 * degenerate cases it refuses. Never throws on malformed input.
 */
export async function verifyAuditEvent(event: AuditEvent, publicKey: Uint8Array): Promise<boolean> {
  try {
    if (!SIGNATURE_VALUE.test(event.signature.value)) return false;
    const sigBytes = b64uDecode(event.signature.value);
    rejectFloats(event); // on the original, as in verifyEnvelope
    const cloned = JSON.parse(JSON.stringify(event)) as AuditEvent;
    cloned.signature = {
      alg: cloned.signature.alg,
      key_id: cloned.signature.key_id,
      value: "",
    };
    const bytes = canonicalizeForSigning(cloned);
    return await verifyEd25519(sigBytes, bytes, publicKey);
  } catch {
    return false;
  }
}
