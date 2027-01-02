/**
 * Invocation records.
 *
 * The responder's `aap.invocation.started` / `aap.invocation.completed`
 * events and the initiator's `aap.acknowledged` event carry digests of the
 * signed request and of the result, so a chain states what was asked and
 * what came back, and the two parties' chains can be compared.
 *
 * `vectors/invocation-record.json` holds fixed inputs and expected outputs
 * for other implementations. Regenerate it with UPDATE_VECTORS=1.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AuditEvent, RpcRequestEnvelope, RpcResponseEnvelope } from "@agentagora/protocol";
import { describe, expect, it } from "vitest";
import {
  AAPError,
  AgentAgoraClient,
  INVOCATION_FAILED,
  type Transport,
  b64uDecode,
  b64uEncode,
  hashEnvelope,
  hashEvent,
  hashResult,
  publicKeyFrom,
  resultSalt,
  signAuditEvent,
  signEnvelope,
  verifyAuditEvent,
  verifyEnvelope,
} from "../src/index.js";
import { makeTwoAgentRig } from "./_fixtures.js";

const VECTORS_PATH = fileURLToPath(new URL("./vectors/invocation-record.json", import.meta.url));

function eventOfType(events: readonly AuditEvent[], type: string): AuditEvent {
  const found = events.find((e) => e.type === type);
  if (!found) throw new Error(`no ${type} event`);
  return found;
}

async function runPing() {
  const rig = await makeTwoAgentRig();
  let sent: RpcRequestEnvelope | undefined;
  const tap: Transport = {
    async send(envelope) {
      sent = structuredClone(envelope);
      return rig.transport.send(envelope);
    },
  };
  const client = new AgentAgoraClient({
    token: "test",
    transport: tap,
    registryResolver: rig.registry,
    fromAid: rig.aliceAid,
    signingKey: rig.aliceKey,
    signingKeyId: rig.aliceKeyId,
  });
  const conv = await client.callRich(rig.bobAgent.aid, "ping", { message: "hello" });
  const bobLog = rig.bobAgent.getAuditLog(conv.id);
  if (!bobLog || !sent) throw new Error("call did not reach the responder");
  return { rig, conv, sent, bobLog };
}

describe("invocation records", () => {
  it("both chains carry the digests of the request that was sent and the result that came back", async () => {
    const { conv, sent, bobLog } = await runPing();
    const started = eventOfType(bobLog.events, "aap.invocation.started");
    const completed = eventOfType(bobLog.events, "aap.invocation.completed");
    const ack = eventOfType(conv.audit.events, "aap.acknowledged");

    const requestHash = hashEnvelope(sent);
    const resultHash = hashResult(conv.result, sent.aap.nonce);
    expect(requestHash).toMatch(/^sha256:[0-9a-f]{64}$/);

    expect(started.data.request_hash).toBe(requestHash);
    expect(completed.data.request_hash).toBe(requestHash);
    expect(completed.data.result_hash).toBe(resultHash);
    // The initiator records the same pair, so the chains can be compared.
    expect(ack.data.request_hash).toBe(requestHash);
    expect(ack.data.result_hash).toBe(resultHash);
  });

  it("a third party can check a request and a result against the responder's signed event", async () => {
    const { rig, conv, sent, bobLog } = await runPing();
    const completed = eventOfType(bobLog.events, "aap.invocation.completed");
    const bobPub = await publicKeyFrom(rig.bobKey);

    expect(await verifyAuditEvent(completed, bobPub)).toBe(true);
    expect(completed.data.request_hash).toBe(hashEnvelope(sent));
    expect(completed.data.result_hash).toBe(hashResult(conv.result, sent.aap.nonce));

    // A different request or a different result does not match the record.
    const otherRequest = structuredClone(sent);
    (otherRequest.params as { input: { message: string } }).input.message = "something else";
    expect(hashEnvelope(otherRequest)).not.toBe(completed.data.request_hash);
    expect(hashResult({ reply: "pong: hello", echoedMessage: "forged" }, sent.aap.nonce)).not.toBe(
      completed.data.result_hash,
    );

    // Editing the digest in the event breaks the responder's signature.
    const edited = structuredClone(completed);
    edited.data.result_hash = hashResult({ reply: "forged" }, sent.aap.nonce);
    expect(await verifyAuditEvent(edited, bobPub)).toBe(false);
  });

  it("the request digest is over the signed bytes, whatever the signature value", () => {
    const base = {
      jsonrpc: "2.0",
      id: "req_1",
      method: "aap.invoke",
      params: { capability: "ping", input: { message: "hello" } },
      aap: {
        version: "0.3",
        conversation_id: "conv_1",
        timestamp: "2026-12-16T12:00:00.000Z",
        nonce: "nonce_0000000001",
        from: "aid:example:alice/orchestrator",
        to: "aid:example:bob/echo",
        signature: { alg: "EdDSA", key_id: "k", value: "AAAA" },
      },
    } as unknown as RpcRequestEnvelope;
    const resigned = structuredClone(base);
    resigned.aap.signature.value = "BBBB";
    expect(hashEnvelope(resigned)).toBe(hashEnvelope(base));

    const otherKey = structuredClone(base);
    otherKey.aap.signature.key_id = "k2";
    expect(hashEnvelope(otherKey)).not.toBe(hashEnvelope(base));
  });
});

type WithReceipt = RpcResponseEnvelope & { aap: { receipt?: AuditEvent } };

/** Alice's client over a transport that lets the test rewrite Bob's response. */
async function callWithRewrittenResponse(
  rewrite: (
    response: WithReceipt,
    rig: Awaited<ReturnType<typeof makeTwoAgentRig>>,
    request: RpcRequestEnvelope,
  ) => void | Promise<void>,
  capability: "ping" | "crash" = "ping",
) {
  const rig = await makeTwoAgentRig();
  const tap: Transport = {
    async send(envelope) {
      const response = structuredClone(await rig.transport.send(envelope)) as WithReceipt;
      await rewrite(response, rig, envelope as RpcRequestEnvelope);
      // Re-sign as Bob, so only the receipt check can catch the change.
      return signEnvelope(response, { privateKey: rig.bobKey, keyId: rig.bobKeyId });
    },
  };
  const client = new AgentAgoraClient({
    token: "test",
    transport: tap,
    registryResolver: rig.registry,
    fromAid: rig.aliceAid,
    signingKey: rig.aliceKey,
    signingKeyId: rig.aliceKeyId,
  });
  const input = capability === "ping" ? { message: "hello" } : {};
  return { rig, client, call: () => client.callRich(rig.bobAgent.aid, capability, input) };
}

