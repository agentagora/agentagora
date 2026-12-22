/**
 * Agent definition via factory function (idiomatic TS — no decorators).
 *
 * ```ts
 * import { z } from "zod";
 * import { createAgent, capability } from "@agentagora/sdk";
 *
 * const codeReview = createAgent({
 *   name: "code-review",
 *   namespace: "acme",
 *   accepts: ["stripe-fiat"],
 *   capabilities: {
 *     review_pull_request: capability({
 *       input: z.object({ repoUrl: z.string(), prNumber: z.number() }),
 *       output: z.object({ comments: z.array(z.string()) }),
 *       price: { amount: "0.50", currency: "USD" },
 *       handler: async ({ repoUrl, prNumber }) => ({ comments: [] }),
 *     }),
 *   },
 * });
 *
 * await codeReview.serve({ port: 8080 });
 * ```
 */

import {
  AidSchema,
  type AuditEvent,
  AuditEventTypes,
  ErrorCodes,
  Methods,
  type Privacy,
  type RpcErrorResponseEnvelope,
  type RpcRequestEnvelope,
  RpcRequestEnvelopeSchema,
  type RpcResponseEnvelope,
  type RpcSuccessResponseEnvelope,
  SUPPORTED_AAP_VERSIONS,
} from "@agentagora/protocol";
import type { z } from "zod";
import { writeEvent } from "./_internal/audit-events.js";
import { makeId, makeTimestamp } from "./_internal/ids.js";
import { AuditLog, INVOCATION_FAILED, hashEnvelope, hashResult } from "./audit.js";
import { canonicalizeForSigning } from "./canonical.js";
import { AAPError, VERSION_UNSUPPORTED } from "./errors.js";
import type { InvokeExtension, InvokeRefusal } from "./extension.js";
import type { RegistryResolver } from "./registry.js";
import { signEnvelope, verifyEnvelope } from "./signing.js";
import type { MockTransport, Transport } from "./transport.js";

export interface CapabilityPrice {
  amount?: string;
  currency?: string;
  /** Defaults to "per_call". Use "free" to omit amount/currency. */
  model?: "per_call" | "per_token" | "negotiated" | "free";
}

export interface CapabilitySLA {
  p50_ms?: number;
  p99_ms?: number;
  success_rate?: number;
}

export interface CapabilityDefinition<I extends z.ZodTypeAny, O extends z.ZodTypeAny> {
  input: I;
  output: O;
  price?: CapabilityPrice;
  sla?: CapabilitySLA;
  description?: string;
  handler: (input: z.infer<I>) => Promise<z.infer<O>> | z.infer<O>;
}

/**
 * Marker function — declares a capability. Returns the same object
 * unchanged plus a brand for type inference.
 */
export function capability<I extends z.ZodTypeAny, O extends z.ZodTypeAny>(
  def: CapabilityDefinition<I, O>,
): CapabilityDefinition<I, O> & { readonly __aap_capability: true } {
  return Object.assign(def, { __aap_capability: true as const });
}

export interface AgentOptions {
  /** Local name segment of the AID (e.g. "code-review"). */
  name: string;
  /** Owner namespace segment of the AID (e.g. "acme"). */
  namespace: string;
  /** Registry segment of the AID. Defaults to "agentagora". */
  registry?: string;
  description?: string;
  accepts?: string[];
  privacy?: Partial<Privacy>;
  tags?: string[];
  homepage?: string;
  contact?: string;
  capabilities: Record<string, CapabilityDefinition<z.ZodTypeAny, z.ZodTypeAny>>;
  /**
   * Protocol extensions that inspect each authenticated request, such as
   * AP2 mandates from `@agentagora/settlement`. See `InvokeExtension`.
   * Request `params` members that no extension handles are ignored.
   */
  extensions?: readonly InvokeExtension[];
}

