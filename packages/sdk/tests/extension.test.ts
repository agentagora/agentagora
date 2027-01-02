/**
 * Extension hooks: what a CallExtension and an InvokeExtension can add to a
 * call, and what they cannot change.
 */

import type { AuditEvent, RpcRequestEnvelope, RpcResponseEnvelope } from "@agentagora/protocol";
import { describe, expect, it } from "vitest";
import {
  AAPError,
  AgentAgoraClient,
  AuditEventTypes,
  type CallContext,
  type CallExtension,
  ConversationStatuses,
  ErrorCodes,
  INVOCATION_FAILED,
  type InvokeExtension,
  type Transport,
  signEnvelope,
} from "../src/index.js";
import { type TwoAgentRig, makeTwoAgentRig } from "./_fixtures.js";

/** Records every request sent and passes it on, or answers with `rewrite`. */
function tap(rig: TwoAgentRig, rewrite?: (response: RpcResponseEnvelope) => void) {
  const sent: RpcRequestEnvelope[] = [];
  const transport: Transport = {
    async send(envelope) {
      sent.push(structuredClone(envelope));
      const response = structuredClone(await rig.transport.send(envelope));
      if (!rewrite) return response;
      rewrite(response);
      return signEnvelope(response, { privateKey: rig.bobKey, keyId: rig.bobKeyId });
    },
  };
  const client = new AgentAgoraClient({
    token: "test",
    transport,
    registryResolver: rig.registry,
    fromAid: rig.aliceAid,
    signingKey: rig.aliceKey,
    signingKeyId: rig.aliceKeyId,
  });
  return { client, sent };
}

const types = (events: readonly AuditEvent[]) => events.map((e) => e.type);

