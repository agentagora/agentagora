/**
 * D1-backed implementation of the Storage interface.
 *
 * Schema lives in ../migrations/0001_init.sql. Capability and accepts
 * filters use SQLite's json1 functions against the manifest column —
 * acceptable for v0 registry scale, promotable to a side table later.
 */

import type { AuditEvent, Manifest } from "@agentagora/protocol";
import type {
  AgentRecord,
  ConversationSummary,
  OauthSessionRecord,
  SearchFilter,
  Storage,
} from "./storage.js";

interface AgentRow {
  manifest: string;
  identity_jwt: string;
  published_at: string;
  published_by: string;
  pubkey: string;
  signed_manifest: string | null;
  manifest_signature: string | null;
}

const SELECT_COLS =
  "manifest, identity_jwt, published_at, published_by, pubkey, signed_manifest, manifest_signature";

export class D1Storage implements Storage {
  constructor(private readonly db: D1Database) {}

  async getAgent(aid: string): Promise<AgentRecord | undefined> {
    const row = await this.db
      .prepare(`SELECT ${SELECT_COLS} FROM agents WHERE aid = ?`)
      .bind(aid)
      .first<AgentRow>();
    return row ? rowToRecord(row) : undefined;
  }

  async putAgent(record: AgentRecord): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO agents (aid, manifest, identity_jwt, published_at, published_by, pubkey,
                             signed_manifest, manifest_signature)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(aid) DO UPDATE SET
           manifest           = excluded.manifest,
           identity_jwt       = excluded.identity_jwt,
           published_at       = excluded.published_at,
           published_by       = excluded.published_by,
           pubkey             = excluded.pubkey,
           signed_manifest    = excluded.signed_manifest,
           manifest_signature = excluded.manifest_signature`,
      )
      .bind(
        record.manifest.aid,
        JSON.stringify(record.manifest),
        record.identityJwt,
        record.publishedAt,
        record.publishedBy,
        record.pubkey,
        record.signedManifest ?? null,
        record.manifestSignature ?? null,
      )
      .run();
  }

  async listAgents(): Promise<AgentRecord[]> {
    const { results } = await this.db
      .prepare(`SELECT ${SELECT_COLS} FROM agents ORDER BY published_at DESC`)
      .all<AgentRow>();
    return results.map(rowToRecord);
  }

  async listAgentsByOwner(ownerId: string): Promise<AgentRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${SELECT_COLS} FROM agents
         WHERE published_by = ?
         ORDER BY published_at DESC`,
      )
      .bind(ownerId)
      .all<AgentRow>();
    return results.map(rowToRecord);
  }

  async searchAgents(filter: SearchFilter): Promise<AgentRecord[]> {
    const wheres: string[] = [];
    const binds: unknown[] = [];

    if (filter.capability) {
      wheres.push(
        `EXISTS (
          SELECT 1 FROM json_each(manifest, '$.capabilities') c
          WHERE json_extract(c.value, '$.name') = ?
        )`,
      );
      binds.push(filter.capability);
    }

    if (filter.accepts) {
      wheres.push(
        `EXISTS (
          SELECT 1 FROM json_each(manifest, '$.capabilities') c,
                       json_each(c.value, '$.accepts') a
          WHERE json_type(c.value, '$.accepts') = 'array' AND a.value = ?
        )`,
      );
      binds.push(filter.accepts);
    }

    if (filter.q) {
      wheres.push(
        `(LOWER(aid) LIKE ? OR LOWER(COALESCE(json_extract(manifest, '$.description'), '')) LIKE ?)`,
      );
      const like = `%${filter.q.toLowerCase()}%`;
      binds.push(like, like);
    }

    const where = wheres.length ? `WHERE ${wheres.join(" AND ")}` : "";
    const stmt = this.db.prepare(
      `SELECT ${SELECT_COLS} FROM agents ${where} ORDER BY published_at DESC`,
    );
    const bound = binds.length ? stmt.bind(...binds) : stmt;
    const { results } = await bound.all<AgentRow>();
    return results.map(rowToRecord);
  }

  async ingestAuditEvent(event: AuditEvent, ingestedAt: string): Promise<void> {
    // Idempotent insert — duplicate event_id is silently dropped so
    // retry-on-network-blip doesn't poison the chain.
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO audit_events
           (event_id, conversation_id, actor_aid, timestamp,
            previous_event_hash, event_json, ingested_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        event.event_id,
        event.conversation_id,
        event.actor_aid,
        event.timestamp,
        event.previous_event_hash,
        JSON.stringify(event),
        ingestedAt,
      )
      .run();
  }

  async hasAuditEvent(eventId: string): Promise<boolean> {
    const row = await this.db
      .prepare("SELECT 1 AS hit FROM audit_events WHERE event_id = ?")
      .bind(eventId)
      .first<{ hit: number }>();
    return row !== null;
  }

  async getLatestAuditEvent(
    conversationId: string,
    actorAid: string,
  ): Promise<AuditEvent | undefined> {
    // Per-actor chain: initiator and responder each maintain their own
    // hash chain for the same conversation (see Storage docs).
    const row = await this.db
      .prepare(
        `SELECT event_json FROM audit_events
         WHERE conversation_id = ? AND actor_aid = ?
         ORDER BY timestamp DESC LIMIT 1`,
      )
      .bind(conversationId, actorAid)
      .first<{ event_json: string }>();
    return row ? (JSON.parse(row.event_json) as AuditEvent) : undefined;
  }

  async getConversationEvents(conversationId: string): Promise<AuditEvent[]> {
    const { results } = await this.db
      .prepare(
        `SELECT event_json FROM audit_events
         WHERE conversation_id = ?
         ORDER BY timestamp ASC`,
      )
      .bind(conversationId)
      .all<{ event_json: string }>();
    return results.map((r) => JSON.parse(r.event_json) as AuditEvent);
  }

  async listFeedbackForAgent(subjectAid: string): Promise<AuditEvent[]> {
    // json_extract scan — fine at M7-lite (closed alpha) volumes; add a
    // generated/indexed `type` column when feedback reads get hot.
    const rows = await this.db
      .prepare(
        `SELECT event_json FROM audit_events
         WHERE json_extract(event_json, '$.type') = 'aap.feedback.recorded'
           AND json_extract(event_json, '$.data.subject_aid') = ?
         ORDER BY timestamp DESC LIMIT 200`,
      )
      .bind(subjectAid)
      .all<{ event_json: string }>();
    return (rows.results ?? []).map((r) => JSON.parse(r.event_json) as AuditEvent);
  }

  async listConversationsByActor(actorAid: string): Promise<ConversationSummary[]> {
    // Closed-alpha approximation: pull every event the actor signed,
    // group + roll up in app code. Cheaper than the equivalent SQL
    // (correlated subqueries don't index well in SQLite/D1) and at v0
    // scale (≤ a few thousand events / actor) the wire cost is fine.
    // Promote to a server-side aggregate or materialized view if this
    // ever shows up in profiling.
    const { results } = await this.db
      .prepare(
        `SELECT conversation_id,
                json_extract(event_json, '$.type') AS type,
                timestamp
         FROM audit_events
         WHERE actor_aid = ?
         ORDER BY timestamp ASC`,
      )
      .bind(actorAid)
      .all<{ conversation_id: string; type: string; timestamp: string }>();

    const groups = new Map<
      string,
      { firstSeenAt: string; lastSeenAt: string; eventCount: number; latestType: string }
    >();
    for (const row of results) {
      const existing = groups.get(row.conversation_id);
      if (!existing) {
        groups.set(row.conversation_id, {
          firstSeenAt: row.timestamp,
          lastSeenAt: row.timestamp,
          eventCount: 1,
          latestType: row.type,
        });
        continue;
      }
      existing.eventCount++;
      // Rows arrive ASC by timestamp, so the last write wins for
      // last-seen / latest-type.
      existing.lastSeenAt = row.timestamp;
      existing.latestType = row.type;
    }
    const out: ConversationSummary[] = [];
    for (const [conversationId, g] of groups) {
      out.push({
        conversationId,
        firstSeenAt: g.firstSeenAt,
        lastSeenAt: g.lastSeenAt,
        eventCount: g.eventCount,
        latestEventType: g.latestType,
      });
    }
    out.sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
    return out;
  }

  async createOauthSession(record: OauthSessionRecord): Promise<void> {
    // INSERT OR IGNORE makes a (statistically impossible) bearer
    // collision a no-op rather than a 500 to the dashboard.
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO oauth_sessions
           (bearer, owner_id, provider, provider_uid, email, issued_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        record.bearer,
        record.ownerId,
        record.provider,
        record.providerUid,
        record.email ?? null,
        record.issuedAt,
        record.expiresAt,
      )
      .run();
  }

  async getOauthSession(bearer: string): Promise<OauthSessionRecord | undefined> {
    const row = await this.db
      .prepare(
        `SELECT bearer, owner_id, provider, provider_uid, email, issued_at, expires_at
         FROM oauth_sessions
         WHERE bearer = ? AND expires_at > ?`,
      )
      .bind(bearer, new Date().toISOString())
      .first<OauthSessionRow>();
    return row ? rowToOauthSession(row) : undefined;
  }

  async deleteExpiredOauthSessions(now: string): Promise<number> {
    const result = await this.db
      .prepare("DELETE FROM oauth_sessions WHERE expires_at <= ?")
      .bind(now)
      .run();
    // D1's RunResult.meta.changes is the row-count when available;
    // tests under the node:sqlite shim return undefined — just report
    // 0 in that case rather than throwing.
    const meta = (result as { meta?: { changes?: number } }).meta;
    return typeof meta?.changes === "number" ? meta.changes : 0;
  }
}

function rowToRecord(row: AgentRow): AgentRecord {
  const record: AgentRecord = {
    manifest: JSON.parse(row.manifest) as Manifest,
    identityJwt: row.identity_jwt,
    publishedAt: row.published_at,
    publishedBy: row.published_by,
    pubkey: row.pubkey,
  };
  if (row.signed_manifest && row.manifest_signature) {
    record.signedManifest = row.signed_manifest;
    record.manifestSignature = row.manifest_signature;
  }
  return record;
}

interface OauthSessionRow {
  bearer: string;
  owner_id: string;
  provider: string;
  provider_uid: string;
  email: string | null;
  issued_at: string;
  expires_at: string;
}

function rowToOauthSession(row: OauthSessionRow): OauthSessionRecord {
  const out: OauthSessionRecord = {
    bearer: row.bearer,
    ownerId: row.owner_id,
    provider: row.provider as OauthSessionRecord["provider"],
    providerUid: row.provider_uid,
    issuedAt: row.issued_at,
    expiresAt: row.expires_at,
  };
  if (row.email !== null) out.email = row.email;
  return out;
}