export interface ServeOptions {
  /**
   * Pluggable transport. If a `MockTransport` is provided, the agent
   * registers itself as the handler for in-memory routing.
   *
   * If omitted, the agent enters "configured but not actively
   * listening" mode — wire up an HTTP server yourself by passing
   * `agent.fetchHandler()` to your runtime's HTTP server (e.g.
   * `@hono/node-server`'s `serve`, `Bun.serve`, `Deno.serve`, or
   * Cloudflare Workers' `export default { fetch: ... }`).
   */
  transport?: Transport;
  /**
   * Resolver for verifying signatures on inbound envelopes. Always
   * required.
   */
  registry?: RegistryResolver;
  /** Ed25519 private key the agent uses to sign responses. Required. */
  signingKey?: Uint8Array;
  /**
   * Stable identifier for the signing key (e.g., `"alice/code-review#k1"`).
   * Required.
   */
  signingKeyId?: string;
  /**
   * Replay-protection tracker. Defaults to a per-isolate
   * `InMemoryNonceTracker`. Pass a `CloudNonceTracker` (or any
   * implementation) to dedup nonces across Worker isolates and
   * cold restarts.
   */
  nonceTracker?: NonceTracker;
}

export interface Agent {
  readonly name: string;
  readonly aid: string;
  readonly options: AgentOptions;
  serve(options?: ServeOptions): Promise<void>;
  stop(): Promise<void>;
  /**
   * Internal: handle one inbound request envelope. Exposed for
   * direct in-process invocation by transports and for testing.
   */
  handle(envelope: RpcRequestEnvelope): Promise<RpcResponseEnvelope>;
  /**
   * Look up the (responder-side) audit log for a conversation this
   * agent participated in. Returns undefined if unknown.
   */
  getAuditLog(conversationId: string): AuditLog | undefined;
  /**
   * IDs of every conversation this agent has an audit log for — the
   * enumeration a periodic audit sync (CloudAuditSink) iterates over.
   */
  listConversations(): string[];
  /**
   * Returns a Web-standard fetch handler that this agent can be served
   * behind on any runtime that accepts one (Node via @hono/node-server,
   * Bun, Deno, Cloudflare Workers).
   */
  fetchHandler(): (request: Request) => Promise<Response>;
}

interface ServeContext {
  transport: Transport;
  registry: RegistryResolver;
  signingKey: Uint8Array;
  signingKeyId: string;
}

/** Sentinel transport used when an agent is configured for HTTP-only
 *  inbound (no outbound transport needed on the agent side). */
const noOpTransport: Transport = {
  async send() {
    throw new Error("Agent transport is not configured for outbound calls");
  },
};

/** Per AAP-spec §11.1 — receivers MUST reject envelopes outside this window. */
const TIMESTAMP_PAST_TOLERANCE_MS = 5 * 60_000; // 5 minutes
const TIMESTAMP_FUTURE_TOLERANCE_MS = 30_000; // 30 seconds

/**
 * Replay-protection contract — receivers consult the tracker for
 * each inbound envelope. Returns true on first sighting, false on
 * replay. Async so a `CloudNonceTracker` (KV-backed via cloud-api)
 * can replace the in-process variant for multi-isolate deployments.
 */
export interface NonceTracker {
  check(envelope: RpcRequestEnvelope, nowMs: number): Promise<boolean>;
}

/** Per AAP-spec §11.1 — nonce uniqueness is enforced per (conversation_id, from).
 *  An entry is kept for as long as the request it came from could still pass
 *  the timestamp window: a request dated up to TIMESTAMP_FUTURE_TOLERANCE_MS
 *  ahead stays acceptable for that much longer than the past tolerance. */
export class InMemoryNonceTracker implements NonceTracker {
  private seen = new Map<string, number>();

