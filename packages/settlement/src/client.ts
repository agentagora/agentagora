/**
 * Paid calls: escrow before the request, capture after a verified result,
 * refund after anything else.
 *
 * `escrow()` is the `CallExtension` that does it. `SettlementClient` wraps
 * an `AgentAgoraClient`, picks the channel, and turns a refunded failure
 * into a `CallRefundedError`. See `docs/AAP-ext-settlement.md` §4.
 */

import {
  type AgentAgoraClient,
  type CallContext,
  type CallExtension,
  type CallOptions,
  type ConversationSnapshot,
  ConversationStatuses,
} from "@agentagora/sdk";
import type { MandatesBlock } from "./ap2-schemas.js";
import { carryMandates, mandateHashes } from "./ap2.js";
import type { EscrowHandle, SettlementChannel } from "./channel.js";
import { SettlementEventTypes } from "./constants.js";
import { CallRefundedError, settlementErrorFromRpc } from "./errors.js";

export interface PayOptions {
  /** Decimal string, e.g. "0.50". */
  amount: string;
  /** ISO 4217, e.g. "USD". */
  currency: string;
  /** Channel id, e.g. "stripe-fiat". Defaults to the first configured channel. */
  channel?: string;
}

/** What happened to the money of one paid call. */
export interface PaymentRecord {
  readonly channelId: string;
  readonly amount: string;
  readonly currency: string;
  /** Set once the channel funded the escrow. */
  readonly escrowId: string | undefined;
  /** Set when the escrow was captured. */
  readonly captureTxId: string | undefined;
  /** Set when a refund was issued or attempted. */
  readonly refund:
    | { readonly refundTxId: string | undefined; readonly refundError: string | undefined }
    | undefined;
}

export interface EscrowExtension extends CallExtension {
  /** The state of the escrow so far. */
  readonly payment: PaymentRecord;
}

/**
 * Hold `pay.amount` on `channel` for one call.
 *
 * - Before the request: `channel.escrow()`, then `aap.escrow.funded`.
 * - After a verified result: `channel.capture()`, then
 *   `aap.escrow.captured`; the conversation status becomes `settled`.
 * - After a verified refusal, or when the call fails without a verified
 *   outcome: `channel.refund()`, then `aap.escrow.refunded`. When the call
 *   throws, the error becomes a `CallRefundedError`.
 *
 * A failed capture counts as a failed call, so the escrow is refunded.
 * A failed refund is recorded in the event and the error; it never hides
 * the error of the call.
 *
 * One extension holds one escrow: create a new one for every call. Put it
 * after the call's other extensions, so that it settles last: an extension
 * that fails after the capture would leave a captured call reported as
 * cancelled.
 */
export function escrow(
  channel: SettlementChannel,
  pay: { amount: string; currency: string },
  options: { paymentMandateHash?: string } = {},
): EscrowExtension {
  let handle: EscrowHandle | undefined;
  let settled = false;
  // The one call this extension belongs to, claimed before any await so two
  // calls cannot both pass the check. Hooks for any other call do nothing.
  let owner: string | undefined;
  const mine = (ctx: CallContext) => owner !== undefined && ctx.conversationId === owner;
  let captureTxId: string | undefined;
  let refund: PaymentRecord["refund"];

  const refundNow = async (ctx: CallContext, funded: EscrowHandle) => {
    settled = true;
    let refundTxId: string | undefined;
    let refundError: Error | undefined;
    try {
      refundTxId = await channel.refund(funded);
    } catch (err) {
      refundError = err instanceof Error ? err : new Error(String(err));
      console.error(
        "[settlement] auto-refund failed",
        { channelId: channel.id, escrowId: funded.escrowId },
        refundError,
      );
    }
    refund = { refundTxId, refundError: refundError?.message };
    await ctx.record(SettlementEventTypes.EscrowRefunded, {
      channelId: channel.id,
      escrowId: funded.escrowId,
      ...(refundTxId !== undefined ? { refundTxId } : {}),
      ...(refundError !== undefined ? { refundError: refundError.message } : {}),
    });
    return { refundTxId, refundError };
  };

  return {
    get payment(): PaymentRecord {
      return {
        channelId: channel.id,
        amount: pay.amount,
        currency: pay.currency,
        escrowId: handle?.escrowId,
        captureTxId,
        refund,
      };
    },

    async beforeSend(ctx) {
      if (owner !== undefined) {
        throw new Error(
          "escrow(): this extension was already used for a call; create one per call",
        );
      }
      owner = ctx.conversationId;
      handle = await channel.escrow({
        payerAid: ctx.initiator,
        payeeAid: ctx.responder,
        amount: pay.amount,
        currency: pay.currency,
        conversationId: ctx.conversationId,
      });
      await ctx.record(SettlementEventTypes.EscrowFunded, {
        channelId: channel.id,
        escrowId: handle.escrowId,
        amount: pay.amount,
        currency: pay.currency,
        ...(options.paymentMandateHash ? { payment_mandate_hash: options.paymentMandateHash } : {}),
      });
    },

    async afterOutcome(ctx, outcome) {
      if (!mine(ctx) || !handle || settled) return undefined;
      if (!outcome.ok) {
        await refundNow(ctx, handle);
        return undefined;
      }
      captureTxId = await channel.capture(handle);
      settled = true;
      await ctx.record(SettlementEventTypes.EscrowCaptured, {
        channelId: channel.id,
        escrowId: handle.escrowId,
        captureTxId,
      });
      return { status: ConversationStatuses.Settled };
    },

    async onAbort(ctx, error) {
      if (!mine(ctx) || !handle || settled) return undefined;
      const funded = handle;
      let result: { refundTxId?: string; refundError?: Error } = {};
      try {
        result = await refundNow(ctx, funded);
      } catch {
        // Recording the refund failed; the refund itself has been attempted.
      }
      return new CallRefundedError({
        cause: error instanceof Error ? error : new Error(String(error)),
        escrowId: funded.escrowId,
        channelId: channel.id,
        refundTxId: result.refundTxId,
        refundError: result.refundError,
      });
    },
  };
}