describe("CallExtension", () => {
  it("adds params and opening data, and stamps the current version", async () => {
    const rig = await makeTwoAgentRig();
    const { client, sent } = tap(rig);
    const extension: CallExtension = {
      prepare: (call) => {
        expect(call).toMatchObject({ initiator: rig.aliceAid, capability: "ping" });
        return { params: { ext: { a: 1 } }, opened: { ext_hash: "h", capability: "spoofed" } };
      },
    };
    const conv = await client.callRich(
      rig.bobAgent.aid,
      "ping",
      { message: "hi" },
      { extensions: [extension] },
    );
    expect(sent[0]?.params).toMatchObject({ ext: { a: 1 }, capability: "ping" });
    expect(sent[0]?.aap.version).toBe("0.3");
    const opened = conv.audit.events[0];
    // The core member wins over the extension's.
    expect(opened?.data).toMatchObject({ ext_hash: "h", capability: "ping" });
  });

  it("stamps version 0.3 when no extension adds params", async () => {
    const rig = await makeTwoAgentRig();
    const { client, sent } = tap(rig);
    await client.callRich(
      rig.bobAgent.aid,
      "ping",
      { message: "hi" },
      { extensions: [{ prepare: () => ({ opened: { x: 1 } }) }] },
    );
    expect(sent[0]?.aap.version).toBe("0.3");
  });

  it.each([["capability"], ["input"]])(
    "refuses an extension that sets params.%s, before writing anything",
    async (key) => {
      const rig = await makeTwoAgentRig();
      const { client, sent } = tap(rig);
      await expect(
        client.callRich(
          rig.bobAgent.aid,
          "ping",
          { message: "hi" },
          { extensions: [{ prepare: () => ({ params: { [key]: "x" } }) }] },
        ),
      ).rejects.toThrow(/already set/);
      expect(sent).toHaveLength(0);
    },
  );

  it("refuses two extensions that set the same params member", async () => {
    const rig = await makeTwoAgentRig();
    const { client } = tap(rig);
    const twice: CallExtension = { prepare: () => ({ params: { same: 1 } }) };
    await expect(
      client.callRich(rig.bobAgent.aid, "ping", { message: "hi" }, { extensions: [twice, twice] }),
    ).rejects.toThrow(/already set/);
  });

  it("records events between opened and archived, and can set the status", async () => {
    const rig = await makeTwoAgentRig();
    const { client } = tap(rig);
    const extension: CallExtension = {
      beforeSend: async (ctx) => {
        await ctx.record("x.before", { n: 1 });
      },
      afterOutcome: async (ctx, outcome) => {
        expect(outcome.ok).toBe(true);
        await ctx.record("x.after", {});
        return { status: ConversationStatuses.Settled };
      },
    };
    const conv = await client.callRich(
      rig.bobAgent.aid,
      "ping",
      { message: "hi" },
      { extensions: [extension] },
    );
    expect(types(conv.audit.events)).toEqual([
      AuditEventTypes.ConversationOpened,
      "x.before",
      AuditEventTypes.Acknowledged,
      "x.after",
      AuditEventTypes.ConversationArchived,
    ]);
    expect(conv.status).toBe(ConversationStatuses.Settled);
    expect(conv.audit.events.at(-1)?.data.status).toBe("settled");
    expect(conv.audit.verifyChain()).toBe(true);
  });

  it("passes a verified refusal to afterOutcome", async () => {
    const rig = await makeTwoAgentRig();
    const { client } = tap(rig);
    let seen: unknown;
    const conv = await client.callRich(
      rig.bobAgent.aid,
      "crash",
      {},
      {
        extensions: [
          {
            afterOutcome: async (_ctx, outcome) => {
              seen = outcome;
              return undefined;
            },
          },
        ],
      },
    );
    expect(seen).toMatchObject({ ok: false, error: { code: ErrorCodes.Internal } });
    expect(conv.status).toBe(ConversationStatuses.Cancelled);
  });

  it("aborts without sending when beforeSend throws, and closes the chain", async () => {
    const rig = await makeTwoAgentRig();
    const { client, sent } = tap(rig);
    const aborted: unknown[] = [];
    let conversationId = "";
    const error = await client
      .callRich(
        rig.bobAgent.aid,
        "ping",
        { message: "hi" },
        {
          extensions: [
            {
              beforeSend: async (ctx) => {
                conversationId = ctx.conversationId;
                throw new Error("no funds");
              },
              onAbort: async (_ctx, e) => {
                aborted.push(e);
                return undefined;
              },
            },
          ],
        },
      )
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("no funds");
    expect(aborted).toEqual([error]);
    expect(sent).toHaveLength(0);
    const log = client.getAuditLog(conversationId);
    expect(log?.events.at(-1)).toMatchObject({
      type: AuditEventTypes.ConversationArchived,
      data: { status: "cancelled" },
    });
    expect(log?.events.at(-1)?.data.unconfirmed).toBeUndefined();
  });

  it("lets onAbort replace the error, and marks it unconfirmed after a missing receipt", async () => {
    const rig = await makeTwoAgentRig();
    const { client } = tap(rig, (response) => {
      (response.aap as { receipt?: unknown }).receipt = undefined;
    });
    const replacement = new AAPError(-32099, "replaced");
    const error = await client
      .callRich(
        rig.bobAgent.aid,
        "ping",
        { message: "hi" },
        {
          extensions: [{ onAbort: async () => replacement }],
        },
      )
      .catch((e: unknown) => e);
    expect(error).toBe(replacement);
    expect(replacement.unconfirmed).toBe(true);
    expect(replacement.conversationId).toMatch(/^conv_/);
  });

  it("keeps the call's error when onAbort throws", async () => {
    const rig = await makeTwoAgentRig();
    const { client } = tap(rig);
    const error = await client
      .callRich(
        rig.bobAgent.aid,
        "ping",
        { message: "hi" },
        {
          extensions: [
            {
              afterOutcome: async () => {
                throw new Error("capture failed");
              },
              onAbort: async () => {
                throw new Error("cleanup failed");
              },
            },
          ],
        },
      )
      .catch((e: unknown) => e);
    expect((error as Error).message).toBe("capture failed");
  });

  it("refuses two extensions that set the same opened member", async () => {
    const rig = await makeTwoAgentRig();
    const { client, sent } = tap(rig);
    const twice: CallExtension = { prepare: () => ({ opened: { digest: "a" } }) };
    await expect(
      client.callRich(rig.bobAgent.aid, "ping", { message: "hi" }, { extensions: [twice, twice] }),
    ).rejects.toThrow(/opened member "digest" is already set/);
    expect(sent).toHaveLength(0);
  });

  it.each([
    [AuditEventTypes.ConversationArchived],
    [AuditEventTypes.Acknowledged],
    [INVOCATION_FAILED],
  ])("does not let an extension write %s", async (type) => {
    const rig = await makeTwoAgentRig();
    const { client, sent } = tap(rig);
    let conversationId = "";
    const error = await client
      .callRich(
        rig.bobAgent.aid,
        "ping",
        { message: "hi" },
        {
          extensions: [
            {
              beforeSend: async (ctx) => {
                conversationId = ctx.conversationId;
                await ctx.record(type, {});
              },
            },
          ],
        },
      )
      .catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/may not write/);
    expect(sent).toHaveLength(0);
    const events = client.getAuditLog(conversationId)?.events ?? [];
    expect(
      events.filter((e) => e.type === type && e.type !== AuditEventTypes.ConversationArchived),
    ).toEqual([]);
  });

  it("refuses an extension's write after the chain is archived", async () => {
    const rig = await makeTwoAgentRig();
    const { client } = tap(rig);
    let kept: CallContext | undefined;
    const conv = await client.callRich(
      rig.bobAgent.aid,
      "ping",
      { message: "hi" },
      {
        extensions: [
          {
            beforeSend: async (ctx) => {
              kept = ctx;
            },
          },
        ],
      },
    );
    await expect(kept?.record("x.late", {})).rejects.toThrow(/closed/);
    expect(conv.audit.events.at(-1)?.type).toBe(AuditEventTypes.ConversationArchived);
  });
});