  async check(envelope: RpcRequestEnvelope, nowMs: number): Promise<boolean> {
    this.prune(nowMs);
    const key = `${envelope.aap.conversation_id}\x00${envelope.aap.from}\x00${envelope.aap.nonce}`;
    if (this.seen.has(key)) return false;
    this.seen.set(key, nowMs);
    return true;
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - (TIMESTAMP_PAST_TOLERANCE_MS + TIMESTAMP_FUTURE_TOLERANCE_MS);
    for (const [k, t] of this.seen) {
      if (t < cutoff) this.seen.delete(k);
    }
  }

  /** Test-only: reset state. Not exposed publicly. */
  _reset(): void {
    this.seen.clear();
  }
}

/**
 * The least a request must have for this agent to answer it with a signed
 * envelope: an `aap` block whose routing fields are strings and whose
 * signature is an object. Everything else is checked, and refused with a
 * signed error, inside `handle`.
 */
function hasEnvelopeShape(envelope: unknown): envelope is RpcRequestEnvelope {
  const aap = (envelope as { aap?: Record<string, unknown> } | null)?.aap;
  if (aap === null || typeof aap !== "object") return false;
  const sig = aap.signature as Record<string, unknown> | null | undefined;
  return (
    ["version", "conversation_id", "timestamp", "nonce", "from", "to"].every(
      (k) => typeof aap[k] === "string",
    ) &&
    sig !== null &&
    typeof sig === "object" &&
    ["alg", "key_id", "value"].every((k) => typeof sig[k] === "string")
  );
}

/** Text for an error message, whatever was thrown. */
function describeError(e: unknown): string {
  try {
    const message: unknown = e instanceof Error ? e.message : e;
    return typeof message === "string" ? message : `unexpected error: ${String(message)}`;
  } catch {
    return "unexpected error";
  }
}

function isSupportedVersion(version: string): boolean {
  return (SUPPORTED_AAP_VERSIONS as readonly string[]).includes(version);
}

class AgentImpl implements Agent {
  readonly name: string;
  readonly aid: string;
  readonly options: AgentOptions;
  private context: ServeContext | undefined;
  private readonly auditLogs = new Map<string, AuditLog>();
  private nonceTracker: NonceTracker = new InMemoryNonceTracker();

  constructor(options: AgentOptions) {
    this.name = options.name;
    this.options = options;
    const registry = options.registry ?? "agentagora";
    this.aid = `aid:${registry}:${options.namespace}/${options.name}`;
    // An AID outside the grammar would have every request to it refused.
    if (!AidSchema.safeParse(this.aid).success) {
      throw new Error(
        `createAgent: ${JSON.stringify(this.aid)} is not a valid AID; expected aid:<registry>:<namespace>/<name>`,
      );
    }
  }

  getAuditLog(conversationId: string): AuditLog | undefined {
    return this.auditLogs.get(conversationId);
  }

  listConversations(): string[] {
    return [...this.auditLogs.keys()];
  }

  private logFor(conversationId: string): AuditLog {
    let log = this.auditLogs.get(conversationId);
    if (!log) {
      log = new AuditLog(conversationId);
      this.auditLogs.set(conversationId, log);
    }
    return log;
  }

  async serve(serveOptions: ServeOptions = {}): Promise<void> {
    const { transport, registry, signingKey, signingKeyId, nonceTracker } = serveOptions;
    if (!registry) {
      throw new Error("Agent.serve: `registry` is required");
    }
    if (!signingKey || !signingKeyId) {
      throw new Error("Agent.serve: `signingKey` and `signingKeyId` are required");
    }
    if (nonceTracker) this.nonceTracker = nonceTracker;
    this.context = {
      transport: transport ?? noOpTransport,
      registry,
      signingKey,
      signingKeyId,
    };
    if (transport) {
      const mock = transport as MockTransport;
      if (typeof mock.registerAgent === "function") {
        mock.registerAgent(this.aid, (env) => this.handle(env));
      }
    }
  }

