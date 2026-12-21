/**
 * Invocation records under awkward conditions: replays near the edge of the
 * timestamp window, two requests racing on one conversation, results and
 * error details that cannot be signed, capability names that collide with
 * object internals, and receipts that state no outcome.
 */

import type { AuditEvent, RpcRequestEnvelope, RpcResponseEnvelope } from "@agentagora/protocol";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AAPError,
  AAP_VERSION,
  AgentAgoraClient,
  CallRefundedError,
  ErrorCodes,
  INVOCATION_FAILED,
  InMemoryNonceTracker,
  type SettlementChannel,
  type Transport,
  hashEvent,
  hashResult,
  publicKeyFrom,
  signAuditEvent,
  signEnvelope,
  verifyAuditEvent,
  verifyEnvelope,
} from "../src/index.js";
import { type TwoAgentRig, makeTwoAgentRig } from "./_fixtures.js";

type WithReceipt = RpcResponseEnvelope & { aap: { receipt?: AuditEvent } };
let counter = 0;

async function request(
  rig: TwoAgentRig,
  params: unknown,
  overrides: Partial<RpcRequestEnvelope["aap"]> = {},
): Promise<RpcRequestEnvelope> {
  counter += 1;
  const envelope = {
    jsonrpc: "2.0",
    id: `req_${counter}`,
    method: "aap.invoke",
    params,
    aap: {
      version: AAP_VERSION,
      conversation_id: `conv_${counter}`,
      timestamp: new Date().toISOString(),
      nonce: `nonce_${counter}`,
      from: rig.aliceAid,
      to: rig.bobAgent.aid,
      signature: { alg: "EdDSA", key_id: rig.aliceKeyId, value: "" },
      ...overrides,
    },
  } as unknown as RpcRequestEnvelope;
  return signEnvelope(envelope, { privateKey: rig.aliceKey, keyId: rig.aliceKeyId });
}

const ping = { capability: "ping", input: { message: "hi" } };
const types = (rig: TwoAgentRig, conversationId: string) =>
  (rig.bobAgent.getAuditLog(conversationId)?.events ?? []).map((e) => e.type);
const errorOf = (response: RpcResponseEnvelope) =>
  (response as { error?: { code: number; message: string; data?: unknown } }).error;

describe("replay window", () => {
  it("keeps a nonce for as long as a future-dated request stays acceptable", async () => {
    const tracker = new InMemoryNonceTracker();
    const envelope = { aap: { conversation_id: "c", from: "a", nonce: "n" } } as RpcRequestEnvelope;
    const t0 = 1_800_000_000_000;
    expect(await tracker.check(envelope, t0)).toBe(true);
    // A request dated 30 s ahead passes the timestamp window until 5 min 30 s
    // after it first arrived, so its nonce must still be known then.
    expect(await tracker.check(envelope, t0 + 5 * 60_000 + 1_000)).toBe(false);
    expect(await tracker.check(envelope, t0 + 5 * 60_000 + 29_000)).toBe(false);
  });

  it("a request that fails the signature check does not use up the nonce", async () => {
    const rig = await makeTwoAgentRig();
    const real = await request(rig, ping);
    const forged = structuredClone(real);
    forged.aap.signature.value = real.aap.signature.value.replace(/^./, (c) =>
      c === "A" ? "B" : "A",
    );
    expect(errorOf(await rig.bobAgent.handle(forged))?.message).toMatch(/signature/);
    // The sender's own request, same nonce, is still accepted afterwards.
    expect(errorOf(await rig.bobAgent.handle(real))).toBeUndefined();
    // And a replay of it is refused.
    expect(errorOf(await rig.bobAgent.handle(real))?.message).toMatch(/replay/);
  });
});

