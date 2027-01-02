/**
 * Top-level client.
 *
 * One AgentAgoraClient per process is the typical pattern. It owns:
 *   - Owner OIDC token
 *   - Agent signing key(s)
 *   - Registry pointer
 *   - Local audit directory
 */

import {
  AAP_VERSION,
  AidSchema,
  type AuditEvent,
  AuditEventSchema,
  AuditEventTypes,
  type ConversationStatus,
  ConversationStatuses,
  ErrorCodes,
  Methods,
  type RpcErrorResponseEnvelope,
  RpcErrorResponseEnvelopeSchema,
  type RpcRequestEnvelope,
  type RpcResponseEnvelope,
  type RpcSuccessResponseEnvelope,
  RpcSuccessResponseEnvelopeSchema,
  SUPPORTED_AAP_VERSIONS,
} from "@agentagora/protocol";
import { writeEvent } from "./_internal/audit-events.js";
import { isFresh } from "./_internal/freshness.js";
import { makeId, makeTimestamp } from "./_internal/ids.js";
import { AuditLog, INVOCATION_FAILED, hashEnvelope, hashEvent, hashResult } from "./audit.js";
import { HttpRegistry, type ResolvedAgent } from "./cloud.js";
import type { ConversationSnapshot } from "./conversation.js";
import { AAPError, VersionUnsupportedError } from "./errors.js";
import {
  CORE_PARAMS,
  type CallContext,
  type CallExtension,
  type CallInfo,
  type CallOutcome,
} from "./extension.js";
import type { RegistryResolver } from "./registry.js";
import { signEnvelope, verifyAuditEvent, verifyEnvelope } from "./signing.js";
import type { Transport } from "./transport.js";

export interface SpendCap {
  dailyUsd?: string;
  monthlyUsd?: string;
}

export interface AgentAgoraClientOptions {
  /**
   * OIDC bearer for the owner. Required by the constructor, but not used
   * by any call path in this release (`publishAgent()` takes its own
   * `ownerToken`).
   */
  token: string;
  /**
   * Registry base URL, e.g. `https://registry.example.com`. There is no
   * default: set it explicitly (or via `AGENTAGORA_REGISTRY` with
   * `fromEnv()`) before calling `resolve()`.
   */
  registry?: string;
  /**
   * Resolver for verifying signatures on inbound responses.
   * Required for `.call()`. Production code uses a registry-backed
   * resolver; tests use `InMemoryRegistry`.
   */
  registryResolver?: RegistryResolver;
  /** Pluggable transport. Required for `.call()`. */
  transport?: Transport;
  /** AID this client uses as `aap.from` when signing outbound calls. */
  fromAid?: string;
  /** Ed25519 private key used to sign outbound envelopes. */
  signingKey?: Uint8Array;
  /** Stable identifier for the signing key. Required if `signingKey` set. */
  signingKeyId?: string;
  /**
   * Not implemented in this release: ignored. Audit logs are kept in
   * memory only; persist `getAuditLog(id).events` yourself.
   */
  auditDir?: string;
  /**
   * Not implemented in this release: ignored. Set the timeout on the
   * transport instead (`HttpTransportOptions.timeoutMs`).
   */
  timeoutMs?: number;
  /**
   * Not implemented in this release. The constructor throws if this is
   * set, so that a cap is never silently unenforced.
   */
  spendCap?: SpendCap;
}

export interface CallOptions {
  /** Not implemented in this release: ignored. See `HttpTransportOptions.timeoutMs`. */
  timeoutMs?: number;
  /**
   * Never called. AAP defines no progress message: v0.2's `aap.progress`
   * was never implemented and the v0.3 draft removes it (§6).
   *
   * @deprecated Accepted and ignored. Will be removed.
   */
  onProgress?: (progress: { percent: number; message: string }) => void;
  /**
   * Protocol extensions taking part in this call, such as settlement from
   * `@agentagora/settlement`. See `CallExtension`.
   */
  extensions?: readonly CallExtension[];
}

export class AgentAgoraClient {
  private readonly options: AgentAgoraClientOptions;
  private readonly auditLogs = new Map<string, AuditLog>();
  private httpRegistry: HttpRegistry | undefined;

