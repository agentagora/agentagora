/**
 * Single-party records (v0.3 draft §7.9): outbound HTTP calls and MCP tool
 * calls recorded by one party alone, with salts drawn by that party.
 *
 * In "salts and digests", expected digests are computed with node:crypto
 * over hand-written RFC 8785 text, independently of the SDK's
 * canonicalizer. The record tests below build on those helpers and check
 * what goes into each record.
 */

import { createHash } from "node:crypto";
import { AuditEventTypes } from "@agentagora/protocol";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  type InvocationContext,
  SinglePartyRecorder,
  type ToolCallRequest,
  type ToolCallResult,
  capability,
  checkToolServedRecord,
  generatePrivateKey,
  hashOutboundRequest,
  hashOutboundResponse,
  hashToolRequest,
  hashToolResult,
  outboundTarget,
  publicKeyFrom,
  recordSalts,
  requestedUrl,
  toolServerFromUrl,
  verifyAuditEvent,
} from "../src/index.js";
import { makeTwoAgentRig } from "./_fixtures.js";

const sha = (text: string) => `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;

const SECRET = new Uint8Array(16).map((_, i) => i); // 00 01 ... 0f
const SECRET_B64U = "AAECAwQFBgcICQoLDA0ODw";
const SALT = `sha256:${"ab".repeat(32)}`;

const SERVER_AID = "aid:agentagora:acme/tools";
const CALLER = { scheme: "oauth2", subject: "user-1234" };
const REQUEST: ToolCallRequest = { name: "move_arm", arguments: { joint: 2, angle: 0.5 } };
const RESULT: ToolCallResult = {
  content: [{ type: "text", text: "ok" }],
  structuredContent: { reached: true },
  _meta: { progressToken: "p1" },
};

async function serverRecorder() {
  const privateKey = generatePrivateKey();
  const recorder = new SinglePartyRecorder({
    aid: SERVER_AID,
    privateKey,
    keyId: `${SERVER_AID}#k1`,
  });
  return { recorder, publicKey: await publicKeyFrom(privateKey) };
}

describe("salts and digests", () => {
  it("derives both salts from the secret in base64url", () => {
    const salts = recordSalts(SECRET);
    expect(salts.request_salt).toBe(sha(`aap.request:${SECRET_B64U}`));
    expect(salts.result_salt).toBe(sha(`aap.result:${SECRET_B64U}`));
    expect(salts.request_salt).not.toBe(salts.result_salt);
  });

  it("refuses a secret shorter than 16 bytes", () => {
    expect(() => recordSalts(new Uint8Array(15))).toThrow(/16 bytes/);
  });

  it("hashes a tool request over salt, name and arguments", () => {
    expect(hashToolRequest(SALT, REQUEST)).toBe(
      sha(`{"arguments":{"angle":0.5,"joint":2},"name":"move_arm","salt":"${SALT}"}`),
    );
    expect(hashToolRequest(SALT, { name: "ping" })).toBe(
      sha(`{"arguments":{},"name":"ping","salt":"${SALT}"}`),
    );
  });

  it("hashes only the result members carried, and never _meta", () => {
    expect(hashToolResult(SALT, RESULT)).toBe(
      sha(
        `{"result":{"content":[{"text":"ok","type":"text"}],"structuredContent":{"reached":true}},"salt":"${SALT}"}`,
      ),
    );
    const withoutMeta = { content: RESULT.content, structuredContent: RESULT.structuredContent };
    expect(hashToolResult(SALT, withoutMeta)).toBe(hashToolResult(SALT, RESULT));
    // isError: false is carried, so it is digested: not the same as absent.
    expect(hashToolResult(SALT, { ...withoutMeta, isError: false })).not.toBe(
      hashToolResult(SALT, withoutMeta),
    );
  });

  it("hashes an outbound request over the full URL and the body bytes", () => {
    expect(hashOutboundRequest(SALT, "https://api.example/v1/x?q=1", "hi")).toBe(
      sha(`{"bytes":"aGk","salt":"${SALT}","url":"https://api.example/v1/x?q=1"}`),
    );
    expect(hashOutboundResponse(SALT)).toBe(sha(`{"bytes":"","salt":"${SALT}"}`));
  });

  it("hashes the URL requested, without user information and fragment", () => {
    expect(requestedUrl("https://u:p@api.example/v1/x?q=1#frag")).toBe(
      "https://api.example/v1/x?q=1",
    );
    expect(hashOutboundRequest(SALT, "https://u:p@api.example/v1/x?q=1#frag")).toBe(
      hashOutboundRequest(SALT, "https://api.example/v1/x?q=1"),
    );
  });

  it("takes http and https URLs only", () => {
    expect(() => outboundTarget("data:text/plain,sk-secret")).toThrow(/http or https/);
    expect(() => toolServerFromUrl("unix:/var/run/mcp.sock")).toThrow(/http or https/);
    expect(() => hashOutboundRequest(SALT, "mailto:a@example.com")).toThrow(/http or https/);
  });

  it("refuses a malformed salt", () => {
    expect(() => hashToolRequest("sha256:AB", REQUEST)).toThrow(/salt/);
    expect(() => hashOutboundResponse("nope")).toThrow(/salt/);
  });

  it("keeps credentials out of targets and server names", () => {
    expect(outboundTarget("https://user:pw@api.example:443/v1/x?key=s#f")).toBe(
      "https://api.example/v1/x",
    );
    expect(outboundTarget("http://api.example:8080/p")).toBe("http://api.example:8080/p");
    expect(toolServerFromUrl("https://mcp.example/sk-secret/mcp")).toBe("https://mcp.example");
    expect(toolServerFromUrl("https://mcp.example:8443/mcp", { includePath: true })).toBe(
      "https://mcp.example:8443/mcp",
    );
  });
});