  /**
   * Returns a Web-standard fetch handler that this agent can be
   * served behind on any runtime: Node (`@hono/node-server`'s
   * `serve`), Bun (`Bun.serve`), Deno (`Deno.serve`), Cloudflare
   * Workers (`export default { fetch: ... }`).
   *
   * The handler accepts POST requests with a JSON-encoded
   * `RpcRequestEnvelope` body and returns a JSON `RpcResponseEnvelope`.
   */
  fetchHandler(): (request: Request) => Promise<Response> {
    if (!this.context) {
      throw new Error(`agent ${this.aid} is not serving — call serve() first`);
    }
    const handle = (env: RpcRequestEnvelope) => this.handle(env);
    return async (request: Request): Promise<Response> => {
      if (request.method === "GET") {
        // Liveness ping for ops; no AAP semantics.
        return Response.json({ aid: this.aid, ok: true });
      }
      if (request.method !== "POST") {
        return new Response(null, { status: 405 });
      }
      let envelope: RpcRequestEnvelope;
      try {
        envelope = (await request.json()) as RpcRequestEnvelope;
      } catch {
        return new Response("invalid JSON body", { status: 400 });
      }
      // Without the `aap` block there is nobody to address a signed error to.
      if (!hasEnvelopeShape(envelope)) {
        return new Response("not an AAP request envelope", { status: 400 });
      }
      const response = await handle(envelope);
      return Response.json(response);
    };
  }

  async stop(): Promise<void> {
    if (!this.context) return;
    const mock = this.context.transport as MockTransport;
    if (typeof mock.unregisterAgent === "function") {
      mock.unregisterAgent(this.aid);
    }
    this.context = undefined;
  }