export interface SettlementClientOptions {
  /** Channels available to paid calls. The first is the default. */
  channels: readonly SettlementChannel[];
}

export interface SettlementCallOptions extends CallOptions {
  /** Pay for this call through escrow. */
  pay?: PayOptions;
  /** AP2 mandates to carry in `params.mandates` (see `carryMandates`). */
  mandates?: MandatesBlock;
}

export interface PaidConversationSnapshot extends ConversationSnapshot {
  /** Present when the call was paid. */
  readonly payment?: PaymentRecord;
}

/**
 * An `AgentAgoraClient` that can pay for calls. Calls without `pay` or
 * `mandates` behave exactly as on the wrapped client.
 */
export class SettlementClient {
  constructor(
    readonly client: AgentAgoraClient,
    private readonly options: SettlementClientOptions,
  ) {}

  /**
   * Like `AgentAgoraClient.callRich`. With `pay`, the snapshot carries
   * `payment`, and a call that throws after the escrow was funded throws a
   * `CallRefundedError`.
   */
  async callRich(
    aid: string,
    capabilityName: string,
    input: Record<string, unknown> = {},
    options: SettlementCallOptions = {},
  ): Promise<PaidConversationSnapshot> {
    const { pay, mandates, extensions = [], ...rest } = options;
    let held: EscrowExtension | undefined;
    if (pay) {
      const channel = this.pickChannel(pay.channel);
      const paymentMandateHash = mandateHashes(mandates).payment_mandate_hash;
      held = escrow(channel, pay, paymentMandateHash ? { paymentMandateHash } : {});
    }
    // Mandates first, so their digests are in the opened event. The escrow
    // last, so it captures only after every other extension accepted the
    // outcome.
    const snapshot = await this.client.callRich(aid, capabilityName, input, {
      ...rest,
      extensions: [
        ...(mandates ? [carryMandates(mandates)] : []),
        ...extensions,
        ...(held ? [held] : []),
      ],
    });
    return held ? { ...snapshot, payment: held.payment } : snapshot;
  }

  /**
   * Like `AgentAgoraClient.call`. A verified refusal throws the error for its
   * code (`PaymentRequiredError` for -32005, `EscrowFailedError` for -32006);
   * a verified refusal of a paid call throws it wrapped in a
   * `CallRefundedError`. A refusal without a receipt is thrown by the core
   * client as an `AAPError` with the responder's code.
   */
  async call<T = unknown>(
    aid: string,
    capabilityName: string,
    input: Record<string, unknown> = {},
    options: SettlementCallOptions = {},
  ): Promise<T> {
    const snapshot = await this.callRich(aid, capabilityName, input, options);
    if (!snapshot.error) return snapshot.result as T;
    const failure = settlementErrorFromRpc(snapshot.error);
    failure.conversationId = snapshot.id;
    const payment = snapshot.payment;
    if (payment?.refund && payment.escrowId !== undefined) {
      const refunded = new CallRefundedError({
        cause: failure,
        escrowId: payment.escrowId,
        channelId: payment.channelId,
        refundTxId: payment.refund.refundTxId,
        refundError:
          payment.refund.refundError !== undefined
            ? new Error(payment.refund.refundError)
            : undefined,
      });
      refunded.conversationId = snapshot.id;
      throw refunded;
    }
    throw failure;
  }

  private pickChannel(wanted: string | undefined): SettlementChannel {
    const channel = wanted
      ? this.options.channels.find((c) => c.id === wanted)
      : this.options.channels[0];
    if (!channel) {
      throw new Error(
        `SettlementClient: pay is set but no settlement channel is configured${
          wanted ? ` with id ${JSON.stringify(wanted)}` : ""
        }`,
      );
    }
    return channel;
  }
}