describe("receipt returned in the response", () => {
  it("the initiator receives the responder's completed event and records its hash", async () => {
    const { rig, conv, bobLog } = await runPing();
    const completed = eventOfType(bobLog.events, "aap.invocation.completed");

    expect(conv.receipt).toEqual(completed);
    expect(await verifyAuditEvent(conv.receipt, await publicKeyFrom(rig.bobKey))).toBe(true);

    const ack = eventOfType(conv.audit.events, "aap.acknowledged");
    expect(ack.data.receipt_hash).toBe(hashEvent(completed));
  });

  it("rejects a result without a receipt", async () => {
    const { call } = await callWithRewrittenResponse((response) => {
      response.aap.receipt = undefined;
    });
    await expect(call()).rejects.toThrow(/receipt rejected: the response carries none/);
  });

  it("throws a refusal without a receipt instead of returning it as the outcome", async () => {
    const { call } = await callWithRewrittenResponse((response) => {
      response.aap.receipt = undefined;
    }, "crash");
    await expect(call()).rejects.toMatchObject({
      code: -32099,
      unconfirmed: true,
      message: expect.stringMatching(/without a receipt.*intentional handler failure/),
    });
  });

  it("rejects a result that the receipt does not cover", async () => {
    const { call } = await callWithRewrittenResponse((response) => {
      (response as { result: unknown }).result = { reply: "swapped", echoedMessage: "hello" };
    });
    await expect(call()).rejects.toThrow(/receipt rejected: result_hash does not match/);
  });

  it("rejects a receipt whose digests were edited after signing", async () => {
    const { call } = await callWithRewrittenResponse((response, _rig, request) => {
      (response as { result: unknown }).result = { reply: "swapped", echoedMessage: "hello" };
      const receipt = response.aap.receipt as AuditEvent;
      receipt.data.result_hash = hashResult(
        { reply: "swapped", echoedMessage: "hello" },
        request.aap.nonce,
      );
    });
    await expect(call()).rejects.toThrow(/receipt rejected: signature does not verify/);
  });

  it.each([
    ["more than 5 minutes before", -(5 * 60_000 + 5_000)],
    ["more than 30 seconds after", 35_000],
  ])("rejects a receipt dated %s the response arrived, as unconfirmed", async (_, offsetMs) => {
    const { call } = await callWithRewrittenResponse(async (response, rig) => {
      // Re-signed by the responder, so only the date is wrong.
      const receipt = response.aap.receipt as AuditEvent;
      receipt.timestamp = new Date(Date.now() + offsetMs).toISOString();
      await signAuditEvent(receipt, { privateKey: rig.bobKey, keyId: rig.bobKeyId });
    });
    const error = await call().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AAPError);
    expect((error as Error).message).toMatch(/receipt rejected: timestamp is outside the window/);
    expect((error as AAPError).unconfirmed).toBe(true);
  });

  it.each([
    ["4 min 55 s before", -(4 * 60_000 + 55_000)],
    ["25 s after", 25_000],
  ])("accepts a receipt dated %s the response arrived", async (_, offsetMs) => {
    const { call } = await callWithRewrittenResponse(async (response, rig) => {
      const receipt = response.aap.receipt as AuditEvent;
      receipt.timestamp = new Date(Date.now() + offsetMs).toISOString();
      await signAuditEvent(receipt, { privateKey: rig.bobKey, keyId: rig.bobKeyId });
    });
    const conv = await call();
    expect(conv.error).toBeUndefined();
    expect(conv.receipt).toBeDefined();
  });

  it("rejects a late failure receipt, and archives the call as unconfirmed", async () => {
    const { client, call } = await callWithRewrittenResponse(async (response, rig) => {
      const receipt = response.aap.receipt as AuditEvent;
      receipt.timestamp = new Date(Date.now() - 10 * 60_000).toISOString();
      await signAuditEvent(receipt, { privateKey: rig.bobKey, keyId: rig.bobKeyId });
    }, "crash");
    const error = (await call().catch((e: unknown) => e)) as AAPError;
    expect(error).toBeInstanceOf(AAPError);
    expect(error.message).toMatch(/receipt rejected: timestamp is outside the window/);
    expect(error.unconfirmed).toBe(true);
    const events = client.getAuditLog(error.conversationId as string)?.events ?? [];
    const archived = eventOfType(events, "aap.conversation.archived");
    expect(archived.data).toMatchObject({ unconfirmed: true });
    expect(archived.data.request_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(archived.data.receipt_hash).toBeUndefined();
  });

  it("rejects a receipt taken from another conversation", async () => {
    const other = await runPing();
    const foreign = eventOfType(other.bobLog.events, "aap.invocation.completed");
    const { call } = await callWithRewrittenResponse((response) => {
      response.aap.receipt = structuredClone(foreign);
    });
    const error = await call().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AAPError);
    expect((error as Error).message).toMatch(/receipt rejected/);
  });

  it("rejects a receipt that is another kind of event", async () => {
    const { call } = await callWithRewrittenResponse((response, rig) => {
      const receipt = response.aap.receipt as AuditEvent;
      const log = rig.bobAgent.getAuditLog(receipt.conversation_id);
      response.aap.receipt = structuredClone(
        eventOfType(log?.events ?? [], "aap.invocation.started"),
      );
    });
    await expect(call()).rejects.toThrow(/receipt rejected: type is aap.invocation.started/);
  });
});