describe("malformed requests", () => {
  it("answers an unverifiable envelope with a signed error instead of throwing", async () => {
    const rig = await makeTwoAgentRig();
    const envelope = await request(rig, { capability: "ping", input: { message: "hi" } });
    (envelope.params as { input: Record<string, unknown> }).input.extra = 0.5;
    const response = await rig.bobAgent.handle(envelope);
    expect(errorOf(response)?.code).toBe(ErrorCodes.Unauthorized);
    expect(types(rig, envelope.aap.conversation_id)).toEqual([]);
  });

  it("refuses a body that is not an envelope", async () => {
    const rig = await makeTwoAgentRig();
    const notAnEnvelope = { jsonrpc: "2.0", id: "x" } as unknown as RpcRequestEnvelope;
    await expect(rig.bobAgent.handle(notAnEnvelope)).rejects.toThrow(/not an AAP request envelope/);
    const res = await rig.bobAgent.fetchHandler()(
      new Request("http://bob.test", { method: "POST", body: JSON.stringify(notAnEnvelope) }),
    );
    expect(res.status).toBe(400);
  });
});

describe("one record per authenticated request", () => {
  it("two requests racing on one conversation both get a record, and the chain holds", async () => {
    const rig = await makeTwoAgentRig();
    const a = await request(rig, ping, { conversation_id: "conv_shared" });
    const b = await request(rig, ping, { conversation_id: "conv_shared" });
    const [ra, rb] = await Promise.all([rig.bobAgent.handle(a), rig.bobAgent.handle(b)]);
    expect(errorOf(ra)).toBeUndefined();
    expect(errorOf(rb)).toBeUndefined();
    const log = rig.bobAgent.getAuditLog("conv_shared");
    expect(log?.events.length).toBe(4);
    expect(log?.verifyChain()).toBe(true);
    expect((ra as WithReceipt).aap.receipt?.data.request_hash).not.toBe(
      (rb as WithReceipt).aap.receipt?.data.request_hash,
    );
  });

  it("a result that cannot be signed ends in a failure record, not a completed one", async () => {
    const rig = await makeTwoAgentRig({
      extraCapabilities: {
        ratio: {
          input: z.object({}),
          output: z.object({ score: z.number() }),
          price: { model: "free" },
          handler: () => ({ score: 0.5 }),
        },
      },
    });
    const envelope = await request(rig, { capability: "ratio", input: {} });
    const response = (await rig.bobAgent.handle(envelope)) as WithReceipt;
    expect(errorOf(response)?.code).toBe(ErrorCodes.Internal);
    expect(errorOf(response)?.message).toMatch(/cannot be carried in a signed envelope/);
    expect(types(rig, envelope.aap.conversation_id)).toEqual([
      "aap.invocation.started",
      INVOCATION_FAILED,
    ]);
    expect(response.aap.receipt?.type).toBe(INVOCATION_FAILED);
    expect(
      await verifyEnvelope(response, await rig.registry.resolvePublicKey(rig.bobAgent.aid)),
    ).toBe(true);
  });

  it("error detail that cannot be signed is dropped, and the error is still returned", async () => {
    const rig = await makeTwoAgentRig({
      extraCapabilities: {
        bounded: {
          input: z.object({ x: z.number().min(0.5) }),
          output: z.object({}),
          price: { model: "free" },
          handler: () => ({}),
        },
      },
    });
    const envelope = await request(rig, { capability: "bounded", input: { x: 0 } });
    const response = (await rig.bobAgent.handle(envelope)) as WithReceipt;
    expect(errorOf(response)?.code).toBe(ErrorCodes.InputInvalid);
    expect(errorOf(response)?.data).toBeUndefined();
    expect(response.aap.receipt?.data.error_code).toBe(ErrorCodes.InputInvalid);
  });

  it("a handler that returns nothing completes, with the result hashed as null", async () => {
    const rig = await makeTwoAgentRig({
      extraCapabilities: {
        fire: {
          input: z.object({}),
          output: z.void(),
          price: { model: "free" },
          handler: () => undefined,
        },
      },
    });
    const conv = await rig.aliceClient.callRich(rig.bobAgent.aid, "fire", {});
    expect(conv.result).toBeUndefined();
    expect(conv.receipt?.data.result_hash).toBe(hashResult(null));
    expect(hashResult(undefined)).toBe(hashResult(null));
  });

  it.each([["constructor"], ["__proto__"], ["toString"], [["ping"]], [7]])(
    "capability %j is an unknown capability with a failure record",
    async (name) => {
      const rig = await makeTwoAgentRig();
      const envelope = await request(rig, { capability: name, input: { message: "hi" } });
      const response = (await rig.bobAgent.handle(envelope)) as WithReceipt;
      expect(errorOf(response)?.message).toMatch(/unknown capability/);
      expect(types(rig, envelope.aap.conversation_id)).toEqual([INVOCATION_FAILED]);
      expect(response.aap.receipt?.data.capability).toBe(
        typeof name === "string" ? name : undefined,
      );
    },
  );
});

