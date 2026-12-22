/**
 * Errors of the settlement extension. They extend `AAPError`, so code that
 * reads `.code`, `.message` or checks `instanceof AAPError` keeps working.
 */

import { AAPError } from "@agentagora/sdk";
import { SettlementErrorCodes, SettlementErrorNames } from "./constants.js";

export class PaymentRequiredError extends AAPError {
  constructor(message?: string, data?: Record<string, unknown>) {
    const code = SettlementErrorCodes.PaymentRequired;
    super(code, message ?? (SettlementErrorNames[code] as string), data);
    this.name = "PaymentRequiredError";
  }

  get requiredChannels(): string[] {
    const v = this.data?.required_channels;
    return Array.isArray(v) ? (v as string[]) : [];
  }
}

export class EscrowFailedError extends AAPError {
  constructor(message?: string, data?: Record<string, unknown>) {
    const code = SettlementErrorCodes.EscrowFailed;
    super(code, message ?? (SettlementErrorNames[code] as string), data);
    this.name = "EscrowFailedError";
  }
}

/**
 * `AAPError.fromRpc`, plus the two settlement codes: -32005 becomes a
 * `PaymentRequiredError` and -32006 an `EscrowFailedError`.
 */
export function settlementErrorFromRpc(rpc: {
  code: number;
  message: string;
  data?: Record<string, unknown>;
}): AAPError {
  if (rpc.code === SettlementErrorCodes.PaymentRequired) {
    return new PaymentRequiredError(rpc.message, rpc.data);
  }
  if (rpc.code === SettlementErrorCodes.EscrowFailed) {
    return new EscrowFailedError(rpc.message, rpc.data);
  }
  return AAPError.fromRpc(rpc);
}

/**
 * Wraps the original error of a paid call after the escrow was refunded,
 * or a refund was attempted.
 *
 *   - `cause`       — the error that triggered the refund (RPC error,
 *                     signature mismatch, transport failure, ...): the
 *                     error the call would have failed with unpaid.
 *   - `escrowId`    — the channel-issued escrow id.
 *   - `refundTxId`  — the channel's refund id when the refund succeeded;
 *                     undefined when it failed.
 *   - `refundError` — the error of a failed refund attempt.
 *
 * The cause's code and data are copied onto this error, so code that reads
 * `.code` sees the underlying failure.
 */
export class CallRefundedError extends AAPError {
  override readonly cause: Error;
  readonly escrowId: string;
  readonly channelId: string;
  readonly refundTxId: string | undefined;
  readonly refundError: Error | undefined;

  constructor(args: {
    cause: Error;
    escrowId: string;
    channelId: string;
    refundTxId?: string;
    refundError?: Error;
  }) {
    const innerCode = args.cause instanceof AAPError ? args.cause.code : -32099;
    const innerData = args.cause instanceof AAPError ? args.cause.data : undefined;
    super(innerCode, buildRefundedMessage(args), {
      ...(innerData ?? {}),
      escrow_id: args.escrowId,
      channel_id: args.channelId,
      ...(args.refundTxId !== undefined ? { refund_tx_id: args.refundTxId } : {}),
      ...(args.refundError !== undefined ? { refund_error: args.refundError.message } : {}),
      original_message: args.cause.message,
    });
    this.name = "CallRefundedError";
    this.cause = args.cause;
    this.escrowId = args.escrowId;
    this.channelId = args.channelId;
    this.refundTxId = args.refundTxId;
    this.refundError = args.refundError;
  }
}

function buildRefundedMessage(args: {
  cause: Error;
  refundTxId?: string;
  refundError?: Error;
}): string {
  const head = args.cause.message || "call failed";
  if (args.refundTxId !== undefined) {
    return `${head} [auto-refunded: ${args.refundTxId}]`;
  }
  if (args.refundError !== undefined) {
    return `${head} [auto-refund failed: ${args.refundError.message}]`;
  }
  return head;
}
