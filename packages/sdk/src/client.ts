/**
 * Top-level client.
 *
 * One AgentAgoraClient per process is the typical pattern. It owns:
 *   - Owner OIDC token
 *   - Agent signing key(s)
 *   - Registry pointer
 *   - Configured settlement channels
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
  type MandatesBlock,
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
import { makeId, makeTimestamp } from "./_internal/ids.js";
import {
  AuditLog,
  INVOCATION_FAILED,
  hashEnvelope,
  hashEvent,
  hashResult,
  mandateHashes,
} from "./audit.js";
import { HttpRegistry, type ResolvedAgent } from "./cloud.js";
import type { ConversationSnapshot } from "./conversation.js";
import { AAPError, CallRefundedError, VersionUnsupportedError } from "./errors.js";
import type { RegistryResolver } from "./registry.js";
import type { EscrowHandle, SettlementChannel } from "./settlement/index.js";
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
  /** Pre-configured settlement channels. */
  settlement?: SettlementChannel[];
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
   * If set, escrow funds via a configured SettlementChannel before
   * invoking. On a successful response, capture is called; on failure,
   * a refund is issued. Either way, audit events
   * (`aap.escrow.funded` / `.captured` / `.refunded`) are written.
   */
  pay?: {
    amount: string;
    currency: string;
    /**
     * Restrict to a specific channel id (e.g., "stripe-fiat").
     * If omitted, the first configured SettlementChannel is used.
     */
    channel?: string;
  };
  /**
   * Never called. AAP defines no progress message: v0.2's `aap.progress`
   * was never implemented and the v0.3 draft removes it (§6).
   *
   * @deprecated Accepted and ignored. Will be removed.
   */
  onProgress?: (progress: { percent: number; message: string }) => void;
  /**
   * Optional AP2 mandates (v0.2) carried as the payment-authorization
   * payload. Attached to `params.mandates`; their canonical hashes are
   * recorded in the audit chain (intent/cart on conversation open, payment
   * on escrow funding) so a verifier can prove which mandate authorized
   * which step. The responder validates them and binds the hashes into its
   * own audit log. See AAP-spec §6.5.
   */
  mandates?: MandatesBlock;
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
      // Paid call that returned an RPC error — escrow has already been
      // refunded inside callRich(). Surface the refund metadata so the
      // caller sees auto_refund happened without inspecting the audit
      // log.
      const refundData = extractRefundContext(snapshot);
      if (refundData) {
        const refunded = new CallRefundedError({
          cause: failure,
          escrowId: refundData.escrowId,
          channelId: refundData.channelId,
          refundTxId: refundData.refundTxId,
          refundError: refundData.refundError,
        });
        refunded.conversationId = snapshot.id;
        throw refunded;
      }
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
    // Before any escrow: a responder refuses an envelope with a malformed AID.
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

    // Resolve settlement channel (optional — only when options.pay set).
    let channel: SettlementChannel | undefined;
    if (options.pay) {
      const wantedId = options.pay.channel;
      const candidates = this.options.settlement ?? [];
      channel = wantedId ? candidates.find((c) => c.id === wantedId) : candidates[0];
      if (!channel) {
        throw new Error(
          `AgentAgoraClient.call: options.pay set but no SettlementChannel configured${
            wantedId ? ` matching id ${JSON.stringify(wantedId)}` : ""
          }`,
        );
      }
    }

    const conversationId = makeId("conv_");
    const requestId = makeId("req_");
    const log = new AuditLog(conversationId);
    this.auditLogs.set(conversationId, log);
    const startedAt = new Date();

    // Audit: conversation opened. Bind ALL mandate hashes here so every
    // mandate the initiator sends is bound into its chain regardless of
    // whether escrow is used (a PaymentMandate without options.pay — e.g.
    // escrow-less settlement — must still be provable/repudiable later).
    const hashes = mandateHashes(options.mandates);
    await writeEvent(log, {
      type: AuditEventTypes.ConversationOpened,
      actorAid: fromAid,
      privateKey: signingKey,
      keyId: signingKeyId,
      data: {
        responder: aid,
        capability: capabilityName,
        ...hashes,
      },
    });

    // Optional escrow funding — happens before invoke.
    let escrowHandle: EscrowHandle | undefined;
    if (channel && options.pay) {
      escrowHandle = await channel.escrow({
        payerAid: fromAid,
        payeeAid: aid,
        amount: options.pay.amount,
        currency: options.pay.currency,
        conversationId,
      });
      await writeEvent(log, {
        type: AuditEventTypes.EscrowFunded,
        actorAid: fromAid,
        privateKey: signingKey,
        keyId: signingKeyId,
        data: {
          channelId: channel.id,
          escrowId: escrowHandle.escrowId,
          amount: options.pay.amount,
          currency: options.pay.currency,
          ...(hashes.payment_mandate_hash
            ? { payment_mandate_hash: hashes.payment_mandate_hash }
            : {}),
        },
      });
    }

    // From this point forward, any thrown error must trigger a refund
    // if escrow has been funded. Wrap the rest of the flow in a guard
    // that consults `escrowSettled` so we never double-refund (RPC-error
    // path refunds explicitly inside the try; transport / signature /
    // unexpected throws refund in the catch).
    let escrowSettled = false;
    // Digest of a request that was sent and has no valid answer yet.
    let unanswered: string | undefined;
    try {
      // Build, sign, send the request.
      const request: RpcRequestEnvelope = {
        jsonrpc: "2.0",
        id: requestId,
        method: Methods.Invoke,
        params: {
          capability: capabilityName,
          input,
          ...(options.mandates ? { mandates: options.mandates } : {}),
        },
        aap: {
          // Emit the lowest wire version the message needs: plain invokes
          // stay "0.1" so unupgraded peers (whose validators pin the version
          // literal) keep accepting our traffic; only mandate-bearing
          // requests are stamped with the v0.2 wire version they require.
          version: options.mandates ? AAP_VERSION : "0.1",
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
        const resultHash = hashResult(result);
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
          outcome: ["result_hash", resultHash],
        });
        if (problem) {
          throw new AAPError(ErrorCodes.Unauthorized, `receipt rejected: ${problem}`);
        }
        receipt = sent;
        // Audit: acknowledged. Only on success — failure paths do not
        // emit ack because the initiator hasn't accepted any work.
        await writeEvent(log, {
          type: AuditEventTypes.Acknowledged,
          actorAid: fromAid,
          privateKey: signingKey,
          keyId: signingKeyId,
          // The same two digests the responder records on completion, so
          // the two chains can be compared event against event.
          data: {
            responder: aid,
            request_hash: requestHash,
            result_hash: resultHash,
            receipt_hash: hashEvent(receipt),
          },
        });
      }

      unanswered = undefined;

      // Settle the escrow based on outcome.
      let snapshotRefund: RefundContext | undefined;
      if (channel && escrowHandle) {
        if (snapshotError) {
          snapshotRefund = await refundEscrow(
            channel,
            escrowHandle,
            log,
            fromAid,
            signingKey,
            signingKeyId,
          );
          escrowSettled = true;
        } else {
          const captureTxId = await channel.capture(escrowHandle);
          escrowSettled = true;
          // Once captured, the conversation is settled, not just archived.
          status = ConversationStatuses.Settled;
          await writeEvent(log, {
            type: AuditEventTypes.EscrowCaptured,
            actorAid: fromAid,
            privateKey: signingKey,
            keyId: signingKeyId,
            data: {
              channelId: channel.id,
              escrowId: escrowHandle.escrowId,
              captureTxId,
            },
          });
        }
      }

      // Audit: conversation archived (always, regardless of outcome).
      await writeEvent(log, {
        type: AuditEventTypes.ConversationArchived,
        actorAid: fromAid,
        privateKey: signingKey,
        keyId: signingKeyId,
        data: snapshotError
          ? {
              status,
              error: snapshotError,
              // What was refused, and the responder's record of refusing it.
              request_hash: requestHash,
              receipt_hash: hashEvent(receipt),
            }
          : { status },
      });

      return {
        id: conversationId,
        initiator: fromAid,
        responder: aid,
        capability: capabilityName,
        status,
        startedAt,
        endedAt: new Date(),
        priceAmount: options.pay?.amount,
        currency: options.pay?.currency,
        channel: channel?.id,
        result,
        error: snapshotError,
        audit: log,
        receipt,
        ...(snapshotRefund ? { refund: refundContextToSnapshot(snapshotRefund) } : {}),
      } as ConversationSnapshot;
    } catch (caught) {
      let err: unknown = caught;
      // Pre-RPC-result failure: transport blew up, response signature
      // didn't verify, or any unexpected throw between escrow.funded
      // and capture/refund. We still owe the payer their money.
      if (channel && escrowHandle && !escrowSettled) {
        const refund = await refundEscrow(
          channel,
          escrowHandle,
          log,
          fromAid,
          signingKey,
          signingKeyId,
        );
        escrowSettled = true;
        const cause = err instanceof Error ? err : new Error(String(err));
        err = new CallRefundedError({
          cause,
          escrowId: escrowHandle.escrowId,
          channelId: channel.id,
          refundTxId: refund.refundTxId,
          refundError: refund.refundError,
        });
      }
      for (const e of [caught, err]) {
        if (!(e instanceof AAPError)) continue;
        e.conversationId = conversationId;
        if (unanswered !== undefined) e.unconfirmed = true;
      }
      try {
        // Close the chain. With a request out and nothing valid back, say so.
        await writeEvent(log, {
          type: AuditEventTypes.ConversationArchived,
          actorAid: fromAid,
          privateKey: signingKey,
          keyId: signingKeyId,
          data: {
            status: ConversationStatuses.Cancelled,
            ...(unanswered !== undefined
              ? {
                  unconfirmed: true,
                  request_hash: unanswered,
                  ...(caught instanceof AAPError ? { error_code: caught.code } : {}),
                }
              : {}),
          },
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

interface RefundContext {
  readonly channelId: string;
  readonly escrowId: string;
  readonly refundTxId: string | undefined;
  readonly refundError: Error | undefined;
}

/**
 * Issue a refund against a funded escrow and append the matching
 * audit event. Idempotence is the caller's responsibility — they
 * gate this behind their own "already settled?" flag.
 *
 * If the refund call itself throws, we log it, attach the failure
 * to the returned context, and emit the audit event with
 * `refundError` so disputes can see the platform tried.
 *
 * Never re-throws — the original call error must win.
 */
async function refundEscrow(
  channel: SettlementChannel,
  escrow: EscrowHandle,
  log: AuditLog,
  actorAid: string,
  privateKey: Uint8Array,
  keyId: string,
): Promise<RefundContext> {
  let refundTxId: string | undefined;
  let refundError: Error | undefined;
  try {
    refundTxId = await channel.refund(escrow);
  } catch (err) {
    refundError = err instanceof Error ? err : new Error(String(err));
    console.error(
      "[AgentAgoraClient] auto-refund failed",
      { channelId: channel.id, escrowId: escrow.escrowId },
      refundError,
    );
  }
  await writeEvent(log, {
    type: AuditEventTypes.EscrowRefunded,
    actorAid,
    privateKey,
    keyId,
    data: {
      channelId: channel.id,
      escrowId: escrow.escrowId,
      ...(refundTxId !== undefined ? { refundTxId } : {}),
      ...(refundError !== undefined ? { refundError: refundError.message } : {}),
    },
  });
  return {
    channelId: channel.id,
    escrowId: escrow.escrowId,
    refundTxId,
    refundError,
  };
}

function extractRefundContext(snapshot: ConversationSnapshot): RefundContext | undefined {
  const r = snapshot.refund;
  if (!r) return undefined;
  return {
    channelId: r.channelId,
    escrowId: r.escrowId,
    refundTxId: r.refundTxId,
    refundError: r.refundError ? new Error(r.refundError) : undefined,
  };
}

function refundContextToSnapshot(ctx: RefundContext): {
  channelId: string;
  escrowId: string;
  refundTxId: string | undefined;
  refundError: string | undefined;
} {
  return {
    channelId: ctx.channelId,
    escrowId: ctx.escrowId,
    refundTxId: ctx.refundTxId,
    refundError: ctx.refundError?.message,
  };
}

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
  const signed = await verifyAuditEvent(receipt, expected.responderKey);
  return signed ? undefined : "signature does not verify";
}