describe("signed bytes and received values", () => {
  // `1e999` parses to Infinity, which JSON.stringify writes as null.
  it("a null replaced by a non-finite number no longer verifies", async () => {
    const rig = await makeTwoAgentRig();
    const pub = await publicKeyFrom(rig.aliceKey);
    const envelope = await request(rig, { capability: "ping", input: { message: null } });
    expect(await verifyEnvelope(envelope, pub)).toBe(true);
    const text = JSON.stringify(envelope).replace('"message":null', '"message":1e999');
    expect(await verifyEnvelope(JSON.parse(text), pub)).toBe(false);

    const { receipt } = await rig.aliceClient.callRich(rig.bobAgent.aid, "ping", { message: "x" });
    const event = { ...receipt, previous_event_hash: receipt.previous_event_hash };
    event.data = { ...event.data, note: null };
    await signAuditEvent(event, { privateKey: rig.aliceKey, keyId: rig.aliceKeyId });
    expect(await verifyAuditEvent(event, pub)).toBe(true);
    const swapped = JSON.parse(JSON.stringify(event).replace('"note":null', '"note":1e999'));
    expect(await verifyAuditEvent(swapped, pub)).toBe(false);
  });
});

describe("handlers that throw odd values", () => {
  it.each([
    ["an error whose message is an object", Object.assign(new Error("a"), { message: { a: 1 } })],
    ["an error without a message", Object.assign(new Error("a"), { message: undefined })],
    ["an object without a prototype", Object.create(null)],
  ])("%s ends in a failure record the caller accepts", async (_label, thrown) => {
    const rig = await makeTwoAgentRig({
      extraCapabilities: {
        odd: {
          input: z.object({}),
          output: z.object({}),
          price: { model: "free" },
          handler: () => {
            throw thrown;
          },
        },
      },
    });
    const conv = await rig.aliceClient.callRich(rig.bobAgent.aid, "odd", {});
    expect(conv.error?.code).toBe(ErrorCodes.Internal);
    expect(conv.receipt.type).toBe(INVOCATION_FAILED);
  });
});