  constructor(options: AgentAgoraClientOptions) {
    if (!options.token) {
      throw new Error("AgentAgoraClient: `token` is required");
    }
    if (options.signingKey && !options.signingKeyId) {
      throw new Error("AgentAgoraClient: `signingKeyId` is required when `signingKey` is set");
    }
    if (options.spendCap) {
      throw new Error(
        "AgentAgoraClient: `spendCap` is not implemented in this release and would not be enforced; remove it",
      );
    }
    this.options = {
      timeoutMs: 30_000,
      ...options,
    };
  }

  static fromEnv(): AgentAgoraClient {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
      ?.env;
    const token = env?.AGENTAGORA_TOKEN;
    if (!token) {
      throw new Error("AGENTAGORA_TOKEN is not set");
    }
    return new AgentAgoraClient({
      token,
      registry: env?.AGENTAGORA_REGISTRY,
      auditDir: env?.AGENTAGORA_AUDIT_DIR,
    });
  }

  /** The configured registry base URL. Throws if none was configured. */
  get registry(): string {
    const registry = this.options.registry;
    if (!registry) {
      throw new Error(
        "AgentAgoraClient: no registry configured. Pass `registry` " +
          '(e.g. "https://registry.example.com") to the constructor, or set ' +
          "AGENTAGORA_REGISTRY when using fromEnv(). There is no default registry.",
      );
    }
    return registry;
  }

  // ----- Calling agents -----

  /**
   * Call a capability and return the result directly. Throws an
   * AAPError subclass on RPC error or signature failure.
   */
  async call<T = unknown>(
    aid: string,
    capabilityName: string,
    input: Record<string, unknown> = {},
    options: CallOptions = {},
  ): Promise<T> {
    const snapshot = await this.callRich(aid, capabilityName, input, options);
    if (snapshot.error) {
      const failure = AAPError.fromRpc(snapshot.error);
      failure.conversationId = snapshot.id;
      throw failure;
    }
    return snapshot.result as T;
  }

