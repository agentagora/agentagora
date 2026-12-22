/**
 * A paid call whose response cannot be trusted is refunded once, and the
 * refund wraps the core's unconfirmed error.
 */

import {
  AgentAgoraClient,
  type AuditEvent,
  type RpcResponseEnvelope,
  type Transport,
  signEnvelope,
} from "@agentagora/sdk";
import { describe, expect, it } from "vitest";
import {
  CallRefundedError,
  type SettlementChannel,
  SettlementClient,
  escrow,
} from "../src/index.js";
import { type TwoAgentRig, makeTwoAgentRig } from "./_fixtures.js";

type WithReceipt = RpcResponseEnvelope & { aap: { receipt?: AuditEvent } };

function clientWith(
  rig: TwoAgentRig,
  rewrite: (response: WithReceipt) => void,
  channels: SettlementChannel[],
) {
  const tap: Transport = {
    async send(envelope) {
      const response = structuredClone(await rig.transport.send(envelope)) as WithReceipt;
      rewrite(response);
      return signEnvelope(response, { privateKey: rig.bobKey, keyId: rig.bobKeyId });
    },
  };
  const core = new AgentAgoraClient({
    token: "test",
    transport: tap,
    registryResolver: rig.registry,
    fromAid: rig.aliceAid,
    signingKey: rig.aliceKey,
    signingKeyId: rig.aliceKeyId,
  });
  return new SettlementClient(core, { channels });
}

describe("receipt checks on a paid call", () => {
  it.each([
    ["a missing receipt", "ping", { message: "hi" }, -32001],
    ["an unconfirmed refusal", "crash", {}, -32099],
  ])("refunds a paid call once after %s", async (_label, capability, input, code) => {
    const rig = await makeTwoAgentRig();
    const seen: string[] = [];
    const channel = {
      id: "test",
      escrow: async (args: object) => {
        seen.push("escrow");
        return { escrowId: "esc_1", channelId: "test", ...args };
      },
      capture: async () => {
        seen.push("capture");
        return "cap_1";
      },
      refund: async () => {
        seen.push("refund");
        return "ref_1";
      },
    } as unknown as SettlementChannel;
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
    const log = client.client.getAuditLog(error?.conversationId as string);
    expect(log?.events.map((e) => e.type).slice(-2)).toEqual([
      "aap.escrow.refunded",
      "aap.conversation.archived",
    ]);
  });

  it("refunds when the capture fails, and does not capture twice", async () => {
    const rig = await makeTwoAgentRig();
    const seen: string[] = [];
    const channel = {
      id: "test",
      escrow: async (args: object) => {
        seen.push("escrow");
        return { escrowId: "esc_1", channelId: "test", ...args };
      },
      capture: async () => {
        seen.push("capture");
        throw new Error("capture declined");
      },
      refund: async () => {
        seen.push("refund");
        return "ref_1";
      },
    } as unknown as SettlementChannel;
    const client = clientWith(rig, () => {}, [channel]);
    const error = await client
      .call(
        rig.bobAgent.aid,
        "ping",
        { message: "hi" },
        { pay: { amount: "1.00", currency: "USD" } },
      )
      .catch((e: CallRefundedError) => e);
    expect(error).toBeInstanceOf(CallRefundedError);
    expect((error as CallRefundedError).cause.message).toBe("capture declined");
    expect(seen).toEqual(["escrow", "capture", "refund"]);
  });

  it("refuses to reuse one escrow() extension for a second call", async () => {
    const rig = await makeTwoAgentRig();
    const channel = {
      id: "test",
      escrow: async (args: object) => ({ escrowId: "esc_1", channelId: "test", ...args }),
      capture: async () => "cap_1",
      refund: async () => "ref_1",
    } as unknown as SettlementChannel;
    const held = escrow(channel, { amount: "1.00", currency: "USD" });
    await rig.core.callRich(rig.bobAgent.aid, "ping", { message: "hi" }, { extensions: [held] });
    await expect(
      rig.core.callRich(rig.bobAgent.aid, "ping", { message: "hi" }, { extensions: [held] }),
    ).rejects.toThrow(/already used/);
    expect(held.payment.captureTxId).toBe("cap_1");
  });

  it("captures only after the caller's own extensions accepted the outcome", async () => {
    const rig = await makeTwoAgentRig();
    const seen: string[] = [];
    const channel = {
      id: "test",
      escrow: async (args: object) => ({ escrowId: "esc_1", channelId: "test", ...args }),
      capture: async () => {
        seen.push("capture");
        return "cap_1";
      },
      refund: async () => {
        seen.push("refund");
        return "ref_1";
      },
    } as unknown as SettlementChannel;
    const paying = new SettlementClient(rig.core, { channels: [channel] });
    const error = await paying
      .call(
        rig.bobAgent.aid,
        "ping",
        { message: "hi" },
        {
          pay: { amount: "1.00", currency: "USD" },
          extensions: [
            {
              afterOutcome: async () => {
                throw new Error("result rejected");
              },
            },
          ],
        },
      )
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CallRefundedError);
    expect(seen).toEqual(["refund"]);
  });

  it("does not touch the first call's escrow when reused while that call is in flight", async () => {
    const rig = await makeTwoAgentRig();
    const seen: string[] = [];
    const channel = {
      id: "test",
      escrow: async (args: object) => {
        seen.push("escrow");
        return { escrowId: `esc_${seen.length}`, channelId: "test", ...args };
      },
      capture: async (h: { escrowId: string }) => {
        seen.push(`capture ${h.escrowId}`);
        return "cap_1";
      },
      refund: async (h: { escrowId: string }) => {
        seen.push(`refund ${h.escrowId}`);
        return "ref_1";
      },
    } as unknown as SettlementChannel;
    const held = escrow(channel, { amount: "1.00", currency: "USD" });
    const first = rig.core.callRich(
      rig.bobAgent.aid,
      "ping",
      { message: "a" },
      { extensions: [held] },
    );
    const second = rig.core.callRich(
      rig.bobAgent.aid,
      "ping",
      { message: "b" },
      { extensions: [held] },
    );
    await expect(second).rejects.toThrow(/already used/);
    const conv = await first;
    expect(conv.status).toBe("settled");
    expect(seen).toEqual(["escrow", "capture esc_1"]);
  });
});
