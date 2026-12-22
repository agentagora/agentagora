/**
 * D1-backed settlement storage. Tables: migrations 0004_disputes,
 * 0005_stripe_accounts and 0006_refunds, applied with the rest of the
 * registry's migrations whether or not the module is mounted.
 */

import type {
  DisputeReason,
  DisputeRecord,
  RefundRecord,
  SettlementStorage,
  StripeAccountRecord,
} from "./storage.js";

export class D1SettlementStorage implements SettlementStorage {
  constructor(private readonly db: D1Database) {}

  async createDispute(record: DisputeRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO disputes
           (dispute_id, conversation_id, filed_by, filer_aid, respondent_aid,
            reason, narrative, claimed_remedy, state, filed_at,
            resolved_at, resolution)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        record.disputeId,
        record.conversationId,
        record.filedBy,
        record.filerAid,
        record.respondentAid,
        record.reason,
        record.narrative ?? null,
        record.claimedRemedy ?? null,
        record.state,
        record.filedAt,
        record.resolvedAt ?? null,
        record.resolution ?? null,
      )
      .run();
  }

  async getDispute(disputeId: string): Promise<DisputeRecord | undefined> {
    const row = await this.db
      .prepare(
        `SELECT dispute_id, conversation_id, filed_by, filer_aid, respondent_aid,
                reason, narrative, claimed_remedy, state, filed_at,
                resolved_at, resolution
         FROM disputes WHERE dispute_id = ?`,
      )
      .bind(disputeId)
      .first<DisputeRow>();
    return row ? rowToDispute(row) : undefined;
  }

  async getOpenDisputesByConversation(conversationId: string): Promise<DisputeRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT dispute_id, conversation_id, filed_by, filer_aid, respondent_aid,
                reason, narrative, claimed_remedy, state, filed_at,
                resolved_at, resolution
         FROM disputes
         WHERE conversation_id = ? AND state = 'open'
         ORDER BY filed_at ASC`,
      )
      .bind(conversationId)
      .all<DisputeRow>();
    return results.map(rowToDispute);
  }

  async listDisputesByFiler(filerAid: string): Promise<DisputeRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT dispute_id, conversation_id, filed_by, filer_aid, respondent_aid,
                reason, narrative, claimed_remedy, state, filed_at,
                resolved_at, resolution
         FROM disputes
         WHERE filer_aid = ?
         ORDER BY filed_at DESC`,
      )
      .bind(filerAid)
      .all<DisputeRow>();
    return results.map(rowToDispute);
  }

  async listDisputesByRespondent(respondentAid: string): Promise<DisputeRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT dispute_id, conversation_id, filed_by, filer_aid, respondent_aid,
                reason, narrative, claimed_remedy, state, filed_at,
                resolved_at, resolution
         FROM disputes
         WHERE respondent_aid = ?
         ORDER BY filed_at DESC`,
      )
      .bind(respondentAid)
      .all<DisputeRow>();
    return results.map(rowToDispute);
  }

  async resolveDispute(disputeId: string, resolution: string, resolvedAt: string): Promise<void> {
    // Bound by `state = 'open'` so re-deliveries / late refunds don't
    // overwrite a closed/rejected case file.
    await this.db
      .prepare(
        `UPDATE disputes
         SET state = 'resolved', resolution = ?, resolved_at = ?
         WHERE dispute_id = ? AND state = 'open'`,
      )
      .bind(resolution, resolvedAt, disputeId)
      .run();
  }

  async recordRefund(record: RefundRecord): Promise<void> {
    // INSERT OR IGNORE makes Stripe webhook redelivery a no-op.
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO refunds
           (refund_id, conversation_id, amount, currency, refunded_at, reason)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        record.refundId,
        record.conversationId,
        record.amount,
        record.currency,
        record.refundedAt,
        record.reason ?? null,
      )
      .run();
  }

  async getRefundsByConversation(conversationId: string): Promise<RefundRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT refund_id, conversation_id, amount, currency, refunded_at, reason
         FROM refunds WHERE conversation_id = ?
         ORDER BY refunded_at DESC`,
      )
      .bind(conversationId)
      .all<RefundRow>();
    return results.map(rowToRefund);
  }

  async upsertStripeAccount(record: StripeAccountRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO stripe_accounts
           (owner_id, stripe_account_id, details_submitted, charges_enabled,
            payouts_enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_id) DO UPDATE SET
           stripe_account_id = excluded.stripe_account_id,
           details_submitted = excluded.details_submitted,
           charges_enabled   = excluded.charges_enabled,
           payouts_enabled   = excluded.payouts_enabled,
           updated_at        = excluded.updated_at`,
      )
      .bind(
        record.ownerId,
        record.stripeAccountId,
        record.detailsSubmitted ? 1 : 0,
        record.chargesEnabled ? 1 : 0,
        record.payoutsEnabled ? 1 : 0,
        record.createdAt,
        record.updatedAt,
      )
      .run();
  }

  async getStripeAccountByOwner(ownerId: string): Promise<StripeAccountRecord | undefined> {
    const row = await this.db
      .prepare(`SELECT ${STRIPE_COLS} FROM stripe_accounts WHERE owner_id = ?`)
      .bind(ownerId)
      .first<StripeAccountRow>();
    return row ? rowToStripeAccount(row) : undefined;
  }

  async getStripeAccountByStripeId(
    stripeAccountId: string,
  ): Promise<StripeAccountRecord | undefined> {
    const row = await this.db
      .prepare(`SELECT ${STRIPE_COLS} FROM stripe_accounts WHERE stripe_account_id = ?`)
      .bind(stripeAccountId)
      .first<StripeAccountRow>();
    return row ? rowToStripeAccount(row) : undefined;
  }
}

const STRIPE_COLS =
  "owner_id, stripe_account_id, details_submitted, charges_enabled, payouts_enabled, created_at, updated_at";

interface StripeAccountRow {
  owner_id: string;
  stripe_account_id: string;
  details_submitted: number;
  charges_enabled: number;
  payouts_enabled: number;
  created_at: string;
  updated_at: string;
}

function rowToStripeAccount(row: StripeAccountRow): StripeAccountRecord {
  return {
    ownerId: row.owner_id,
    stripeAccountId: row.stripe_account_id,
    detailsSubmitted: row.details_submitted === 1,
    chargesEnabled: row.charges_enabled === 1,
    payoutsEnabled: row.payouts_enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface DisputeRow {
  dispute_id: string;
  conversation_id: string;
  filed_by: string;
  filer_aid: string;
  respondent_aid: string;
  reason: string;
  narrative: string | null;
  claimed_remedy: string | null;
  state: string;
  filed_at: string;
  resolved_at: string | null;
  resolution: string | null;
}

function rowToDispute(row: DisputeRow): DisputeRecord {
  const out: DisputeRecord = {
    disputeId: row.dispute_id,
    conversationId: row.conversation_id,
    filedBy: row.filed_by,
    filerAid: row.filer_aid,
    respondentAid: row.respondent_aid,
    reason: row.reason as DisputeReason,
    state: row.state as DisputeRecord["state"],
    filedAt: row.filed_at,
  };
  if (row.narrative !== null) out.narrative = row.narrative;
  if (row.claimed_remedy !== null) out.claimedRemedy = row.claimed_remedy;
  if (row.resolved_at !== null) out.resolvedAt = row.resolved_at;
  if (row.resolution !== null) out.resolution = row.resolution;
  return out;
}

interface RefundRow {
  refund_id: string;
  conversation_id: string;
  amount: string;
  currency: string;
  refunded_at: string;
  reason: string | null;
}

function rowToRefund(row: RefundRow): RefundRecord {
  const out: RefundRecord = {
    refundId: row.refund_id,
    conversationId: row.conversation_id,
    amount: row.amount,
    currency: row.currency,
    refundedAt: row.refunded_at,
  };
  if (row.reason !== null) out.reason = row.reason;
  return out;
}