  /**
   * Call a capability and return a full ConversationSnapshot — result,
   * status, audit log, etc. Does NOT throw on RPC errors; inspect the
   * returned snapshot's `error` field instead. Throws when there is no
   * outcome to rely on: the response is not validly signed, is malformed,
   * belongs to another request, or carries no valid receipt. The call may
   * have run all the same, so such an error has `unconfirmed` and
   * `conversationId` set. A refusal without a receipt keeps the responder's
   * error code. An error from the transport or the resolver is wrapped in an
   * `AAPError` with the same message and the original as `cause`.
   */
  async callRich(
    aid: string,
    capabilityName: string,
    input: Record<string, unknown> = {},
    options: CallOptions = {},
  ): Promise<ConversationSnapshot> {
    const transport = this.options.transport;
    const resolver = this.options.registryResolver;
    const signingKey = this.options.signingKey;
    const signingKeyId = this.options.signingKeyId;
    const fromAid = this.options.fromAid;

    if (!transport) throw new Error("AgentAgoraClient.call: `transport` is required");
    if (!resolver) throw new Error("AgentAgoraClient.call: `registryResolver` is required");
    if (!signingKey || !signingKeyId) {
      throw new Error("AgentAgoraClient.call: `signingKey` and `signingKeyId` are required");
    }
    if (!fromAid) throw new Error("AgentAgoraClient.call: `fromAid` is required");
    // Before anything is written: a responder refuses an envelope with a
    // malformed AID.
    for (const [label, value] of [
      ["fromAid", fromAid],
      ["aid", aid],
    ]) {
      if (!AidSchema.safeParse(value).success) {
        throw new Error(
          `AgentAgoraClient.call: \`${label}\` ${JSON.stringify(value)} is not a valid AID`,
        );
      }
    }

    const extensions = options.extensions ?? [];
    const conversationId = makeId("conv_");
    const requestId = makeId("req_");
    const info: CallInfo = {
      conversationId,
      initiator: fromAid,
      responder: aid,
      capability: capabilityName,
    };

    // Extensions contribute request members and opening data before anything
    // is written, so a refusal here leaves no chain behind.
    const extraParams: Record<string, unknown> = {};
    const openedData: Record<string, unknown> = {};
    for (const extension of extensions) {
      const prepared = extension.prepare?.(info);
      for (const [key, value] of Object.entries(prepared?.params ?? {})) {
        if ((CORE_PARAMS as readonly string[]).includes(key) || Object.hasOwn(extraParams, key)) {
          throw new Error(
            `AgentAgoraClient.call: extension params member ${JSON.stringify(key)} is already set`,
          );
        }
        extraParams[key] = value;
      }
      for (const [key, value] of Object.entries(prepared?.opened ?? {})) {
        // Two extensions writing one member would leave a record that does not
        // say what either of them meant.
        if (Object.hasOwn(openedData, key)) {
          throw new Error(
            `AgentAgoraClient.call: extension opened member ${JSON.stringify(key)} is already set`,
          );
        }
        openedData[key] = value;
      }
    }

    const log = new AuditLog(conversationId);
    this.auditLogs.set(conversationId, log);
    const startedAt = new Date();
    const record = (type: string, data: Record<string, unknown>) =>
      writeEvent(log, {
        type,
        actorAid: fromAid,
        privateKey: signingKey,
        keyId: signingKeyId,
        data,
      });
    // Extensions write their own event types, and only while the call is open.
    let closed = false;
    const ctx: CallContext = {
      ...info,
      record: (type, data) => {
        if (CORE_EVENT_TYPES.has(type)) {
          return Promise.reject(
            new Error(`AgentAgoraClient.call: an extension may not write ${type} events`),
          );
        }
        if (closed) {
          return Promise.reject(new Error("AgentAgoraClient.call: the call's chain is closed"));
        }
        return record(type, data);
      },
    };

    // The core members come last: an extension cannot overwrite them.
    await record(AuditEventTypes.ConversationOpened, {
      ...openedData,
      responder: aid,
      capability: capabilityName,
    });

    // Digest of a request that was sent and has no valid answer yet.
    let unanswered: string | undefined;
    try {
      for (const extension of extensions) await extension.beforeSend?.(ctx);

      // Build, sign, send the request.
      const request: RpcRequestEnvelope = {
        jsonrpc: "2.0",
        id: requestId,
        method: Methods.Invoke,
        params: { ...extraParams, capability: capabilityName, input },
        aap: {
          version: AAP_VERSION,
          conversation_id: conversationId,
          timestamp: makeTimestamp(),
          nonce: makeId(),
          from: fromAid as never,
          to: aid as never,
          signature: { alg: "EdDSA", key_id: signingKeyId, value: "" },
        },
      };
      await signEnvelope(request, { privateKey: signingKey, keyId: signingKeyId });
      const requestHash = hashEnvelope(request);

      unanswered = requestHash;
      const response = await transport.send(request).catch(rethrowAsAAPError);
      // The receipt is dated against the moment the response arrived (§7.5).
      const receivedAtMs = Date.now();

      // Verify the responder's signature.
      const responderKey = await resolver.resolvePublicKey(aid).catch(rethrowAsAAPError);
      const valid = await verifyEnvelope(response, responderKey);
      if (!valid) {
        // Hard failure: nothing from the responder can be trusted in this
        // state. The catch below refunds, closes the chain and re-throws.
        throw new AAPError(ErrorCodes.Unauthorized, "response signature verification failed");
      }
      // A valid signature only proves the responder signed *some* envelope.
      // Bind it to this request, or a response to an earlier call could be
      // substituted for this one.
      if (
        response.id !== requestId ||
        response.aap.conversation_id !== conversationId ||
        response.aap.from !== aid ||
        response.aap.to !== fromAid
      ) {
        throw new AAPError(
          ErrorCodes.Unauthorized,
          "response does not match the request (id, conversation_id, from or to differ)",
        );
      }

      const malformed = checkResponseFormat(response);
      if (malformed) throw malformed;

      let snapshotError:
        | { code: number; message: string; data?: Record<string, unknown> }
        | undefined;
      let result: unknown;
      const sent = (response.aap as { receipt?: AuditEvent }).receipt;
      let receipt: AuditEvent;
      let status: ConversationStatus;

      if ("error" in response) {
        const wireErr = (response as RpcErrorResponseEnvelope).error;
        snapshotError = wireErr;
        status = ConversationStatuses.Cancelled;
        if (sent === undefined) {
          // Either the responder did not authenticate the request, or it
          // issues no receipts. The first kind can be provoked with a damaged
          // copy of the request while the real one is carried out, so this
          // counts as no answer: it is thrown, never returned as the outcome.
          throw AAPError.fromRpc({
            code: wireErr.code,
            message: `refused without a receipt, so the call may still have run: ${wireErr.message}`,
            data: wireErr.data,
          });
        }
        const problem = await checkReceipt(sent, {
          type: INVOCATION_FAILED,
          responderAid: aid,
          responderKey,
          conversationId,
          requestHash,
          receivedAtMs,
          outcome: ["error_code", wireErr.code],
        });
        if (problem) {
          throw new AAPError(ErrorCodes.Unauthorized, `receipt rejected: ${problem}`);
        }
        receipt = sent;
      } else {
        result = (response as RpcSuccessResponseEnvelope).result;
        status = ConversationStatuses.Archived;
        // The responder's signed completed event is the initiator's only
        // evidence of the exchange, so a result without one is not accepted.
        const resultHash = hashResult(result, request.aap.nonce);
        if (sent === undefined) {
          throw new AAPError(
            ErrorCodes.Unauthorized,
            "receipt rejected: the response carries none",
          );
        }
        const problem = await checkReceipt(sent, {
          type: AuditEventTypes.InvocationCompleted,
          responderAid: aid,
          responderKey,
          conversationId,
          requestHash,
          receivedAtMs,
          outcome: ["result_hash", resultHash],
        });
        if (problem) {
          throw new AAPError(ErrorCodes.Unauthorized, `receipt rejected: ${problem}`);
        }
        receipt = sent;
        // Audit: acknowledged. Only on success — failure paths do not
        // emit ack because the initiator hasn't accepted any work.
        // The same two digests the responder records on completion, so the
        // two chains can be compared event against event.
        await record(AuditEventTypes.Acknowledged, {
          responder: aid,
          request_hash: requestHash,
          result_hash: resultHash,
          receipt_hash: hashEvent(receipt),
        });
      }

      unanswered = undefined;

      const outcome: CallOutcome = snapshotError
        ? { ok: false, error: snapshotError, receipt }
        : { ok: true, result, receipt };
      for (const extension of extensions) {
        const changed = await extension.afterOutcome?.(ctx, outcome);
        if (changed?.status) status = changed.status;
      }

      // Audit: conversation archived (always, regardless of outcome).
      closed = true;
      await record(
        AuditEventTypes.ConversationArchived,
        snapshotError
          ? {
              status,
              // What was refused, and the responder's record of refusing it,
              // which states the error code. The error message and data stay
              // out of the chain: they can carry internal detail (§7.4).
              request_hash: requestHash,
              receipt_hash: hashEvent(receipt),
            }
          : { status },
      );

      return {
        id: conversationId,
        initiator: fromAid,
        responder: aid,
        capability: capabilityName,
        status,
        startedAt,
        endedAt: new Date(),
        result,
        error: snapshotError,
        audit: log,
        receipt,
      } as ConversationSnapshot;
    } catch (caught) {
      let err: unknown = caught;
      // Extensions undo what they started (a settlement extension refunds),
      // and may replace the error with one that says so.
      for (const extension of extensions) {
        try {
          const replaced = await extension.onAbort?.(ctx, err);
          if (replaced !== undefined) err = replaced;
        } catch {
          // The error of the call matters more than a failed cleanup.
        }
      }
      for (const e of [caught, err]) {
        if (!(e instanceof AAPError)) continue;
        e.conversationId = conversationId;
        if (unanswered !== undefined) e.unconfirmed = true;
      }
      try {
        // Close the chain. With a request out and nothing valid back, say so.
        closed = true;
        await record(AuditEventTypes.ConversationArchived, {
          status: ConversationStatuses.Cancelled,
          ...(unanswered !== undefined
            ? {
                unconfirmed: true,
                request_hash: unanswered,
                ...(caught instanceof AAPError ? { error_code: caught.code } : {}),
              }
            : {}),
        });
      } catch {
        // The error of the call matters more than the missing closing event.
      }
      throw err;
    }
  }

