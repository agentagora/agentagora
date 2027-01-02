/**
 * What a responder refuses before it authenticates a request: versions it
 * does not implement, envelopes that break the wire format, and keys under
 * which a signature proves nothing.
 */

import {
  type AuditEvent,
  type RpcRequestEnvelope,
  RpcResponseEnvelopeSchema,
} from "@agentagora/protocol";
import * as ed from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha512";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AAPError,
  ErrorCodes,
  SUPPORTED_AAP_VERSIONS,
  VERSION_UNSUPPORTED,
  VersionUnsupportedError,
  b64uEncode,
  canonicalizeForSigning,
  capability,
  createAgent,
  signEnvelope,
  verifyAuditEvent,
  verifyEnvelope,
} from "../src/index.js";
import { verifyEd25519 } from "../src/signing.js";
import { type TwoAgentRig, makeTwoAgentRig } from "./_fixtures.js";

async function request(
  rig: TwoAgentRig,
  aap: Record<string, unknown> = {},
  top: Record<string, unknown> = {},
): Promise<RpcRequestEnvelope> {
  const envelope = {
    jsonrpc: "2.0",
    id: "req_1",
    method: "aap.invoke",
    params: { capability: "ping", input: { message: "hi" } },
    ...top,
    aap: {
      version: "0.3",
      conversation_id: "conv_1",
      timestamp: new Date().toISOString(),
      nonce: "nonce_0000000001",
      from: rig.aliceAid,
      to: rig.bobAgent.aid,
      signature: { alg: "EdDSA", key_id: rig.aliceKeyId, value: "" },
      ...aap,
    },
  } as unknown as RpcRequestEnvelope;
  return signEnvelope(envelope, { privateKey: rig.aliceKey, keyId: rig.aliceKeyId });
}

type ErrorBody = { error?: { code: number; message: string; data?: Record<string, unknown> } };

async function refused(rig: TwoAgentRig, envelope: RpcRequestEnvelope) {
  const response = await rig.bobAgent.handle(envelope);
  // Every refusal is a signed answer and leaves nothing in the log.
  expect(
    await verifyEnvelope(response, await rig.registry.resolvePublicKey(rig.bobAgent.aid)),
  ).toBe(true);
  expect(rig.bobAgent.listConversations()).toEqual([]);
  expect((response.aap as { receipt?: unknown }).receipt).toBeUndefined();
  const { error } = response as ErrorBody;
  if (!error) throw new Error("expected a refusal");
  return { response, error };
}

describe("wire version", () => {
  it.each([...SUPPORTED_AAP_VERSIONS])("accepts %s and echoes it", async (version) => {
    const rig = await makeTwoAgentRig();
    const response = await rig.bobAgent.handle(await request(rig, { version }));
    expect((response as ErrorBody).error).toBeUndefined();
    expect(response.aap.version).toBe(version);
  });

  it.each(["0.1", "0.2", "1.0", "9.9", "", "0.3.1"])("refuses %j with -32009", async (version) => {
    const rig = await makeTwoAgentRig();
    const { response, error } = await refused(rig, await request(rig, { version }));
    expect(error.code).toBe(-32009);
    expect(error.data).toEqual({ supported: ["0.3"] });
    // The refusal does not claim the version it refuses.
    expect(RpcResponseEnvelopeSchema.safeParse(response).success).toBe(true);
  });

  it("surfaces to a caller as VersionUnsupportedError", () => {
    const err = AAPError.fromRpc({ code: VERSION_UNSUPPORTED, message: "no" });
    expect(err).toBeInstanceOf(VersionUnsupportedError);
    expect(err.code).toBe(-32009);
  });
});

describe("envelope format", () => {
  it.each([
    ["empty nonce", { nonce: "" }, /aap\.nonce/],
    ["nonce under 12 bytes", { nonce: "AAAAAAAAAAAAAAA" }, /aap\.nonce/],
    ["nonce over 64 bytes", { nonce: "A".repeat(87) }, /aap\.nonce/],
    ["nonce of impossible length", { nonce: "A".repeat(17) }, /aap\.nonce/],
    ["nonce that is not base64url", { nonce: "nonce+0000000001" }, /aap\.nonce/],
    ["padded nonce", { nonce: "AAAAAAAAAAAAAAAAAA==" }, /aap\.nonce/],
    ["empty conversation id", { conversation_id: "" }, /aap\.conversation_id/],
    ["malformed sender AID", { from: "alice" }, /aap\.from/],
  ])("refuses %s", async (_name, aap, message) => {
    const rig = await makeTwoAgentRig();
    const { error } = await refused(rig, await request(rig, aap));
    expect(error.code).toBe(ErrorCodes.Unauthorized);
    expect(error.message).toMatch(message);
  });

  it("refuses a current timestamp in any other notation", async () => {
    const rig = await makeTwoAgentRig();
    const now = new Date();
    for (const timestamp of [
      now.toUTCString(),
      now.toISOString().replace(/\.\d{3}Z$/, "Z"),
      now.toISOString().replace("Z", "+00:00"),
    ]) {
      const { error } = await refused(rig, await request(rig, { timestamp }));
      expect(error.message).toMatch(/aap\.timestamp/);
    }
  });

  it.each([1.5, undefined, { a: 1 }, true])("answers a bad id (%j) with id null", async (id) => {
    const rig = await makeTwoAgentRig();
    const envelope = await request(rig);
    (envelope as { id: unknown }).id = id;
    const { response } = await refused(rig, envelope);
    expect(response.id).toBeNull();
  });

  it("refuses another signature algorithm", async () => {
    const rig = await makeTwoAgentRig();
    const envelope = await request(rig);
    (envelope.aap.signature as { alg: string }).alg = "none";
    const { error } = await refused(rig, envelope);
    expect(error.message).toMatch(/aap\.signature\.alg/);
  });

  it("answers a signature that is not base64url instead of throwing", async () => {
    const rig = await makeTwoAgentRig();
    const envelope = await request(rig);
    envelope.aap.signature.value = "%%%";
    const { error } = await refused(rig, envelope);
    expect(error.message).toMatch(/signature verification failed/);
  });
});

