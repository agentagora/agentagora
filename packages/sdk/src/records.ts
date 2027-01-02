/**
 * Single-party records (v0.3 draft §7.9).
 *
 * When only one side of a call implements AAP, that side may still record
 * the call in its own chain: an outbound HTTP call to a service that does
 * not speak AAP, or an MCP tool call made or served. The other side signs
 * nothing, so a single-party record is the recording party's own statement
 * and never a receipt (§7.5). Each has an event type of its own, which no
 * receipt check accepts.
 *
 * Digests are salted by the recording party: it draws a secret per call and
 * derives a request salt and a result salt from it, so either digest can be
 * proved later without letting anyone test guesses of the other. The secret
 * is never written into the chain; the salts are returned to the caller,
 * who keeps them with its evidence.
 */

import { type AuditEvent, AuditEventSchema, AuditEventTypes } from "@agentagora/protocol";
import { sha256 } from "@noble/hashes/sha256";
import { writeEvent } from "./_internal/audit-events.js";
import { isFresh } from "./_internal/freshness.js";
import { makeId } from "./_internal/ids.js";
import { AuditLog, hashJson } from "./audit.js";
import { b64uEncode, verifyAuditEvent } from "./signing.js";

/** Who signs single-party records: the recording agent and its key. */
export interface RecordSigner {
  aid: string;
  privateKey: Uint8Array;
  keyId: string;
}

/** The salts of one single-party record, as `sha256:<hex>`. */
export interface RecordSalts {
  request_salt: string;
  result_salt: string;
}

/**
 * A single-party record and its salts. This is the object a server returns
 * in an MCP result's `_meta` (§7.9), and what the recording party keeps so
 * that it can prove a digest later.
 */
export interface SinglePartyRecord extends RecordSalts {
  record: AuditEvent;
}

/** The members of an MCP `tools/call` request that a record covers. */
export interface ToolCallRequest {
  name: string;
  arguments?: Record<string, unknown>;
}

/**
 * An MCP `CallToolResult` as the JSON-RPC message carried it: the raw
 * `result` member, not an object an MCP SDK parsed, which may fill in
 * defaults such as `content: []` that the message never carried and so
 * change the digest (§7.9). Only `content`, `structuredContent` and
 * `isError` are digested; `_meta` and any other member are not.
 */
export interface ToolCallResult {
  content?: unknown;
  structuredContent?: unknown;
  isError?: unknown;
  [member: string]: unknown;
}

/** How the server's HTTP transport authenticated the client (§7.9). */
export interface ToolCaller {
  /** The scheme, such as `oauth2` for MCP authorization. */
  scheme: string;
  /** A stable account identifier, such as the access token's `sub`. Never credential material. */
  subject: string;
}

export interface OutboundCall {
  /** Conversation of the AAP call being served, or omitted for a fresh one. */
  conversationId?: string;
  /** The URL first requested. */
  url: string | URL;
  /** The request body after any content coding is removed. Empty when absent. */
  requestBody?: Uint8Array | string;
  /** Omit when no response came. */
  response?: { status: number; body?: Uint8Array | string };
}

export interface ToolCalledCall {
  /** Conversation of the AAP call being served, or omitted for a fresh one. */
  conversationId?: string;
  /** From `toolServerFromUrl`, or a name the client gave the server (§7.9). */
  server: string;
  request: ToolCallRequest;
  /**
   * The complete result, when one came. After an `input_required` result,
   * record once the complete result comes, with the request it answers; the
   * input exchanged in between is not covered (§7.9).
   */
  result?: ToolCallResult;
  /** The JSON-RPC error code the server answered with instead of a result. */
  errorCode?: number;
}

export interface ToolServedCall {
  caller: ToolCaller;
  request: ToolCallRequest;
  /** The complete result, `isError` or not. A JSON-RPC error writes no record. */
  result: ToolCallResult;
}

const SALT = /^sha256:[0-9a-f]{64}$/;
const SECRET_MIN_BYTES = 16;
const SECRET_BYTES = 32;

function toHex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

function labelledHash(label: string, value: string): string {
  return `sha256:${toHex(sha256(new TextEncoder().encode(`${label}${value}`)))}`;
}