  /** Look up the local (initiator-side) audit log for a conversation. */
  getAuditLog(conversationId: string): AuditLog | undefined {
    return this.auditLogs.get(conversationId);
  }

  // ----- Discovery -----

  /**
   * Resolve an AID against the configured registry (`options.registry`):
   * verified pubkey, RPC endpoint, and full manifest. Uses a lazily
   * constructed `HttpRegistry` (JWKS-verified identity certificates).
   */
  async resolve(aid: string): Promise<ResolvedAgent> {
    if (!this.httpRegistry) {
      this.httpRegistry = new HttpRegistry({ baseUrl: this.registry });
    }
    return this.httpRegistry.resolveAgent(aid);
  }

  // ----- Owner-facing -----

  /**
   * Record post-settlement outcome feedback (`aap.feedback.recorded`) into
   * the initiator's audit chain for a conversation this client ran.
   *
   * This is M7-lite: the raw, evidence-backed data layer for reputation.
   * The event carries an integer `score` (0–100) plus optional tags and a
   * comment, is signed like every other audit event, and syncs to the
   * cloud via CloudAuditSink like the rest of the chain. No scoring
   * semantics here — aggregation/weighting is the M7 reputation engine's
   * job. `subjectAid`/`capability` default to the conversation's responder
   * and called capability, extracted from the chain's opening event.
   */
  async recordFeedback(
    conversationId: string,
    feedback: {
      /** Integer 0–100: how well the responder delivered. */
      score: number;
      /** Override the subject (defaults to the conversation's responder). */
      subjectAid?: string;
      /** Override the capability (defaults to the one called). */
      capability?: string;
      tags?: string[];
      comment?: string;
    },
  ): Promise<void> {
    const { signingKey, signingKeyId, fromAid } = this.options;
    if (!signingKey || !signingKeyId || !fromAid) {
      throw new Error("AgentAgoraClient.recordFeedback: signing identity is required");
    }
    if (!Number.isInteger(feedback.score) || feedback.score < 0 || feedback.score > 100) {
      throw new Error("AgentAgoraClient.recordFeedback: score must be an integer 0–100");
    }
    const log = this.auditLogs.get(conversationId);
    if (!log) {
      throw new Error(`AgentAgoraClient.recordFeedback: unknown conversation ${conversationId}`);
    }
    const opened = log.events.find((e) => e.type === AuditEventTypes.ConversationOpened);
    const subjectAid = feedback.subjectAid ?? (opened?.data.responder as string | undefined);
    const capability = feedback.capability ?? (opened?.data.capability as string | undefined);
    if (!subjectAid) {
      throw new Error(
        "AgentAgoraClient.recordFeedback: subjectAid not provided and not derivable from the chain",
      );
    }
    await writeEvent(log, {
      type: AuditEventTypes.FeedbackRecorded,
      actorAid: fromAid,
      privateKey: signingKey,
      keyId: signingKeyId,
      data: {
        subject_aid: subjectAid,
        score: feedback.score,
        ...(capability ? { capability } : {}),
        ...(feedback.tags?.length ? { tags: feedback.tags } : {}),
        ...(feedback.comment ? { comment: feedback.comment } : {}),
      },
    });
  }