describe("receipt checks", () => {
  function clientWith(
    rig: TwoAgentRig,
    rewrite: (response: WithReceipt) => Promise<void> | void,
    settlement: SettlementChannel[] = [],
  ) {
    const tap: Transport = {
      async send(envelope) {
        const response = structuredClone(await rig.transport.send(envelope)) as WithReceipt;
        await rewrite(response);
        return signEnvelope(response, { privateKey: rig.bobKey, keyId: rig.bobKeyId });
      },
    };
    return new AgentAgoraClient({
      token: "test",
      transport: tap,
      registryResolver: rig.registry,
      fromAid: rig.aliceAid,
      signingKey: rig.aliceKey,
      signingKeyId: rig.aliceKeyId,
      settlement,
    });
  }

  it("rejects a failure receipt that names no error code", async () => {
    const rig = await makeTwoAgentRig();
    const client = clientWith(rig, async (response) => {
      const receipt = response.aap.receipt as AuditEvent;
      receipt.data = { request_hash: receipt.data.request_hash };
      await signAuditEvent(receipt, { privateKey: rig.bobKey, keyId: rig.bobKeyId });
    });
    await expect(client.callRich(rig.bobAgent.aid, "crash", {})).rejects.toThrow(
      /receipt rejected: error_code does not match/,
    );
  });

  it.each([
    ["null", null],
    ["an array", []],
    ["an event with null data", { data: null }],
  ])("rejects a receipt that is %s", async (_label, value) => {
    const rig = await makeTwoAgentRig();
    const client = clientWith(rig, (response) => {
      (response.aap as { receipt: unknown }).receipt = value;
    });
    const call = client.callRich(rig.bobAgent.aid, "ping", { message: "hi" });
    await expect(call).rejects.toThrow(AAPError);
    await expect(call).rejects.toThrow(/receipt rejected/);
  });

  it.each([
    ["an unknown version", { version: "0.3" }, -32009, /unsupported AAP version/],
    ["an empty nonce", { nonce: "" }, -32001, /invalid response envelope aap\.nonce/],
    ["a loose timestamp", { timestamp: "2026-12-21" }, -32001, /envelope aap\.timestamp/],
  ])("rejects a response with %s", async (_label, aap, code, message) => {
    const rig = await makeTwoAgentRig();
    const client = clientWith(rig, (response) => {
      Object.assign(response.aap, aap);
    });
    const call = client.callRich(rig.bobAgent.aid, "ping", { message: "hi" });
    await expect(call).rejects.toMatchObject({ code, message: expect.stringMatching(message) });
  });

  it.each([
    ["both a result and an error", { result: { ok: true } }, /both result and error/],
    ["an error that is null", { error: null }, /invalid response envelope error/],
    ["an error without a code", { error: { message: "x" } }, /envelope error\.code/],
  ])("rejects a response with %s", async (_label, body, message) => {
    const rig = await makeTwoAgentRig();
    const client = clientWith(rig, (response) => {
      Object.assign(response, body);
    });
    const call = client.callRich(rig.bobAgent.aid, "crash", {});
    await expect(call).rejects.toThrow(AAPError);
    await expect(call).rejects.toThrow(message);
  });

  it("closes its own chain and names the conversation when no valid answer came", async () => {
    const rig = await makeTwoAgentRig();
    const client = clientWith(rig, (response) => {
      response.aap.receipt = undefined;
    });
    const error = await client
      .callRich(rig.bobAgent.aid, "ping", { message: "hi" })
      .then(() => undefined)
      .catch((e: AAPError) => e);
    expect(error?.unconfirmed).toBe(true);
    const id = error?.conversationId as string;
    const last = client.getAuditLog(id)?.events.at(-1) as AuditEvent;
    expect(last.type).toBe("aap.conversation.archived");
    const started = rig.bobAgent.getAuditLog(id)?.events[0] as AuditEvent;
    expect(last.data).toEqual({
      status: "cancelled",
      unconfirmed: true,
      request_hash: started.data.request_hash,
      error_code: -32001,
    });
  });

  it("reports a transport failure as unconfirmed without changing the thrown object", async () => {
    const rig = await makeTwoAgentRig();
    const thrown = [new Error("timed out"), Object.freeze(new AAPError(1.5, "odd code"))];
    for (const original of thrown) {
      const client = new AgentAgoraClient({
        token: "test",
        transport: {
          async send() {
            throw original;
          },
        },
        registryResolver: rig.registry,
        fromAid: rig.aliceAid,
        signingKey: rig.aliceKey,
        signingKeyId: rig.aliceKeyId,
      });
      const error = await client
        .call(rig.bobAgent.aid, "ping", { message: "hi" })
        .then(() => undefined)
        .catch((e: AAPError) => e);
      expect(error).toBeInstanceOf(AAPError);
      expect(error).toMatchObject({ code: -32099, message: original.message, unconfirmed: true });
      expect(error?.cause).toBe(original);
      expect("conversationId" in original && original.conversationId).toBeFalsy();
      const events = client.getAuditLog(error?.conversationId as string)?.events ?? [];
      expect(events.map((e) => e.type)).toEqual([
        "aap.conversation.opened",
        "aap.conversation.archived",
      ]);
    }
  });

  it("names the conversation of a confirmed refusal", async () => {
    const rig = await makeTwoAgentRig();
    const error = await rig.aliceClient
      .call(rig.bobAgent.aid, "crash", {})
      .then(() => undefined)
      .catch((e: AAPError) => e);
    expect(error?.unconfirmed).toBeUndefined();
    expect(rig.bobAgent.getAuditLog(error?.conversationId as string)).toBeDefined();
  });

  it("closes the chain when a request cannot be signed", async () => {
    const rig = await makeTwoAgentRig();
    const call = rig.aliceClient.callRich(rig.bobAgent.aid, "ping", { message: 0.5 });
    await expect(call).rejects.toThrow(/float values are not permitted/);
    expect(rig.bobAgent.listConversations()).toEqual([]);
  });

  it("does not let the responder claim that a confirmed refusal is unconfirmed", async () => {
    const rig = await makeTwoAgentRig();
    const client = clientWith(rig, (response) => {
      Object.assign((response as unknown as { error: object }).error, {
        data: { unconfirmed: true },
      });
    });
    await expect(client.call(rig.bobAgent.aid, "crash", {})).rejects.toMatchObject({
      code: -32099,
      unconfirmed: undefined,
    });
  });

  it("does not present its own versions as the responder's", async () => {
    const rig = await makeTwoAgentRig();
    const client = clientWith(rig, (response) => {
      (response.aap as { version: string }).version = "0.3";
    });
    await expect(
      client.callRich(rig.bobAgent.aid, "ping", { message: "hi" }),
    ).rejects.toMatchObject({ data: { response_version: "0.3", accepted: ["0.1", "0.2"] } });
  });

  it.each([
    ["a missing receipt", "ping", { message: "hi" }, -32001],
    ["an unconfirmed refusal", "crash", {}, -32099],
  ])("refunds a paid call once after %s", async (_label, capability, input, code) => {
    const rig = await makeTwoAgentRig();
    const seen: string[] = [];
    const channel: SettlementChannel = {
      id: "test",
      escrow: async (args: object) => {
        seen.push("escrow");
        return { escrowId: "esc_1", channelId: "test", ...args } as never;
      },
      capture: async () => {
        seen.push("capture");
        return "cap_1";
      },
      refund: async () => {
        seen.push("refund");
        return "ref_1";
      },
    } as never;
    const client = clientWith(
      rig,
      (response) => {
        response.aap.receipt = undefined;
      },
      [channel],
    );
    const error = await client
      .callRich(rig.bobAgent.aid, capability, input, { pay: { amount: "1.00", currency: "USD" } })
      .then(() => undefined)
      .catch((e: CallRefundedError) => e);
    expect(error).toBeInstanceOf(CallRefundedError);
    expect(error).toMatchObject({ code, refundTxId: "ref_1", unconfirmed: true });
    expect(seen).toEqual(["escrow", "refund"]);
    const log = client.getAuditLog(error?.conversationId as string);
    expect(log?.events.map((e) => e.type).slice(-2)).toEqual([
      "aap.escrow.refunded",
      "aap.conversation.archived",
    ]);
  });

  it("does not take a provoked refusal for the outcome of a call that ran", async () => {
    // Someone on the path delivers the real request, then a damaged copy, and
    // hands back the signed refusal of the copy.
    const rig = await makeTwoAgentRig();
    const onPath: Transport = {
      async send(envelope) {
        await rig.transport.send(envelope);
        const copy = structuredClone(envelope);
        copy.aap.signature.value = "A".repeat(86);
        return rig.transport.send(copy);
      },
    };
    const client = new AgentAgoraClient({
      token: "test",
      transport: onPath,
      registryResolver: rig.registry,
      fromAid: rig.aliceAid,
      signingKey: rig.aliceKey,
      signingKeyId: rig.aliceKeyId,
    });
    await expect(
      client.callRich(rig.bobAgent.aid, "ping", { message: "hi" }),
    ).rejects.toMatchObject({ code: -32001, unconfirmed: true });
    const [id] = rig.bobAgent.listConversations();
    expect(types(rig, id as string)).toContain("aap.invocation.completed");
  });

  it("an extra member in a signed event's signature does not change its hash", async () => {
    const rig = await makeTwoAgentRig();
    const conv = await rig.aliceClient.callRich(rig.bobAgent.aid, "ping", { message: "hi" });
    const receipt = conv.receipt as AuditEvent;
    const padded = structuredClone(receipt) as AuditEvent & { signature: { note?: string } };
    padded.signature.note = "added after signing";
    expect(hashEvent(padded)).toBe(hashEvent(receipt));
  });
});