describe("failed calls", () => {
  it("a handler that throws leaves a signed failure record on both sides", async () => {
    const rig = await makeTwoAgentRig();
    const conv = await rig.aliceClient.callRich(rig.bobAgent.aid, "crash", {});
    expect(conv.error?.code).toBe(-32099);

    const bobLog = rig.bobAgent.getAuditLog(conv.id);
    if (!bobLog) throw new Error("responder has no log");
    expect(bobLog.events.map((e) => e.type)).toEqual([
      "aap.invocation.started",
      "aap.invocation.failed",
    ]);
    const started = eventOfType(bobLog.events, "aap.invocation.started");
    const failed = eventOfType(bobLog.events, INVOCATION_FAILED);
    expect(failed.data).toEqual({
      capability: "crash",
      request_hash: started.data.request_hash,
      error_code: -32099,
    });
    expect(bobLog.verifyChain()).toBe(true);

    // The initiator holds the same event and records its hash.
    expect(conv.receipt).toEqual(failed);
    const archived = eventOfType(conv.audit.events, "aap.conversation.archived");
    expect(archived.data.request_hash).toBe(started.data.request_hash);
    expect(archived.data.receipt_hash).toBe(hashEvent(failed));
  });

  it("a request refused before the handler runs is recorded too", async () => {
    const rig = await makeTwoAgentRig();
    const conv = await rig.aliceClient.callRich(rig.bobAgent.aid, "no-such-capability", {});
    expect(conv.error?.code).toBe(-32004);

    const bobLog = rig.bobAgent.getAuditLog(conv.id);
    expect(bobLog?.events.map((e) => e.type)).toEqual(["aap.invocation.failed"]);
    expect(conv.receipt?.data.error_code).toBe(-32004);
    expect(conv.receipt?.data.capability).toBe("no-such-capability");
  });

  it("a request that fails authentication leaves no record", async () => {
    const rig = await makeTwoAgentRig();
    // Mallory signs as Alice with a key the registry does not know for her.
    const mallory = new AgentAgoraClient({
      token: "test",
      transport: rig.transport,
      registryResolver: rig.registry,
      fromAid: rig.aliceAid,
      signingKey: new Uint8Array(32).fill(9),
      signingKeyId: rig.aliceKeyId,
    });
    await expect(
      mallory.callRich(rig.bobAgent.aid, "ping", { message: "hello" }),
    ).rejects.toMatchObject({ code: -32001, unconfirmed: true });
    expect(rig.bobAgent.listConversations()).toEqual([]);
  });

  it("rejects a failure record that names a different error", async () => {
    const { call } = await callWithRewrittenResponse((response) => {
      const error = (response as { error?: { code: number } }).error;
      if (error) error.code = -32008;
    }, "crash");
    await expect(call()).rejects.toThrow(/receipt rejected: error_code does not match/);
  });
});

