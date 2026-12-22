/**
 * Storage for the registry's settlement module: dispute case files, the
 * refund ledger fed by the Stripe webhook, and owners' Stripe Connect
 * accounts. None of it is part of the AAP core registry; it exists only
 * when the settlement module is mounted (see ./index.ts).
 *
 * Tables: migrations 0004_disputes, 0005_stripe_accounts, 0006_refunds.
 */

export interface StripeAccountRecord {
  ownerId: string;
  stripeAccountId: string;
  detailsSubmitted: boolean;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export type DisputeReason = "non_delivery" | "wrong_output" | "fraud" | "other";

export interface DisputeRecord {
  disputeId: string;
  conversationId: string;
  /** Owner ID resolved from the bearer at file-time. */
  filedBy: string;
  /** AID the filer is acting on behalf of (must be owned by filedBy). */
  filerAid: string;
  respondentAid: string;
  reason: DisputeReason;
  narrative?: string;
  claimedRemedy?: string;
  state: "open" | "closed" | "resolved" | "rejected";
  filedAt: string;
  resolvedAt?: string;
  resolution?: string;
}

/**
 * Auto-refund ledger entry. Written by the Stripe webhook handler on
 * `charge.refunded` events for AAP-tagged charges. Read by the dispute
 * intake route to short-circuit the human-loop case ("paid call failed
 * → refund happened → if a dispute is filed it's already resolved").
 */
export interface RefundRecord {
  /** Stripe refund id (`re_…`); primary key. */
  refundId: string;
  /** AAP conversation id from the underlying charge metadata. */
  conversationId: string;
  /** Decimal-string amount (matches the SDK's escrow shape). */
  amount: string;
  /** ISO 4217. */
  currency: string;
  /** ISO 8601 — Stripe's `created` timestamp converted. */
  refundedAt: string;
  /** Stripe-reported reason, free-form ("requested_by_customer", etc.). */
  reason?: string;
}

export interface SettlementStorage {
  // Disputes
  /** Insert a fresh dispute. Caller pre-allocates the dispute_id. */
  createDispute(record: DisputeRecord): Promise<void>;
  /** Look up a dispute by its opaque ID. */
  getDispute(disputeId: string): Promise<DisputeRecord | undefined>;
  /**
   * Find every open dispute filed against the given conversation. Used
   * by the refund webhook to retroactively resolve disputes that were
   * filed before the refund landed.
   */
  getOpenDisputesByConversation(conversationId: string): Promise<DisputeRecord[]>;
  /** All disputes the AID filed (newest first). */
  listDisputesByFiler(filerAid: string): Promise<DisputeRecord[]>;
  /** All disputes filed against the AID (newest first). */
  listDisputesByRespondent(respondentAid: string): Promise<DisputeRecord[]>;
  /**
   * Mark a dispute as resolved. No-op if the dispute is already
   * resolved/closed/rejected — keeps webhook redelivery idempotent.
   */
  resolveDispute(disputeId: string, resolution: string, resolvedAt: string): Promise<void>;

  // Auto-refund ledger
  /** Idempotent insert by refund_id. Re-delivered webhooks are no-ops. */
  recordRefund(record: RefundRecord): Promise<void>;
  /** All refunds we know about for a conversation, newest first. */
  getRefundsByConversation(conversationId: string): Promise<RefundRecord[]>;

  // Stripe Connect accounts
  /** Insert or update the owner's Stripe Connect account record. */
  upsertStripeAccount(record: StripeAccountRecord): Promise<void>;
  /** Fetch by cloud owner ID. */
  getStripeAccountByOwner(ownerId: string): Promise<StripeAccountRecord | undefined>;
  /** Fetch by Stripe account ID (used by webhooks). */
  getStripeAccountByStripeId(stripeAccountId: string): Promise<StripeAccountRecord | undefined>;
}

/** In-memory settlement storage. Per-isolate; for tests and `wrangler dev`. */
export class InMemorySettlementStorage implements SettlementStorage {
  private readonly disputes = new Map<string, DisputeRecord>();
  private readonly stripeAccounts = new Map<string, StripeAccountRecord>();
  private readonly stripeAccountsByStripeId = new Map<string, StripeAccountRecord>();
  private readonly refunds = new Map<string, RefundRecord>();

  async createDispute(record: DisputeRecord): Promise<void> {
    if (this.disputes.has(record.disputeId)) {
      throw new Error(`dispute ${record.disputeId} already exists`);
    }
    this.disputes.set(record.disputeId, { ...record });
  }

  async getDispute(disputeId: string): Promise<DisputeRecord | undefined> {
    const rec = this.disputes.get(disputeId);
    return rec ? { ...rec } : undefined;
  }

  async getOpenDisputesByConversation(conversationId: string): Promise<DisputeRecord[]> {
    const out: DisputeRecord[] = [];
    for (const rec of this.disputes.values()) {
      if (rec.conversationId === conversationId && rec.state === "open") {
        out.push({ ...rec });
      }
    }
    return out;
  }

  async listDisputesByFiler(filerAid: string): Promise<DisputeRecord[]> {
    const out: DisputeRecord[] = [];
    for (const rec of this.disputes.values()) {
      if (rec.filerAid === filerAid) out.push({ ...rec });
    }
    out.sort((a, b) => b.filedAt.localeCompare(a.filedAt));
    return out;
  }

  async listDisputesByRespondent(respondentAid: string): Promise<DisputeRecord[]> {
    const out: DisputeRecord[] = [];
    for (const rec of this.disputes.values()) {
      if (rec.respondentAid === respondentAid) out.push({ ...rec });
    }
    out.sort((a, b) => b.filedAt.localeCompare(a.filedAt));
    return out;
  }

  async resolveDispute(disputeId: string, resolution: string, resolvedAt: string): Promise<void> {
    const rec = this.disputes.get(disputeId);
    if (!rec) return;
    if (rec.state !== "open") return;
    this.disputes.set(disputeId, {
      ...rec,
      state: "resolved",
      resolution,
      resolvedAt,
    });
  }

  async recordRefund(record: RefundRecord): Promise<void> {
    if (this.refunds.has(record.refundId)) return;
    this.refunds.set(record.refundId, { ...record });
  }

  async getRefundsByConversation(conversationId: string): Promise<RefundRecord[]> {
    const out: RefundRecord[] = [];
    for (const rec of this.refunds.values()) {
      if (rec.conversationId === conversationId) out.push({ ...rec });
    }
    out.sort((a, b) => b.refundedAt.localeCompare(a.refundedAt));
    return out;
  }

  async upsertStripeAccount(record: StripeAccountRecord): Promise<void> {
    const copy = { ...record };
    this.stripeAccounts.set(record.ownerId, copy);
    this.stripeAccountsByStripeId.set(record.stripeAccountId, copy);
  }

  async getStripeAccountByOwner(ownerId: string): Promise<StripeAccountRecord | undefined> {
    const rec = this.stripeAccounts.get(ownerId);
    return rec ? { ...rec } : undefined;
  }

  async getStripeAccountByStripeId(
    stripeAccountId: string,
  ): Promise<StripeAccountRecord | undefined> {
    const rec = this.stripeAccountsByStripeId.get(stripeAccountId);
    return rec ? { ...rec } : undefined;
  }

  /** Test helper: drop all records. */
  clear(): void {
    this.disputes.clear();
    this.stripeAccounts.clear();
    this.stripeAccountsByStripeId.clear();
    this.refunds.clear();
  }
}