function assertSalt(salt: string): void {
  if (typeof salt !== "string" || !SALT.test(salt)) {
    throw new Error("a salt is sha256:<64 lowercase hex digits>");
  }
}

function bytesOf(body: Uint8Array | string | undefined): Uint8Array {
  if (body === undefined) return new Uint8Array(0);
  return typeof body === "string" ? new TextEncoder().encode(body) : body;
}

/**
 * The salts derived from a per-call secret of at least 16 bytes: SHA-256 of
 * `aap.request:` or `aap.result:` followed by the secret in base64url.
 */
export function recordSalts(secret: Uint8Array): RecordSalts {
  if (!(secret instanceof Uint8Array) || secret.length < SECRET_MIN_BYTES) {
    throw new Error(`recordSalts: the secret is at least ${SECRET_MIN_BYTES} bytes`);
  }
  const encoded = b64uEncode(secret);
  return {
    request_salt: labelledHash("aap.request:", encoded),
    result_salt: labelledHash("aap.result:", encoded),
  };
}

/** Parse an http or https URL. Single-party records cover HTTP calls only. */
function httpUrl(url: string | URL, what: string): URL {
  const u = new URL(url);
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error(`${what}: an http or https URL is required`);
  }
  return u;
}

/** The `target` of an outbound record: scheme, host, port if not the default, and path. */
export function outboundTarget(url: string | URL): string {
  const u = httpUrl(url, "outboundTarget");
  return `${u.protocol}//${u.host}${u.pathname}`;
}

/**
 * The URL an outbound `request_hash` covers: the WHATWG serialization of
 * the URL requested, query included, without user information and
 * fragment, which are not part of the request target (§7.9).
 */
export function requestedUrl(url: string | URL): string {
  const u = httpUrl(url, "requestedUrl");
  u.username = "";
  u.password = "";
  u.hash = "";
  return u.href;
}

/** `request_hash` of an outbound record, over the URL requested and the request body. */
export function hashOutboundRequest(
  salt: string,
  url: string | URL,
  body?: Uint8Array | string,
): string {
  assertSalt(salt);
  return hashJson({ salt, url: requestedUrl(url), bytes: b64uEncode(bytesOf(body)) });
}

/** `response_hash` of an outbound record, over the response body. */
export function hashOutboundResponse(salt: string, body?: Uint8Array | string): string {
  assertSalt(salt);
  return hashJson({ salt, bytes: b64uEncode(bytesOf(body)) });
}

/**
 * `server` of an `aap.tool.called` record for the Streamable HTTP transport:
 * the endpoint's scheme, host and port if not the default. Pass
 * `includePath` only when the path cannot hold a credential or personal
 * data, as some hosted servers put a key in it (§7.9).
 */
export function toolServerFromUrl(
  url: string | URL,
  options: { includePath?: boolean } = {},
): string {
  const u = httpUrl(url, "toolServerFromUrl");
  return options.includePath ? `${u.origin}${u.pathname}` : u.origin;
}

/** `request_hash` of a tool record: `{ salt, name, arguments }`, `arguments` `{}` when absent. */
export function hashToolRequest(salt: string, request: ToolCallRequest): string {
  assertSalt(salt);
  return hashJson({ salt, name: request.name, arguments: request.arguments ?? {} });
}

/**
 * `result_hash` of a tool record: `{ salt, result }`, where `result` holds
 * those of `content`, `structuredContent` and `isError` the result carries.
 */
export function hashToolResult(salt: string, result: ToolCallResult): string {
  assertSalt(salt);
  const covered: Record<string, unknown> = {};
  for (const member of ["content", "structuredContent", "isError"] as const) {
    if (Object.hasOwn(result, member) && result[member] !== undefined) {
      covered[member] = result[member];
    }
  }
  return hashJson({ salt, result: covered });
}

function assertToolRequest(request: ToolCallRequest): void {
  if (typeof request?.name !== "string" || request.name.length === 0) {
    throw new Error("a tool call request has a non-empty name");
  }
  const args = request.arguments;
  if (args !== undefined && (args === null || typeof args !== "object" || Array.isArray(args))) {
    throw new Error("tool call arguments are an object");
  }
}

function assertResult(result: ToolCallResult | undefined): void {
  if (result === null || typeof result !== "object" || Array.isArray(result)) {
    throw new Error("a tool call result is an object");
  }
}

