/**
 * The `SettlementChannel` contract: hold funds for one call, then capture
 * or refund them. Channel ids are listed in `SettlementChannels`
 * (`constants.ts`). Implementations live in `channels/`.
 *
 * Adding a channel is additive: implement this interface and pass the
 * instance to `SettlementClient`.
 */

export type EscrowState = "funded" | "captured" | "refunded" | "frozen";

export interface EscrowHandle {
  readonly channelId: string;
  readonly escrowId: string;
  readonly payerAid: string;
  readonly payeeAid: string;
  readonly amount: string; // decimal string
  readonly currency: string;
  readonly conversationId: string;
  readonly metadata?: Record<string, unknown>;
}

export interface EscrowStatus {
  readonly state: EscrowState;
  readonly amount: string;
  readonly currency: string;
  readonly lastEventAt: string; // ISO 8601
}

export interface SettlementChannel {
  readonly id: string;
  escrow(args: {
    payerAid: string;
    payeeAid: string;
    amount: string;
    currency: string;
    conversationId: string;
  }): Promise<EscrowHandle>;
  capture(escrow: EscrowHandle, split?: Record<string, string>): Promise<string>;
  refund(escrow: EscrowHandle, amount?: string): Promise<string>;
  status(escrow: EscrowHandle): Promise<EscrowStatus>;
}