describe("AIDs outside the grammar", () => {
  const ping = capability({
    input: z.object({}),
    output: z.object({}),
    handler: () => ({}),
  });
  const options = { capabilities: { ping } };
  it("createAgent throws instead of serving an agent nobody can call", () => {
    expect(() => createAgent({ ...options, namespace: "bob", name: "code.review" })).toThrow(
      /not a valid AID/,
    );
    expect(() =>
      createAgent({ ...options, registry: "localhost:8787", namespace: "bob", name: "echo" }),
    ).toThrow(/not a valid AID/);
  });

  it("the client throws before it sends or funds anything", async () => {
    const rig = await makeTwoAgentRig({ aliceAid: "aid:agentagora:alice.b/o" });
    await expect(rig.aliceClient.call(rig.bobAgent.aid, "ping", { message: "x" })).rejects.toThrow(
      /`fromAid` .* is not a valid AID/,
    );
    const ok = await makeTwoAgentRig();
    await expect(ok.aliceClient.call("aid:x:bob/a.b", "ping", { message: "x" })).rejects.toThrow(
      /`aid` .* is not a valid AID/,
    );
  });
});

describe("signatures that say nothing", () => {
  const L = 2n ** 252n + 27742317777372353535851937790883648493n;
  const leBytes = (n: bigint) =>
    Uint8Array.from({ length: 32 }, (_, i) => Number((n >> BigInt(8 * i)) & 255n));
  const leNumber = (b: Uint8Array) => b.reduceRight((n, x) => (n << 8n) | BigInt(x), 0n);

  it("refuses R = identity, which a signer can make fit every message", async () => {
    const rig = await makeTwoAgentRig();
    const h = sha512(rig.aliceKey).slice(0, 32);
    h[0] = (h[0] as number) & 248;
    h[31] = ((h[31] as number) & 127) | 64;
    const a = leNumber(h) % L;
    const k = leNumber(sha512(new Uint8Array(0))) % L;
    const sig = new Uint8Array(64);
    sig[0] = 1;
    sig.set(leBytes((k * a) % L), 32);
    const pub = await rig.registry.resolvePublicKey(rig.aliceAid);
    // Sanity: the library accepts it for unrelated messages.
    for (const text of ["one", "two"]) {
      const message = new TextEncoder().encode(text);
      expect(await ed.verifyAsync(sig, message, pub)).toBe(true);
      expect(await verifyEd25519(sig, message, pub)).toBe(false);
    }
    const envelope = await request(rig);
    envelope.aap.signature.value = b64uEncode(sig);
    expect(await verifyEnvelope(envelope, pub)).toBe(false);
  });

  it("returns false for input that is not an envelope, an event or a key", async () => {
    const rig = await makeTwoAgentRig();
    const pub = await rig.registry.resolvePublicKey(rig.aliceAid);
    for (const bad of [null, {}, { aap: null }, { signature: null }]) {
      expect(await verifyEnvelope(bad as never, pub)).toBe(false);
      expect(await verifyAuditEvent(bad as never, pub)).toBe(false);
    }
    expect(await verifyEnvelope(await request(rig), undefined as never)).toBe(false);
  });
});

describe("float check", () => {
  it("still names the place of the offending number", () => {
    expect(() => canonicalizeForSigning({ ok: [1, { x: 2 }], bad: [0, { y: 0.5 }] })).toThrow(
      / at bad\.1\.y;/,
    );
  });
});

describe("small-order keys", () => {
  // The identity point, and the signature (R = identity, S = 0) that
  // verifies under it for every message.
  const identity = new Uint8Array(32);
  identity[0] = 1;
  const anySig = new Uint8Array(64);
  anySig[0] = 1;

  it("verifyEnvelope refuses one, whichever resolver supplied it", async () => {
    const rig = await makeTwoAgentRig();
    rig.registry.register(rig.aliceAid, identity);
    const envelope = await request(rig);
    envelope.aap.signature.value = "";
    // Sanity: the degenerate signature really does verify under that key.
    expect(await ed.verifyAsync(anySig, canonicalizeForSigning(envelope), identity)).toBe(true);
    envelope.aap.signature.value = b64uEncode(anySig);
    expect(await verifyEnvelope(envelope, identity)).toBe(false);
    const { error } = await refused(rig, envelope);
    expect(error.code).toBe(ErrorCodes.Unauthorized);
  });

  it("verifyAuditEvent refuses one, and does not throw on malformed input", async () => {
    const rig = await makeTwoAgentRig();
    await rig.bobAgent.handle(await request(rig));
    const event = rig.bobAgent.getAuditLog("conv_1")?.events[0] as AuditEvent;
    const pub = await rig.registry.resolvePublicKey(rig.bobAgent.aid);
    const withSig = (value: string): AuditEvent => ({
      ...event,
      signature: { ...event.signature, value },
    });
    expect(await verifyAuditEvent(event, pub)).toBe(true);
    expect(await ed.verifyAsync(anySig, canonicalizeForSigning(withSig("")), identity)).toBe(true);
    expect(await verifyAuditEvent(withSig(b64uEncode(anySig)), identity)).toBe(false);
    expect(await verifyAuditEvent(withSig("%%%"), pub)).toBe(false);
    expect(await verifyAuditEvent({ ...event, data: { x: 0.5 } }, pub)).toBe(false);
  });
});