function assertInteger(value: number, what: string): void {
  if (!Number.isSafeInteger(value)) throw new Error(`${what} is an integer`);
}

/** What an agent's `records` can write. `SinglePartyRecorder` implements it. */
export interface RecordWriter {
  outbound(call: OutboundCall): Promise<SinglePartyRecord>;
  toolCalled(call: ToolCalledCall): Promise<SinglePartyRecord>;
  toolServed(call: ToolServedCall): Promise<SinglePartyRecord>;
}

/**
 * Writes single-party records into an agent's chains. An `Agent` exposes
 * one bound to its own chains as `agent.records`, and to its capability
 * handlers as `context.records`. Create one directly for a party that only
 * records, such as an MCP server that serves no AAP calls.
 */
export class SinglePartyRecorder implements RecordWriter {
  private readonly signer: RecordSigner;
  private readonly logs = new Map<string, AuditLog>();
  private readonly logFor: (conversationId: string) => AuditLog;

  /**
   * @param options.logFor Chain to write a conversation's events into.
   *   Defaults to chains this recorder keeps itself.
   */
  constructor(
    signer: RecordSigner,
    options: { logFor?: (conversationId: string) => AuditLog } = {},
  ) {
    this.signer = signer;
    this.logFor = options.logFor ?? ((id) => this.ownLog(id));
  }

  /** A chain this recorder keeps itself (not one supplied through `logFor`). */
  getAuditLog(conversationId: string): AuditLog | undefined {
    return this.logs.get(conversationId);
  }

  /** Conversations of the chains this recorder keeps itself. */
  listConversations(): string[] {
    return [...this.logs.keys()];
  }

  /** Record an HTTP call to a service that does not implement AAP (`aap.outbound.recorded`). */
  async outbound(call: OutboundCall): Promise<SinglePartyRecord> {
    const salts = recordSalts(randomSecret());
    const data: Record<string, unknown> = {
      target: outboundTarget(call.url),
      request_hash: hashOutboundRequest(salts.request_salt, call.url, call.requestBody),
    };
    if (call.response !== undefined) {
      const { status } = call.response;
      if (!Number.isSafeInteger(status) || status < 100 || status > 599) {
        throw new Error("outbound: an HTTP status is an integer from 100 to 599");
      }
      data.response_hash = hashOutboundResponse(salts.result_salt, call.response.body);
      data.status = call.response.status;
    }
    return this.write(AuditEventTypes.OutboundRecorded, call.conversationId, data, salts);
  }

  /** Record an MCP `tools/call` this agent made (`aap.tool.called`). */
  async toolCalled(call: ToolCalledCall): Promise<SinglePartyRecord> {
    if (typeof call.server !== "string" || call.server.length === 0) {
      throw new Error("toolCalled: server is a non-empty string");
    }
    assertToolRequest(call.request);
    if (call.result !== undefined && call.errorCode !== undefined) {
      throw new Error("toolCalled: a call has a result or an error code, not both");
    }
    const salts = recordSalts(randomSecret());
    const data: Record<string, unknown> = {
      server: call.server,
      tool: call.request.name,
      request_hash: hashToolRequest(salts.request_salt, call.request),
    };
    if (call.result !== undefined) {
      assertResult(call.result);
      data.result_hash = hashToolResult(salts.result_salt, call.result);
      if (call.result.isError === true) data.is_error = true;
    }
    if (call.errorCode !== undefined) {
      assertInteger(call.errorCode, "an error code");
      data.error_code = call.errorCode;
    }
    return this.write(AuditEventTypes.ToolCalled, call.conversationId, data, salts);
  }

  /**
   * Record an MCP `tools/call` this agent served (`aap.tool.served`), in a
   * fresh conversation. Call it only for a client the Streamable HTTP
   * transport authenticated, with a token that has a `sub`, and only for a
   * call answered with a complete result. Rate-limit per caller (§8). Return
   * the result in the response's `_meta` under the AAP key.
   */
  async toolServed(call: ToolServedCall): Promise<SinglePartyRecord> {
    const { scheme, subject } = call.caller ?? ({} as ToolCaller);
    if (typeof scheme !== "string" || scheme.length === 0) {
      throw new Error("toolServed: caller.scheme is a non-empty string");
    }
    if (typeof subject !== "string" || subject.length === 0) {
      throw new Error("toolServed: caller.subject is a non-empty string");
    }
    assertToolRequest(call.request);
    assertResult(call.result);
    const salts = recordSalts(randomSecret());
    const data: Record<string, unknown> = {
      caller: { scheme, subject },
      tool: call.request.name,
      request_hash: hashToolRequest(salts.request_salt, call.request),
      result_hash: hashToolResult(salts.result_salt, call.result),
    };
    if (call.result.isError === true) data.is_error = true;
    return this.write(AuditEventTypes.ToolServed, undefined, data, salts);
  }