describe("aap.tool.served", () => {
  it("records a served call in a fresh conversation and returns its salts", async () => {
    const { recorder, publicKey } = await serverRecorder();
    const a = await recorder.toolServed({ caller: CALLER, request: REQUEST, result: RESULT });
    const b = await recorder.toolServed({ caller: CALLER, request: REQUEST, result: RESULT });

    expect(a.record.type).toBe(AuditEventTypes.ToolServed);
    expect(a.record.actor_aid).toBe(SERVER_AID);
    expect(a.record.previous_event_hash).toBeNull();
    expect(a.record.data).toEqual({
      caller: CALLER,
      tool: "move_arm",
      request_hash: hashToolRequest(a.request_salt, REQUEST),
      result_hash: hashToolResult(a.result_salt, RESULT),
    });
    expect(await verifyAuditEvent(a.record, publicKey)).toBe(true);
    expect(b.record.conversation_id).not.toBe(a.record.conversation_id);
    // Fresh salts per call: equal calls do not have equal digests.
    expect(b.record.data.request_hash).not.toBe(a.record.data.request_hash);
    expect(recorder.getAuditLog(a.record.conversation_id)?.events).toEqual([a.record]);
  });

  it("writes no is_error for isError: false", async () => {
    const { recorder } = await serverRecorder();
    const ok = await recorder.toolServed({
      caller: CALLER,
      request: REQUEST,
      result: { content: [], isError: false },
    });
    expect(ok.record.data.is_error).toBeUndefined();
  });

  it("marks an isError result and refuses a caller without a subject", async () => {
    const { recorder } = await serverRecorder();
    const failed = await recorder.toolServed({
      caller: CALLER,
      request: REQUEST,
      result: { content: [], isError: true },
    });
    expect(failed.record.data.is_error).toBe(true);
    await expect(
      recorder.toolServed({
        caller: { scheme: "oauth2", subject: "" },
        request: REQUEST,
        result: RESULT,
      }),
    ).rejects.toThrow(/subject/);
  });
});