describe("InvokeExtension", () => {
  const rigWith = (extension: InvokeExtension) => makeTwoAgentRig({ bobExtensions: [extension] });

  it("sees params as received and adds data to the started event", async () => {
    let seenParams: unknown;
    let seenInfo: unknown;
    const rig = await rigWith({
      inspect: (params, request) => {
        seenParams = params;
        seenInfo = request;
        return { started: { ext_hash: "h", request_hash: "spoofed" } };
      },
    });
    const conv = await rig.aliceClient.callRich(rig.bobAgent.aid, "ping", { message: "hi" });
    expect(seenParams).toEqual({ capability: "ping", input: { message: "hi" } });
    expect(seenInfo).toMatchObject({ from: rig.aliceAid, capability: "ping" });
    const started = rig.bobAgent
      .getAuditLog(conv.id)
      ?.events.find((e) => e.type === AuditEventTypes.InvocationStarted);
    expect(started?.data.ext_hash).toBe("h");
    // The core member wins over the extension's.
    expect(started?.data.request_hash).toBe(conv.receipt.data.request_hash);
  });

  it("records a refusal as a failure, without running the handler", async () => {
    const rig = await rigWith({
      inspect: () => ({ refuse: { code: -32005, message: "pay first", data: { a: 1 } } }),
    });
    const conv = await rig.aliceClient.callRich(rig.bobAgent.aid, "ping", { message: "hi" });
    expect(conv.error).toEqual({ code: -32005, message: "pay first", data: { a: 1 } });
    expect(conv.receipt.type).toBe(INVOCATION_FAILED);
    expect(conv.receipt.data.error_code).toBe(-32005);
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error("boom");
      },
      "boom",
    ],
    ["returns a malformed refusal", () => ({ refuse: { code: 1.5, message: "x" } }), "malformed"],
  ])("answers -32099 when an extension %s", async (_label, inspect, message) => {
    const rig = await rigWith({ inspect } as InvokeExtension);
    const conv = await rig.aliceClient.callRich(rig.bobAgent.aid, "ping", { message: "hi" });
    expect(conv.error?.code).toBe(ErrorCodes.Internal);
    expect(conv.error?.message).toMatch(message);
  });

  it.each([
    ["a null refusal", { refuse: null }],
    ["a verdict that is not an object", "yes"],
    ["started data that is not an object", { started: ["a"] }],
    ["started data that cannot be signed", { started: { amount: 0.5 } }],
  ])("ends in a signed -32099 failure for %s", async (_label, verdict) => {
    const rig = await rigWith({ inspect: () => verdict } as unknown as InvokeExtension);
    const conv = await rig.aliceClient.callRich(rig.bobAgent.aid, "ping", { message: "hi" });
    expect(conv.error?.code).toBe(ErrorCodes.Internal);
    expect(conv.receipt.type).toBe(INVOCATION_FAILED);
  });

  it("refuses two extensions that set the same started member", async () => {
    const twice: InvokeExtension = { inspect: () => ({ started: { digest: "a" } }) };
    const rig = await makeTwoAgentRig({ bobExtensions: [twice, twice] });
    const conv = await rig.aliceClient.callRich(rig.bobAgent.aid, "ping", { message: "hi" });
    expect(conv.error?.code).toBe(ErrorCodes.Internal);
    expect(conv.error?.message).toMatch(/digest is already set/);
  });
});