  private async write(
    type: string,
    conversationId: string | undefined,
    data: Record<string, unknown>,
    salts: RecordSalts,
  ): Promise<SinglePartyRecord> {
    const record = await writeEvent(this.logFor(conversationId ?? makeId("conv_")), {
      type,
      actorAid: this.signer.aid,
      privateKey: this.signer.privateKey,
      keyId: this.signer.keyId,
      data,
    });
    return { record, ...salts };
  }

  private ownLog(conversationId: string): AuditLog {
    let log = this.logs.get(conversationId);
    if (!log) {
      log = new AuditLog(conversationId);
      this.logs.set(conversationId, log);
    }
    return log;
  }
}

function randomSecret(): Uint8Array {
  const secret = new Uint8Array(SECRET_BYTES);
  crypto.getRandomValues(secret);
  return secret;
}

/**
 * Check an `aap.tool.served` record an MCP server returned (§7.9). Returns
 * a description of the first problem, or undefined when the record may be
 * accepted. Otherwise treat the record as absent.
 *
 * `serverAid` is the agent expected at that endpoint, learned other than
 * from the record, and `serverKey` the key bound to it (§7.6). `request` is
 * what the client sent and `result` what it received.
 */
export async function checkToolServedRecord(
  returned: unknown,
  expected: {
    serverAid: string;
    serverKey: Uint8Array;
    caller: ToolCaller;
    request: ToolCallRequest;
    result: ToolCallResult;
    /** When the result arrived, in ms since the epoch. */
    receivedAtMs: number;
  },
): Promise<string | undefined> {
  const { caller, request, result } = expected ?? {};
  if (
    typeof caller?.scheme !== "string" ||
    typeof caller.subject !== "string" ||
    typeof request?.name !== "string" ||
    result === null ||
    typeof result !== "object"
  ) {
    return "the expected caller, request or result is malformed";
  }
  if (returned === null || typeof returned !== "object") return "not a record";
  const { record, request_salt, result_salt } = returned as Record<string, unknown>;
  if (!AuditEventSchema.safeParse(record).success) return "not an audit event";
  const event = record as AuditEvent;
  if (typeof request_salt !== "string" || !SALT.test(request_salt))
    return "request_salt is malformed";
  if (typeof result_salt !== "string" || !SALT.test(result_salt)) return "result_salt is malformed";
  if (event.type !== AuditEventTypes.ToolServed) return `type is ${String(event.type)}`;
  if (event.actor_aid !== expected.serverAid) return "not issued by the expected server";
  const named = event.data.caller as Partial<ToolCaller> | null | undefined;
  if (
    named === null ||
    typeof named !== "object" ||
    named.scheme !== caller.scheme ||
    named.subject !== caller.subject
  ) {
    return "caller does not name this client";
  }
  if (event.data.tool !== expected.request.name) return "tool does not match";
  let requestHash: string;
  let resultHash: string;
  try {
    requestHash = hashToolRequest(request_salt, expected.request);
    resultHash = hashToolResult(result_salt, expected.result);
  } catch {
    return "the request or result has no digest";
  }
  if (event.data.request_hash !== requestHash) return "request_hash does not match";
  if (event.data.result_hash !== resultHash) return "result_hash does not match";
  const isError = expected.result.isError === true;
  if (isError ? event.data.is_error !== true : event.data.is_error !== undefined) {
    return "is_error does not match";
  }
  if (!isFresh(event.timestamp, expected.receivedAtMs)) {
    return "timestamp is outside the window around the result's arrival";
  }
  const signed = await verifyAuditEvent(event, expected.serverKey);
  return signed ? undefined : "signature does not verify";
}