describe("checkToolServedRecord", () => {
  async function served(result: ToolCallResult = RESULT) {
    const { recorder, publicKey } = await serverRecorder();
    const returned = await recorder.toolServed({ caller: CALLER, request: REQUEST, result });
    const expected = {
      serverAid: SERVER_AID,
      serverKey: publicKey,
      caller: CALLER,
      request: REQUEST,
      result,
      receivedAtMs: Date.now(),
    };
    return { returned, expected, recorder };
  }

  it("accepts the record as returned, after a JSON round trip", async () => {
    const { returned, expected } = await served();
    expect(
      await checkToolServedRecord(JSON.parse(JSON.stringify(returned)), expected),
    ).toBeUndefined();
  });

  it("refuses a record from another agent", async () => {
    const { returned, expected } = await served();
    expect(
      await checkToolServedRecord(returned, { ...expected, serverAid: "aid:agentagora:x/y" }),
    ).toMatch(/expected server/);
  });

  it("refuses a record that names another caller", async () => {
    const { returned, expected } = await served();
    expect(
      await checkToolServedRecord(returned, {
        ...expected,
        caller: { ...CALLER, subject: "other" },
      }),
    ).toMatch(/caller/);
  });

  it("refuses a record whose digests do not match what was sent and received", async () => {
    const { returned, expected } = await served();
    expect(
      await checkToolServedRecord(returned, {
        ...expected,
        request: { name: "move_arm", arguments: { joint: 3, angle: 0.5 } },
      }),
    ).toMatch(/request_hash/);
    expect(await checkToolServedRecord(returned, { ...expected, result: { content: [] } })).toMatch(
      /result_hash/,
    );
    expect(
      await checkToolServedRecord(
        { ...returned, result_salt: recordSalts(SECRET).result_salt },
        expected,
      ),
    ).toMatch(/result_hash/);
  });

  it("refuses a record for another tool", async () => {
    const { returned, expected } = await served();
    expect(
      await checkToolServedRecord(returned, {
        ...expected,
        request: { ...REQUEST, name: "other_tool" },
      }),
    ).toMatch(/tool does not match/);
  });

  it("refuses a record that states is_error for a result without it", async () => {
    const { returned, expected } = await served();
    const record = { ...returned.record, data: { ...returned.record.data, is_error: true } };
    expect(await checkToolServedRecord({ ...returned, record }, expected)).toMatch(/is_error/);
  });

  it("returns a reason, not a throw, for malformed expected values", async () => {
    const { returned, expected } = await served();
    const broken = { ...expected, caller: undefined } as unknown as typeof expected;
    expect(await checkToolServedRecord(returned, broken)).toMatch(/malformed/);
  });

  it("refuses a record whose is_error does not match the result", async () => {
    const result = { content: [], isError: true };
    const { returned, expected } = await served(result);
    const { is_error: _, ...rest } = returned.record.data;
    const record = { ...returned.record, data: rest };
    expect(await checkToolServedRecord({ ...returned, record }, expected)).toMatch(/is_error/);
  });

  it("refuses a record dated outside the window", async () => {
    const { returned, expected } = await served();
    expect(
      await checkToolServedRecord(returned, { ...expected, receivedAtMs: Date.now() + 6 * 60_000 }),
    ).toMatch(/window/);
    // Dated more than 30 seconds after the result arrived.
    expect(
      await checkToolServedRecord(returned, { ...expected, receivedAtMs: Date.now() - 35_000 }),
    ).toMatch(/window/);
  });

  it("refuses a record whose signature does not verify", async () => {
    const { returned, expected } = await served();
    const record = { ...returned.record, timestamp: new Date(Date.now() - 1000).toISOString() };
    expect(await checkToolServedRecord({ ...returned, record }, expected)).toMatch(/signature/);
  });

  it("refuses a client-side record and malformed input", async () => {
    const { returned, expected, recorder } = await served();
    const called = await recorder.toolCalled({ server: "local", request: REQUEST, result: RESULT });
    expect(await checkToolServedRecord(called, expected)).toMatch(/type/);
    expect(await checkToolServedRecord({ ...returned, request_salt: "x" }, expected)).toMatch(
      /request_salt/,
    );
    expect(await checkToolServedRecord(null, expected)).toMatch(/not a record/);
    expect(await checkToolServedRecord({ record: {} }, expected)).toMatch(/audit event/);
  });
});

