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
  ErrorCodes,
  INVOCATION_FAILED,
  InMemoryNonceTracker,
  type Transport,
  hashEvent,
  hashResult,
  signAuditEvent,
  signEnvelope,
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

describe("receipt checks", () => {
  function clientWith(rig: TwoAgentRig, rewrite: (response: WithReceipt) => Promise<void> | void) {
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
    });
  }

  it("rejects a failure receipt that names no error code, even when the error has none", async () => {
    const rig = await makeTwoAgentRig();
    const client = clientWith(rig, async (response) => {
      const error = (response as unknown as { error: Record<string, unknown> }).error;
      error.code = undefined;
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

  it("accepts a success response that has neither a result nor a receipt", async () => {
    const rig = await makeTwoAgentRig();
    const client = clientWith(rig, (response) => {
      (response as { result?: unknown }).result = undefined;
      response.aap.receipt = undefined;
    });
    const conv = await client.callRich(rig.bobAgent.aid, "ping", { message: "hi" });
    expect(conv.result).toBeUndefined();
    expect(conv.receipt).toBeUndefined();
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
