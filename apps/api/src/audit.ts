import { createHash } from 'node:crypto';
import type { AuditEvent, AuditVerification } from '@technician/api-contract';
import type { Db } from './db.js';

/**
 * Append-only audit log with a SHA-256 hash chain:
 *   hash = sha256(prevHash + canonicalJson(event))
 * where event = { seq, at, userId, userName, action, objectType, objectId, summary, details }.
 * Appends are serialised with a transaction-scoped advisory lock, so seq has no gaps
 * and every event points at the one before it.
 */
export const GENESIS_HASH = '0'.repeat(64);
const CHAIN_LOCK = 7_428_301; // arbitrary constant key for pg_advisory_xact_lock

/** Who did it: a logged-in user, or a name only (failed login, seed script). */
export type AuditActor = { id?: string | null; displayName: string } | null | undefined;

/** JSON with object keys sorted and no whitespace; undefined object members are dropped. */
export function canonicalJson(v: unknown): string {
  if (v === undefined || v === null) return 'null';
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x)).join(',')}]`;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

interface ChainFields {
  seq: number;
  at: string;
  userId: string | null;
  userName: string;
  action: string;
  objectType: string;
  objectId: string | null;
  summary: string;
  details: unknown;
}

export function eventHash(prevHash: string, e: ChainFields): string {
  return createHash('sha256').update(prevHash + canonicalJson(e)).digest('hex');
}

/**
 * Append one audit event. Pass the transaction handle of the change when there is one:
 * the event is then committed (or rolled back) together with it.
 */
export async function audit(
  db: Db,
  actor: AuditActor,
  action: string,
  objectType: string,
  objectId: string | null | undefined,
  summary: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [CHAIN_LOCK]);
    const { rows } = await tx.query<{ seq: string | number; hash: string }>('SELECT seq, hash FROM audit_events ORDER BY seq DESC LIMIT 1');
    const prevHash = rows[0]?.hash ?? GENESIS_HASH;
    const e: ChainFields = {
      seq: rows[0] ? Number(rows[0].seq) + 1 : 1,
      at: new Date().toISOString(),
      userId: actor?.id ?? null,
      userName: (actor?.displayName ?? '-').slice(0, 200),
      action,
      objectType,
      objectId: objectId ?? null,
      summary: summary.slice(0, 1000),
      // Normalise through JSON so what is hashed equals what jsonb gives back.
      details: details === undefined ? null : JSON.parse(JSON.stringify(details)),
    };
    await tx.query(
      `INSERT INTO audit_events (seq, at, user_id, user_name, action, object_type, object_id, summary, details, prev_hash, hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)`,
      [e.seq, e.at, e.userId, e.userName, e.action, e.objectType, e.objectId, e.summary, e.details === null ? null : JSON.stringify(e.details), prevHash, eventHash(prevHash, e)],
    );
  });
}

interface AuditRow {
  seq: string | number;
  at: unknown;
  user_id: string | null;
  user_name: string;
  action: string;
  object_type: string;
  object_id: string | null;
  summary: string;
  details: unknown;
  prev_hash: string;
  hash: string;
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());
const parse = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null));

function toFields(r: AuditRow): ChainFields {
  return {
    seq: Number(r.seq),
    at: iso(r.at),
    userId: r.user_id,
    userName: r.user_name,
    action: r.action,
    objectType: r.object_type,
    objectId: r.object_id,
    summary: r.summary,
    details: parse(r.details),
  };
}

function toEvent(r: AuditRow): AuditEvent {
  return {
    seq: Number(r.seq),
    at: iso(r.at),
    userName: r.user_name,
    action: r.action,
    objectType: r.object_type,
    objectId: r.object_id ?? undefined,
    summary: r.summary,
    hash: r.hash,
    prevHash: r.prev_hash,
  };
}

export async function listAudit(db: Db, limit: number, before?: number): Promise<AuditEvent[]> {
  const { rows } = await db.query<AuditRow>(
    `SELECT * FROM audit_events ${before !== undefined ? 'WHERE seq < $2' : ''} ORDER BY seq DESC LIMIT $1`,
    before !== undefined ? [limit, before] : [limit],
  );
  return rows.map(toEvent);
}

/** Every event with its details, oldest first (for the export). */
export async function allAuditEvents(db: Db): Promise<(AuditEvent & { userId?: string; details: unknown })[]> {
  const { rows } = await db.query<AuditRow>('SELECT * FROM audit_events ORDER BY seq');
  return rows.map((r) => ({ ...toEvent(r), userId: r.user_id ?? undefined, details: parse(r.details) }));
}

/** Recompute the whole chain. brokenAt = first event whose seq, prevHash or hash does not match. */
export async function verifyAudit(db: Db): Promise<AuditVerification> {
  const { rows } = await db.query<AuditRow>('SELECT * FROM audit_events ORDER BY seq');
  let prev = GENESIS_HASH;
  let expectedSeq = 1;
  for (const r of rows) {
    const f = toFields(r);
    if (f.seq !== expectedSeq || r.prev_hash !== prev || eventHash(prev, f) !== r.hash) {
      return { ok: false, events: rows.length, brokenAt: f.seq, lastHash: rows[rows.length - 1]!.hash };
    }
    prev = r.hash;
    expectedSeq++;
  }
  return { ok: true, events: rows.length, lastHash: prev };
}