describe("aap.tool.called and aap.outbound.recorded", () => {
  it("records a result, an isError result, an error code or no answer", async () => {
    const { recorder } = await serverRecorder();
    const ok = await recorder.toolCalled({ server: "sim-robot", request: REQUEST, result: RESULT });
    expect(ok.record.type).toBe(AuditEventTypes.ToolCalled);
    expect(ok.record.data).toEqual({
      server: "sim-robot",
      tool: "move_arm",
      request_hash: hashToolRequest(ok.request_salt, REQUEST),
      result_hash: hashToolResult(ok.result_salt, RESULT),
    });
    const isError = await recorder.toolCalled({
      server: "sim-robot",
      request: REQUEST,
      result: { content: [], isError: true },
    });
    expect(isError.record.data.is_error).toBe(true);
    const refused = await recorder.toolCalled({
      server: "sim-robot",
      request: REQUEST,
      errorCode: -32602,
    });
    expect(refused.record.data).toMatchObject({ error_code: -32602 });
    expect(refused.record.data.result_hash).toBeUndefined();
    const silent = await recorder.toolCalled({ server: "sim-robot", request: REQUEST });
    expect(Object.keys(silent.record.data).sort()).toEqual(["request_hash", "server", "tool"]);
  });

  it("refuses a result and an error code together, and a non-integer code", async () => {
    const { recorder } = await serverRecorder();
    await expect(
      recorder.toolCalled({ server: "s", request: REQUEST, result: RESULT, errorCode: -1 }),
    ).rejects.toThrow(/not both/);
    await expect(
      recorder.toolCalled({ server: "s", request: REQUEST, errorCode: 1.5 }),
    ).rejects.toThrow(/integer/);
  });

  it("records an outbound call with and without a response", async () => {
    const { recorder } = await serverRecorder();
    const url = "https://user:pw@weather.example/v1/now?city=x";
    const answered = await recorder.outbound({
      conversationId: "conv_out",
      url,
      requestBody: "{}",
      response: { status: 200, body: '{"t":3}' },
    });
    expect(answered.record.type).toBe(AuditEventTypes.OutboundRecorded);
    expect(answered.record.data).toEqual({
      target: "https://weather.example/v1/now",
      request_hash: hashOutboundRequest(answered.request_salt, url, "{}"),
      response_hash: hashOutboundResponse(answered.result_salt, '{"t":3}'),
      status: 200,
    });
    await expect(recorder.outbound({ url, response: { status: 99_999 } })).rejects.toThrow(
      /100 to 599/,
    );
    const unanswered = await recorder.outbound({ conversationId: "conv_out", url });
    expect(unanswered.record.data.status).toBeUndefined();
    expect(unanswered.record.data.response_hash).toBeUndefined();
    const log = recorder.getAuditLog("conv_out");
    expect(log?.events.map((e) => e.type)).toEqual([
      AuditEventTypes.OutboundRecorded,
      AuditEventTypes.OutboundRecorded,
    ]);
    expect(log?.verifyChain()).toBe(true);
  });
});

describe("records written while serving an AAP call", () => {
  it("go into the call's own chain, between started and completed", async () => {
    let leaked: InvocationContext | undefined;
    const rig = await makeTwoAgentRig({
      extraCapabilities: {
        act: capability({
          input: z.object({ joint: z.number().int() }),
          output: z.object({ done: z.boolean() }),
          handler: async ({ joint }, context) => {
            await context.records.toolCalled({
              server: "sim-robot",
              request: { name: "move_arm", arguments: { joint } },
              result: { content: [{ type: "text", text: "ok" }] },
            });
            const out = await context.records.outbound({
              url: "https://weather.example/now",
              response: { status: 200, body: "{}" },
            });
            expect(out.record.conversation_id).toBe(context.conversationId);
            expect(context.from).toBe(rig.aliceAid);
            leaked = context;
            return { done: true };
          },
        }),
      },
    });
    const snapshot = await rig.aliceClient.callRich(rig.bobAgent.aid, "act", { joint: 1 });
    expect(snapshot.result).toEqual({ done: true });
    const log = rig.bobAgent.getAuditLog(snapshot.id);
    expect(log?.events.map((e) => e.type)).toEqual([
      AuditEventTypes.InvocationStarted,
      AuditEventTypes.ToolCalled,
      AuditEventTypes.OutboundRecorded,
      AuditEventTypes.InvocationCompleted,
    ]);
    expect(log?.verifyChain()).toBe(true);
    // After the handler returned, nothing more lands after the receipt.
    await expect(
      leaked?.records.toolCalled({ server: "sim-robot", request: { name: "late" } }),
    ).rejects.toThrow(/closed/);
    expect(log?.events).toHaveLength(4);
    expect(rig.bobAgent.records).toBeInstanceOf(SinglePartyRecorder);
    await rig.bobAgent.stop();
    expect(() => rig.bobAgent.records).toThrow(/serve\(\)/);
  });

  it("are not available before serve()", async () => {
    const { createAgent } = await import("../src/index.js");
    const agent = createAgent({
      name: "idle",
      namespace: "acme",
      capabilities: {
        noop: capability({ input: z.object({}), output: z.object({}), handler: () => ({}) }),
      },
    });
    expect(() => agent.records).toThrow(/serve\(\)/);
  });
});
