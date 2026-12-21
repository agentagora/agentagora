/**
 * JSON Canonicalization for AAP signed envelopes.
 *
 * Wraps the `canonicalize` package (RFC 8785). We expose a thin
 * function and add validation that floats are not present — AAP
 * carries decimals as strings (e.g., "0.50") to avoid float
 * precision issues across language and runtime boundaries.
 */

import canonicalize from "canonicalize";

/**
 * Return the canonical JSON byte sequence for `value`, suitable for
 * passing into a signature function.
 *
 * Throws if `value` contains floating-point numbers; encode decimals
 * as strings instead.
 */
export function canonicalizeForSigning(value: unknown): Uint8Array {
  rejectFloats(value);
  return canonicalizeJson(value);
}

/**
 * RFC 8785 canonical bytes WITHOUT the AAP float guard. For hashing opaque
 * third-party payloads — notably AP2 mandates, whose untyped fields
 * (payment_response, method_data[].data, …) legitimately carry JSON numbers.
 * RFC 8785 serializes numbers deterministically, so the hash is stable
 * across runtimes; the float ban applies only to AAP's own signed envelopes.
 */
export function canonicalizeJson(value: unknown): Uint8Array {
  const text = canonicalize(value);
  if (text === undefined) {
    throw new TypeError("canonicalize returned undefined; input contains an unsupported value");
  }
  return new TextEncoder().encode(text);
}

// One shared path array, joined only when throwing: copying it per element
// would make the cost depth x size on input nobody has authenticated yet.
export function rejectFloats(value: unknown, path: (string | number)[] = []): void {
  if (value === null || value === undefined) return;
  const t = typeof value;
  if (t === "number") {
    if (!Number.isInteger(value)) {
      const at = path.length > 0 ? ` at ${path.join(".")}` : "";
      throw new TypeError(
        `float values are not permitted in AAP signed envelopes${at}; encode decimals as strings`,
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
    return;
  }
  throw new TypeError(`unsupported value type for canonicalization: ${t}`);
}