describe("invocation record test vectors", () => {
  it("fixed inputs produce the published digests and signatures", async () => {
    const aliceKey = new Uint8Array(32).fill(1);
    const bobKey = new Uint8Array(32).fill(2);
    const alice = "aid:example:alice/orchestrator";
    const bob = "aid:example:bob/echo";

    const request = {
      jsonrpc: "2.0",
      id: "req_0001",
      method: "aap.invoke",
      params: { capability: "ping", input: { message: "hello" } },
      aap: {
        version: "0.3",
        conversation_id: "conv_0001",
        timestamp: "2026-12-16T12:00:00.000Z",
        nonce: "q7Xb2LwP0sVd9KcA",
        from: alice,
        to: bob,
        signature: { alg: "EdDSA", key_id: `${alice}#k1`, value: "" },
      },
    } as unknown as RpcRequestEnvelope;
    await signEnvelope(request, { privateKey: aliceKey, keyId: `${alice}#k1` });
    const result = { reply: "pong: hello", echoedMessage: "hello" };
    const requestHash = hashEnvelope(request);
    const resultSaltValue = resultSalt(request.aap.nonce);
    const resultHash = hashResult(result, request.aap.nonce);

    const started = {
      event_id: "evt_0001",
      conversation_id: "conv_0001",
      type: "aap.invocation.started",
      timestamp: "2026-12-16T12:00:00.100Z",
      actor_aid: bob,
      previous_event_hash: null,
      data: { capability: "ping", from: alice, request_hash: requestHash },
      signature: { alg: "EdDSA", key_id: `${bob}#k1`, value: "" },
    } as unknown as AuditEvent;
    await signAuditEvent(started, { privateKey: bobKey, keyId: `${bob}#k1` });

    const completed = {
      event_id: "evt_0002",
      conversation_id: "conv_0001",
      type: "aap.invocation.completed",
      timestamp: "2026-12-16T12:00:00.200Z",
      actor_aid: bob,
      previous_event_hash: hashEvent(started),
      data: { capability: "ping", request_hash: requestHash, result_hash: resultHash },
      signature: { alg: "EdDSA", key_id: `${bob}#k1`, value: "" },
    } as unknown as AuditEvent;
    await signAuditEvent(completed, { privateKey: bobKey, keyId: `${bob}#k1` });

    const response = {
      jsonrpc: "2.0",
      id: "req_0001",
      result,
      aap: {
        version: "0.3",
        conversation_id: "conv_0001",
        timestamp: "2026-12-16T12:00:00.300Z",
        nonce: "Zt4mR8yQn1JwE6hU",
        from: bob,
        to: alice,
        receipt: completed,
        signature: { alg: "EdDSA", key_id: `${bob}#k1`, value: "" },
      },
    } as unknown as RpcResponseEnvelope;
    await signEnvelope(response, { privateKey: bobKey, keyId: `${bob}#k1` });

    const produced = {
      description:
        "Fixed inputs and expected outputs for AAP invocation records and the receipt returned in the response. Keys are test keys: the Ed25519 seeds are 32 bytes of 0x01 (initiator) and 32 bytes of 0x02 (responder). Digests are SHA-256 over RFC 8785 bytes, written as sha256:<hex>. result_hash is over {salt, result}, where result_salt is the SHA-256 of the UTF-8 bytes of aap.result: followed by the request nonce (AAP v0.3 draft §7.3).",
      keys: {
        initiator_public_key: b64uEncode(await publicKeyFrom(aliceKey)),
        responder_public_key: b64uEncode(await publicKeyFrom(bobKey)),
      },
      request,
      request_hash: requestHash,
      result,
      result_salt: resultSaltValue,
      result_hash: resultHash,
      responder_events: [started, completed],
      responder_event_hashes: [hashEvent(started), hashEvent(completed)],
      response,
      receipt_hash: hashEvent(completed),
    };

    if (process.env.UPDATE_VECTORS) {
      writeFileSync(VECTORS_PATH, `${JSON.stringify(produced, null, 2)}\n`);
    }
    const published = JSON.parse(readFileSync(VECTORS_PATH, "utf8"));
    expect(produced).toEqual(published);

    // The published file verifies on its own, without the private keys.
    const alicePub = b64uDecode(published.keys.initiator_public_key);
    const bobPub = b64uDecode(published.keys.responder_public_key);
    expect(await verifyEnvelope(published.request, alicePub)).toBe(true);
    for (const ev of published.responder_events) {
      expect(await verifyAuditEvent(ev, bobPub)).toBe(true);
    }
    expect(await verifyEnvelope(published.response, bobPub)).toBe(true);
    expect(await verifyAuditEvent(published.response.aap.receipt, bobPub)).toBe(true);
    expect(hashEvent(published.response.aap.receipt)).toBe(published.receipt_hash);
    expect(hashEnvelope(published.request)).toBe(published.request_hash);
    expect(hashResult(published.result, { salt: published.result_salt })).toBe(
      published.result_hash,
    );
    expect(resultSalt(published.request.aap.nonce)).toBe(published.result_salt);
    // Fixed literals, computed outside the SDK, so a regenerated file cannot
    // carry a wrong salt or digest unnoticed.
    expect(resultSalt("q7Xb2LwP0sVd9KcA")).toBe(
      "sha256:4fd1fc9a15bb855a23de08bd96c8d1fe078b27e6fef8ee5be3b69a23df1dbcb8",
    );
    expect(published.result_hash).toBe(
      "sha256:6da7750db253294277fcdc0be0d54ad4e3fd45ff5d2db0b7434d733296ec869f",
    );
    expect(published.responder_events[1].previous_event_hash).toBe(
      published.responder_event_hashes[0],
    );
  });
});