  conversations(_filter?: {
    since?: Date;
    status?: ConversationStatus;
  }): AsyncIterable<ConversationSnapshot> {
    throw new Error("AgentAgoraClient.conversations is not implemented in this release");
  }

  async revoke(_targetAid: string): Promise<void> {
    throw new Error("AgentAgoraClient.revoke is not implemented in this release");
  }

  async revokeAll(): Promise<void> {
    throw new Error("AgentAgoraClient.revokeAll is not implemented in this release");
  }

  // ----- Lifecycle -----

  async close(): Promise<void> {
    return;
  }
}

/** Event types the core writes. An extension may not write them. */
const CORE_EVENT_TYPES: ReadonlySet<string> = new Set<string>([
  ...Object.values(AuditEventTypes),
  INVOCATION_FAILED,
]);

/**
 * A failure of the transport or the resolver after a request went out. Always
 * a new error, so the caller's own object is never changed and every such
 * failure can carry `unconfirmed` and `conversationId`.
 */
function rethrowAsAAPError(cause: unknown): never {
  const known = cause instanceof AAPError && Number.isInteger(cause.code) ? cause : undefined;
  const error = AAPError.fromRpc({
    code: known?.code ?? ErrorCodes.Internal,
    message: cause instanceof Error ? cause.message : String(cause),
    ...(known?.data ? { data: known.data } : {}),
  });
  error.cause = cause;
  throw error;
}

