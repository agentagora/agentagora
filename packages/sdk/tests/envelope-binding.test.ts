/**
 * Envelope binding.
 *
 * A valid signature is not enough on its own: the responder must check
 * that a request is addressed to it, and the initiator must check that a
 * response belongs to the request it just sent.
 */

import type { RpcRequestEnvelope, RpcResponseEnvelope } from "@agentagora/protocol";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AAPError,
  AgentAgoraClient,
  type Transport,
  capability,
  createAgent,
  generatePrivateKey,
  publicKeyFrom,
} from "../src/index.js";
import { makeTwoAgentRig } from "./_fixtures.js";

describe("responder: addressee check", () => {
  it("refuses a validly signed request addressed to another agent", async () => {
    const rig = await makeTwoAgentRig();

    // Carol exposes the same capability name as Bob.
    let carolRan = false;
    const carolKey = generatePrivateKey();
    const carol = createAgent({
      name: "echo",
      namespace: "carol",
      accepts: [],
      capabilities: {
        ping: capability({
          input: z.object({ message: z.string() }),
          output: z.object({ reply: z.string(), echoedMessage: z.string() }),
          price: { model: "free" },
          handler: ({ message }) => {
            carolRan = true;
            return { reply: message, echoedMessage: message };
          },
        }),
      },
    });
    rig.registry.register(carol.aid, await publicKeyFrom(carolKey));
    await carol.serve({
      registry: rig.registry,
      signingKey: carolKey,
      signingKeyId: `${carol.aid}#k1`,
    });

    // Capture Alice's signed request to Bob and re-deliver it to Carol.
    let redelivered: RpcResponseEnvelope | undefined;
    const tap: Transport = {
      async send(envelope: RpcRequestEnvelope) {
        redelivered = await carol.handle(structuredClone(envelope));
        return rig.bobAgent.handle(envelope);
      },
    };
    const alice = new AgentAgoraClient({
      token: "test",
      transport: tap,
      registryResolver: rig.registry,
      fromAid: rig.aliceAid,
      signingKey: rig.aliceKey,
      signingKeyId: rig.aliceKeyId,
    });

    await alice.call(rig.bobAgent.aid, "ping", { message: "hi" });

    expect(carolRan).toBe(false);
    expect(redelivered).toMatchObject({ error: { code: -32001 } });
    expect(carol.getAuditLog((redelivered as RpcResponseEnvelope).aap.conversation_id)).toBe(
      undefined,
    );
  });
});

describe("initiator: response binding", () => {
  it("rejects a validly signed response that belongs to an earlier call", async () => {
    const rig = await makeTwoAgentRig();

    let first: RpcResponseEnvelope | undefined;
    const stale: Transport = {
      async send(envelope: RpcRequestEnvelope) {
        if (!first) {
          first = await rig.bobAgent.handle(envelope);
          return first;
        }
        return first; // answer every later call with the first response
      },
    };
    const alice = new AgentAgoraClient({
      token: "test",
      transport: stale,
      registryResolver: rig.registry,
      fromAid: rig.aliceAid,
      signingKey: rig.aliceKey,
      signingKeyId: rig.aliceKeyId,
    });

    await alice.call(rig.bobAgent.aid, "ping", { message: "one" });
    const second = alice.call(rig.bobAgent.aid, "ping", { message: "two" });
    await expect(second).rejects.toBeInstanceOf(AAPError);
    await expect(second).rejects.toMatchObject({
      message: expect.stringMatching(/does not match the request/),
    });
  });
});

describe("unimplemented options", () => {
  it("refuses a spendCap instead of silently ignoring it", () => {
    expect(() => new AgentAgoraClient({ token: "t", spendCap: { dailyUsd: "10" } })).toThrow(
      /spendCap/,
    );
  });
});
