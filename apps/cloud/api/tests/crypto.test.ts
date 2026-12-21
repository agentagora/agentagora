import * as ed from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha512";
import { describe, expect, it } from "vitest";
import { canonicalizeJsonBytes, verifyAuditEvent, verifyEd25519 } from "../src/_crypto.js";

describe("verifyEd25519", () => {
  it("refuses a small-order key, under which one signature fits every message", async () => {
    // Keys pinned before publish refused them can still be in storage, and
    // audit ingest verifies against the pinned key.
    const identity = new Uint8Array(32);
    identity[0] = 1;
    const anySig = new Uint8Array(64);
    anySig[0] = 1;
    const message = new TextEncoder().encode("anything");
    expect(await ed.verifyAsync(anySig, message, identity)).toBe(true);
    expect(await verifyEd25519(anySig, message, identity)).toBe(false);
  });

  it("refuses R = identity, which a signer can make fit every message", async () => {
    const L = 2n ** 252n + 27742317777372353535851937790883648493n;
    const num = (b: Uint8Array) => b.reduceRight((n, x) => (n << 8n) | BigInt(x), 0n);
    const key = ed.utils.randomPrivateKey();
    const h = sha512(key).slice(0, 32);
    h[0] = (h[0] as number) & 248;
    h[31] = ((h[31] as number) & 127) | 64;
    // S = H("") * a: the library hashes nothing when R is the identity.
    const S = ((num(sha512(new Uint8Array(0))) % L) * (num(h) % L)) % L;
    const sig = new Uint8Array(64);
    sig[0] = 1;
    for (let i = 0; i < 32; i++) sig[32 + i] = Number((S >> BigInt(8 * i)) & 255n);
    const pub = await ed.getPublicKeyAsync(key);
    const message = new TextEncoder().encode("anything");
    expect(await ed.verifyAsync(sig, message, pub)).toBe(true);
    expect(await verifyEd25519(sig, message, pub)).toBe(false);
  });

  it("still accepts an ordinary key", async () => {
    const key = ed.utils.randomPrivateKey();
    const message = new TextEncoder().encode("anything");
    const sig = await ed.signAsync(message, key);
    expect(await verifyEd25519(sig, message, await ed.getPublicKeyAsync(key))).toBe(true);
  });
});

describe("verifyAuditEvent", () => {
  it("refuses a signed null replaced by a non-finite number", async () => {
    const key = ed.utils.randomPrivateKey();
    const pub = await ed.getPublicKeyAsync(key);
    const event = {
      event_id: "evt_1",
      data: { note: null },
      signature: { alg: "EdDSA", key_id: "k", value: "" },
    };
    const sig = await ed.signAsync(canonicalizeJsonBytes(event), key);
    event.signature.value = Buffer.from(sig).toString("base64url");
    expect(await verifyAuditEvent(event as never, pub)).toBe(true);
    // `1e999` parses to Infinity, which JSON.stringify writes as null.
    const swapped = JSON.parse(JSON.stringify(event).replace('"note":null', '"note":1e999'));
    expect(await verifyAuditEvent(swapped, pub)).toBe(false);
  });
});