function isAuditEvent(value: unknown): value is AuditEvent {
  return AuditEventSchema.safeParse(value).success && (value as AuditEvent).data !== undefined;
}

/**
 * Check a signed response against the envelope format. Returns the error to
 * throw, or undefined when it is well formed.
 */
function checkResponseFormat(response: RpcResponseEnvelope): AAPError | undefined {
  const { version } = response.aap;
  if (!(SUPPORTED_AAP_VERSIONS as readonly unknown[]).includes(version)) {
    return new VersionUnsupportedError("the response is in an unsupported AAP version", {
      // Not `supported`: with this code that names the responder's versions.
      response_version: version,
      accepted: [...SUPPORTED_AAP_VERSIONS],
    });
  }
  const isError = "error" in response;
  if (isError && "result" in response) {
    return new AAPError(
      ErrorCodes.Unauthorized,
      "invalid response envelope: both result and error are present",
    );
  }
  const schema = isError ? RpcErrorResponseEnvelopeSchema : RpcSuccessResponseEnvelopeSchema;
  const issue = schema.safeParse(response).error?.issues[0];
  const code = isError
    ? (response as { error?: { code?: unknown } | null }).error?.code
    : undefined;
  return issue
    ? new AAPError(
        ErrorCodes.Unauthorized,
        `invalid response envelope ${issue.path.join(".")}: ${issue.message}`,
        Number.isInteger(code) ? { received_code: code } : undefined,
      )
    : undefined;
}

/**
 * Check a receipt returned in a response. Returns a description of the
 * first problem, or undefined when the receipt is the responder's signed
 * record of the expected type for this request and this outcome.
 */
async function checkReceipt(
  receipt: unknown,
  expected: {
    type: string;
    responderAid: string;
    responderKey: Uint8Array;
    conversationId: string;
    requestHash: string;
    /** When the response arrived, in ms since the epoch. */
    receivedAtMs: number;
    /** The `data` field that states the outcome, and the value it must have. */
    outcome: [field: "result_hash" | "error_code", value: unknown];
  },
): Promise<string | undefined> {
  // Only the verdict is used: hashes and the signature cover the event as sent.
  if (!isAuditEvent(receipt)) return "not an audit event";
  if (receipt.type !== expected.type) return `type is ${String(receipt.type)}`;
  if (receipt.actor_aid !== expected.responderAid) return "not issued by the responder";
  if (receipt.conversation_id !== expected.conversationId) return "for another conversation";
  if (receipt.data.request_hash !== expected.requestHash) return "request_hash does not match";
  const [field, value] = expected.outcome;
  // The record must state the outcome: two absent values do not "match".
  if (value === undefined || value === null || receipt.data[field] !== value) {
    return `${field} does not match`;
  }
  // A receipt dated outside the window around its arrival could have been
  // written for another moment, such as before a key was revoked (§7.5).
  if (!isFresh(receipt.timestamp, expected.receivedAtMs)) {
    return "timestamp is outside the window around the response's arrival";
  }
  const signed = await verifyAuditEvent(receipt, expected.responderKey);
  return signed ? undefined : "signature does not verify";
}