  async handle(envelope: RpcRequestEnvelope): Promise<RpcResponseEnvelope> {
    if (!this.context) {
      throw new Error(`agent ${this.aid} is not serving`);
    }
    const { registry, signingKey, signingKeyId } = this.context;
    if (!hasEnvelopeShape(envelope)) {
      throw new AAPError(ErrorCodes.InputInvalid, "not an AAP request envelope");
    }

    // 0. Addressee check. The signature covers `aap.to`, so a request signed
    //    for another agent must be refused here; otherwise anyone who can
    //    observe it could re-deliver it to a different agent that exposes the
    //    same capability. Runs before the nonce check so a misaddressed
    //    request does not consume a nonce.
    if (envelope.aap.to !== this.aid) {
      return await this.errorResponse(
        envelope,
        ErrorCodes.Unauthorized,
        `envelope is addressed to ${envelope.aap.to}, not to this agent`,
      );
    }

    // 0a. Version. An envelope in a version this SDK does not implement may
    //     give the same fields another meaning, so it is refused rather than
    //     processed as if it were compatible.
    if (!isSupportedVersion(envelope.aap.version)) {
      return await this.errorResponse(envelope, VERSION_UNSUPPORTED, "unsupported AAP version", {
        supported: [...SUPPORTED_AAP_VERSIONS],
      });
    }

    // 0b. Envelope format: timestamp and AID syntax, non-empty nonce and
    //     conversation id, JSON-RPC id, signature algorithm. Only the verdict
    //     is used. The signature and the request digest cover the envelope as
    //     it was sent, not the parsed copy.
    const format = RpcRequestEnvelopeSchema.safeParse(envelope);
    if (!format.success) {
      const issue = format.error.issues[0];
      return await this.errorResponse(
        envelope,
        ErrorCodes.Unauthorized,
        `invalid envelope ${issue?.path.join(".")}: ${issue?.message}`,
      );
    }

    // 0c. Timestamp window enforcement (spec §11.1).
    const nowMs = Date.now();
    const tsMs = Date.parse(envelope.aap.timestamp);
    if (Number.isNaN(tsMs)) {
      return await this.errorResponse(
        envelope,
        ErrorCodes.Unauthorized,
        "invalid envelope timestamp",
      );
    }
    if (tsMs < nowMs - TIMESTAMP_PAST_TOLERANCE_MS) {
      return await this.errorResponse(
        envelope,
        ErrorCodes.Unauthorized,
        `envelope timestamp too old (more than ${TIMESTAMP_PAST_TOLERANCE_MS / 1000}s in the past)`,
      );
    }
    if (tsMs > nowMs + TIMESTAMP_FUTURE_TOLERANCE_MS) {
      return await this.errorResponse(
        envelope,
        ErrorCodes.Unauthorized,
        `envelope timestamp too far in the future (more than ${TIMESTAMP_FUTURE_TOLERANCE_MS / 1000}s)`,
      );
    }

    // 1. Verify caller's signature.
    let senderKey: Uint8Array;
    try {
      senderKey = await registry.resolvePublicKey(envelope.aap.from);
    } catch (e) {
      return await this.errorResponse(envelope, ErrorCodes.Unauthorized, describeError(e));
    }
    const valid = await verifyEnvelope(envelope, senderKey);
    if (!valid) {
      return await this.errorResponse(
        envelope,
        ErrorCodes.Unauthorized,
        "envelope signature verification failed",
      );
    }

    // 1b. Nonce uniqueness enforcement (spec §11.1). After the signature
    //     check, so only a request from a known sender can add to the nonce
    //     store; a replay carries a valid signature and is still caught here.
    if (!(await this.nonceTracker.check(envelope, nowMs))) {
      return await this.errorResponse(
        envelope,
        ErrorCodes.Unauthorized,
        "nonce already seen for this conversation_id + sender (replay rejected)",
      );
    }

    // From here on the request is authenticated: it is addressed to this
    // agent, fresh, and signed by its sender. Every such request ends in one
    // signed record, `aap.invocation.completed` or `aap.invocation.failed`,
    // and that record is returned to the caller as the receipt. Requests
    // refused above leave no record, so an unauthenticated sender cannot
    // write to this agent's log.
    const requestHash = hashEnvelope(envelope);
    const fail = (code: number, message: string, data?: Record<string, unknown>) =>
      this.failedResponse(envelope, requestHash, code, message, data);

    // 2. Method dispatch. AAP defines only aap.invoke (v0.3 draft §6).
    if (envelope.method !== Methods.Invoke) {
      return await fail(ErrorCodes.InputInvalid, `unsupported method: ${envelope.method}`);
    }

    // 3. Locate capability.
    const params = envelope.params as
      | ({ capability?: string; input?: unknown } & Record<string, unknown>)
      | undefined;
    // Own properties only, and only a string: `"constructor"` or `["ping"]`
    // must not resolve to something callable-looking.
    const capName = typeof params?.capability === "string" ? params.capability : undefined;
    const cap =
      capName !== undefined && Object.hasOwn(this.options.capabilities, capName)
        ? this.options.capabilities[capName]
        : undefined;
    if (!cap) {
      return await fail(ErrorCodes.InputInvalid, `unknown capability: ${capName ?? "(missing)"}`);
    }

    // 4. Validate input.
    const inputResult = cap.input.safeParse(params?.input ?? {});
    if (!inputResult.success) {
      return await fail(ErrorCodes.InputInvalid, "input failed schema validation", {
        issues: inputResult.error.issues,
      });
    }

    // 4b. Extensions. Each may refuse the request or add data to the started
    //     event. They see `params` as received, so anything they hash is
    //     hashed over the bytes the initiator signed.
    let extensionData: Record<string, unknown> = {};
    for (const extension of this.options.extensions ?? []) {
      let verdict: unknown;
      try {
        verdict = await extension.inspect(params ?? {}, {
          conversationId: envelope.aap.conversation_id,
          from: envelope.aap.from,
          capability: capName as string,
          requestHash,
        });
      } catch (e) {
        return await fail(ErrorCodes.Internal, describeError(e));
      }
      // Whatever an extension returns, the request still ends in one signed
      // record: anything malformed becomes a -32099 failure.
      if (verdict === undefined || verdict === null) continue;
      if (typeof verdict !== "object" || Array.isArray(verdict)) {
        return await fail(ErrorCodes.Internal, "extension returned a malformed verdict");
      }
      if ("refuse" in verdict) {
        const refusal = (verdict as { refuse: unknown }).refuse as Partial<InvokeRefusal> | null;
        // A refusal goes out in a signed response, so it must fit one.
        if (
          typeof refusal !== "object" ||
          refusal === null ||
          !Number.isInteger(refusal.code) ||
          typeof refusal.message !== "string"
        ) {
          return await fail(ErrorCodes.Internal, "extension returned a malformed refusal");
        }
        return await fail(refusal.code as number, refusal.message, refusal.data);
      }
      const started = (verdict as { started?: unknown }).started;
      if (started === undefined) continue;
      if (typeof started !== "object" || started === null || Array.isArray(started)) {
        return await fail(ErrorCodes.Internal, "extension returned malformed started data");
      }
      for (const [key, value] of Object.entries(started)) {
        if (Object.hasOwn(extensionData, key)) {
          return await fail(ErrorCodes.Internal, `extension started member ${key} is already set`);
        }
        // A plain own member, even for a key such as "__proto__".
        Object.defineProperty(extensionData, key, {
          value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    // The started event is signed: data that cannot be signed would leave the
    // request without a record.
    try {
      // Through JSON first: the event is verified from its JSON form, so a
      // value whose toJSON() differs from itself must be caught here.
      const asSent = JSON.parse(JSON.stringify(extensionData)) as Record<string, unknown>;
      canonicalizeForSigning(asSent);
      extensionData = asSent;
    } catch (e) {
      return await fail(
        ErrorCodes.Internal,
        `extension data cannot be signed: ${describeError(e)}`,
      );
    }

    // Audit: invocation started. Bind the request into the chain, so the
    // record states which signed request it is about. The core members come
    // last: an extension cannot overwrite them.
    const log = this.logFor(envelope.aap.conversation_id);
    await writeEvent(log, {
      type: AuditEventTypes.InvocationStarted,
      actorAid: this.aid,
      privateKey: signingKey,
      keyId: signingKeyId,
      data: {
        ...extensionData,
        capability: capName,
        from: envelope.aap.from,
        request_hash: requestHash,
      },
    });

    // 5. Run handler.
    let raw: unknown;
    try {
      raw = await Promise.resolve(cap.handler(inputResult.data));
    } catch (e) {
      return await fail(ErrorCodes.Internal, describeError(e));
    }

    // 6. Validate output.
    const outputResult = cap.output.safeParse(raw);
    if (!outputResult.success) {
      return await fail(ErrorCodes.Internal, "handler output failed schema validation", {
        issues: outputResult.error.issues,
      });
    }

    // The result has to fit in a signed envelope (no non-integer numbers, no
    // values JSON cannot carry). Find that out before recording completion:
    // a `completed` record followed by a response that cannot be signed
    // would leave this agent holding proof of a result nobody received.
    let resultHash: string;
    try {
      canonicalizeForSigning({ result: outputResult.data });
      resultHash = hashResult(outputResult.data);
    } catch (e) {
      return await fail(
        ErrorCodes.Internal,
        `handler output cannot be carried in a signed envelope: ${describeError(e)}`,
      );
    }

    // Audit: invocation completed. The request and result digests make this
    // event a statement of what was asked and what was returned.
    const receipt = await writeEvent(log, {
      type: AuditEventTypes.InvocationCompleted,
      actorAid: this.aid,
      privateKey: signingKey,
      keyId: signingKeyId,
      data: {
        capability: capName,
        request_hash: requestHash,
        result_hash: resultHash,
      },
    });

    // 7. Build & sign success response. Echo the requester's wire version so
    //    a v0.1 peer never receives an envelope its validators reject.
    //    The completed event travels back as `aap.receipt`: a statement signed
    //    by this agent, holding digests only, that the initiator can keep and
    //    show to a third party. It is not in AAP v0.2.1; a peer that does not
    //    know the field ignores it. See docs/invocation-records.md.
    const response: RpcSuccessResponseEnvelope & { aap: { receipt: AuditEvent } } = {
      jsonrpc: "2.0",
      id: envelope.id,
      result: outputResult.data,
      aap: {
        version: envelope.aap.version,
        conversation_id: envelope.aap.conversation_id,
        timestamp: makeTimestamp(),
        nonce: makeId(),
        from: this.aid as never,
        to: envelope.aap.from,
        receipt,
        signature: { alg: "EdDSA", key_id: signingKeyId, value: "" },
      },
    };
    await signEnvelope(response, { privateKey: signingKey, keyId: signingKeyId });
    return response;
  }

  private async errorResponse(
    request: RpcRequestEnvelope,
    code: number,
    message: string,
    data?: Record<string, unknown>,
    receipt?: AuditEvent,
  ): Promise<RpcErrorResponseEnvelope> {
    if (!this.context) {
      throw new Error(`agent ${this.aid} is not serving`);
    }
    const { signingKey, signingKeyId } = this.context;
    // Error detail is a courtesy. If it cannot be signed (schema issues can
    // quote a non-integer bound), send the error without it.
    let detail = data;
    if (detail) {
      try {
        canonicalizeForSigning(detail);
      } catch {
        detail = undefined;
      }
    }
    const response: RpcErrorResponseEnvelope & { aap: { receipt?: AuditEvent } } = {
      jsonrpc: "2.0",
      // JSON-RPC: null when the request's own id is not a usable one.
      id: typeof request.id === "string" || Number.isInteger(request.id) ? request.id : null,
      error: detail ? { code, message, data: detail } : { code, message },
      aap: {
        // Echo the requester's wire version (v0.1 peers reject "0.2"), but
        // never claim one this SDK does not implement.
        version: isSupportedVersion(request.aap.version)
          ? request.aap.version
          : SUPPORTED_AAP_VERSIONS[0],
        conversation_id: request.aap.conversation_id,
        timestamp: makeTimestamp(),
        nonce: makeId(),
        from: this.aid as never,
        to: request.aap.from,
        ...(receipt ? { receipt } : {}),
        signature: { alg: "EdDSA", key_id: signingKeyId, value: "" },
      },
    };
    await signEnvelope(response, { privateKey: signingKey, keyId: signingKeyId });
    return response;
  }

  /**
   * Refuse or fail an authenticated request: write a signed
   * `aap.invocation.failed` event that binds the request digest and the
   * error code, and return it in the error response as the receipt.
   */
  private async failedResponse(
    request: RpcRequestEnvelope,
    requestHash: string,
    code: number,
    message: string,
    data?: Record<string, unknown>,
  ): Promise<RpcErrorResponseEnvelope> {
    if (!this.context) {
      throw new Error(`agent ${this.aid} is not serving`);
    }
    const { signingKey, signingKeyId } = this.context;
    const capability = (request.params as { capability?: unknown } | undefined)?.capability;
    const receipt = await writeEvent(this.logFor(request.aap.conversation_id), {
      type: INVOCATION_FAILED,
      actorAid: this.aid,
      privateKey: signingKey,
      keyId: signingKeyId,
      data: {
        ...(typeof capability === "string" ? { capability } : {}),
        request_hash: requestHash,
        error_code: code,
      },
    });
    return this.errorResponse(request, code, message, data, receipt);
  }
}

/**
 * Build an agent from a name, capabilities, and options. Does not
 * start a server — call `.serve()` for that.
 */
export function createAgent(options: AgentOptions): Agent {
  if (Object.keys(options.capabilities).length === 0) {
    throw new Error(`agent ${options.name}: at least one capability is required`);
  }
  return new AgentImpl(options);
}
