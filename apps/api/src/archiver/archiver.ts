import type { ArchiveMethod, LiveSample } from '@technician/api-contract';
import type { Db } from '../db.js';

/**
 * v0.16 archiver engine: decides which delivered samples of archived values are stored (monitor with deadband, or
 * scan with a period), rolls raw values up into hourly buckets and applies the retentions. Policies are cached per
 * machine (invalidate after a change); the last stored value per key is cached after its first lookup.
 */

export interface PvRow {
  id: string;
  machine_id: string;
  key: string;
  label: string;
  method: ArchiveMethod;
  period_ms: number;
  deadband: number;
  raw_days: number;
  rollup_days: number;
  paused: boolean;
  created_by_name: string;
  created_at: unknown;
}

interface Last {
  t: number;
  value: unknown;
  quality: string;
}

const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));
const POLICY_TTL_MS = 60_000;
/**
 * Rollups are recomputed from each value's last rolled-up hour, and at least this far back, so values delivered late
 * (gateway backlog after an outage of up to a day) are counted.
 */
const REROLL_MS = 24 * 3600_000;

/** Store this value? (pure) */
export function shouldStore(pv: Pick<PvRow, 'method' | 'period_ms' | 'deadband'>, last: Last | undefined, t: number, value: unknown, quality: string): boolean {
  if (!last) return true;
  if (t <= last.t) return false; // re-delivered or out of order
  if (quality !== last.quality) return true; // quality changes are always kept
  if (pv.method === 'scan') return t - last.t >= pv.period_ms;
  if (typeof value === 'number' && typeof last.value === 'number') {
    const d = Math.abs(value - last.value);
    return pv.deadband > 0 ? d > pv.deadband : d > 0;
  }
  return JSON.stringify(value) !== JSON.stringify(last.value);
}

export class Archiver {
  private readonly policies = new Map<string, { at: number; byKey: Map<string, PvRow> }>();
  private readonly last = new Map<string, Last | null>();
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: Db) {}

  start(log?: (msg: string, n: number) => void): void {
    if (this.timer) return;
    const run = () =>
      this.maintain()
        .then((r) => log?.('archive maintenance', r.rolled + r.deletedRaw + r.deletedRollups))
        .catch(() => undefined);
    this.timer = setInterval(run, 3600_000);
    this.timer.unref();
    void run();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  invalidate(machineId: string): void {
    this.policies.delete(machineId);
    for (const k of [...this.last.keys()]) if (k.startsWith(`${machineId}|`)) this.last.delete(k);
  }

  async policiesOf(machineId: string): Promise<Map<string, PvRow>> {
    const hit = this.policies.get(machineId);
    if (hit && Date.now() - hit.at < POLICY_TTL_MS) return hit.byKey;
    const { rows } = await this.db.query<PvRow>('SELECT * FROM archive_pvs WHERE machine_id = $1 ORDER BY created_at', [machineId]);
    const byKey = new Map(rows.map((r) => [r.key, { ...r, deadband: Number(r.deadband) }]));
    this.policies.set(machineId, { at: Date.now(), byKey });
    return byKey;
  }

  /** Keys the gateway must monitor for the archive (paused ones are left out). */
  async archivedKeys(machineId: string): Promise<string[]> {
    return [...(await this.policiesOf(machineId)).values()].filter((p) => !p.paused).map((p) => p.key);
  }

  private async lastOf(machineId: string, key: string): Promise<Last | undefined> {
    const ck = `${machineId}|${key}`;
    if (this.last.has(ck)) return this.last.get(ck) ?? undefined;
    const { rows } = await this.db.query<{ t: unknown; value: unknown; quality: string }>(
      'SELECT t, value, quality FROM archive_samples WHERE machine_id = $1 AND key = $2 ORDER BY t DESC LIMIT 1',
      [machineId, key],
    );
    const r = rows[0];
    const last = r ? { t: new Date(r.t instanceof Date ? r.t : String(r.t)).getTime(), value: json(r.value), quality: r.quality } : null;
    this.last.set(ck, last);
    return last ?? undefined;
  }

  /** Store the samples of archived values that pass their policy; returns how many rows were stored. */
  async ingest(machineId: string, samples: LiveSample[]): Promise<number> {
    const policies = await this.policiesOf(machineId);
    if (!policies.size) return 0;
    const mine = samples.filter((s) => policies.get(s.key) && !policies.get(s.key)!.paused);
    if (!mine.length) return 0;
    const time = (s: LiveSample) => Date.parse(s.sourceTime ?? s.serverTime);
    mine.sort((a, b) => time(a) - time(b) || a.seq - b.seq);
    const rows: { key: string; t: string; value: unknown; quality: string }[] = [];
    const lastNow = new Map<string, Last>();
    for (const s of mine) {
      const pv = policies.get(s.key)!;
      const t = time(s);
      if (!Number.isFinite(t)) continue;
      const last = lastNow.get(s.key) ?? (await this.lastOf(machineId, s.key));
      if (!shouldStore(pv, last, t, s.value, s.quality)) continue;
      rows.push({ key: s.key, t: new Date(t).toISOString(), value: s.value, quality: s.quality });
      lastNow.set(s.key, { t, value: s.value, quality: s.quality });
    }
    if (!rows.length) return 0;
    await this.db.query(
      `INSERT INTO archive_samples (machine_id, key, t, value, quality)
       SELECT $1, x.key, x.t, x.value, x.quality FROM jsonb_to_recordset($2::jsonb) AS x(key text, t timestamptz, value jsonb, quality text)`,
      [machineId, JSON.stringify(rows)],
    );
    for (const [k, v] of lastNow) this.last.set(`${machineId}|${k}`, v);
    return rows.length;
  }

  /** Hourly rollups of the last day (and anything older not rolled up yet), then both retentions. */
  async maintain(now = Date.now()): Promise<{ rolled: number; deletedRaw: number; deletedRollups: number }> {
    const since = new Date(now - REROLL_MS).toISOString();
    const { rows: rolled } = await this.db.query<{ n: string | number }>(
      `WITH pv AS (
         -- per value: from its last rolled-up hour (or the start), but at least the last day again
         SELECT p.machine_id, p.key, $1::timestamptz - make_interval(days => p.raw_days) AS expire_t,
           least(coalesce((SELECT max(r.bucket) FROM archive_rollups r WHERE r.machine_id = p.machine_id AND r.key = p.key), '-infinity'::timestamptz), $2::timestamptz) AS from_t
         FROM archive_pvs p WHERE p.rollup_days > 0
       ), late AS (
         -- hours older than that which never got a rollup (samples that arrived late, e.g. a gateway backlog after a
         -- long outage) and whose raw samples retention is about to delete: rolled up now, so nothing is lost
         SELECT DISTINCT s.machine_id, s.key, date_trunc('hour', s.t) AS bucket
         FROM archive_samples s
         JOIN pv ON pv.machine_id = s.machine_id AND pv.key = s.key
         WHERE s.t < least(pv.from_t, pv.expire_t)
           AND NOT EXISTS (SELECT 1 FROM archive_rollups r WHERE r.machine_id = s.machine_id AND r.key = s.key AND r.bucket = date_trunc('hour', s.t))
       ), src AS (
         SELECT s.machine_id, s.key, date_trunc('hour', s.t) AS bucket, s.t, s.value,
           CASE jsonb_typeof(s.value) WHEN 'boolean' THEN CASE WHEN s.value = 'true'::jsonb THEN 1 ELSE 0 END
             WHEN 'number' THEN (s.value #>> '{}')::float8 ELSE NULL END AS n
         FROM archive_samples s
         JOIN pv ON pv.machine_id = s.machine_id AND pv.key = s.key
         WHERE s.t < date_trunc('hour', $1::timestamptz)
           AND (s.t >= pv.from_t
             OR EXISTS (SELECT 1 FROM late l WHERE l.machine_id = s.machine_id AND l.key = s.key AND l.bucket = date_trunc('hour', s.t)))
       ), up AS (
         INSERT INTO archive_rollups (machine_id, key, bucket, n, mn, mx, mean, first, last)
         SELECT machine_id, key, bucket, count(*), min(n), max(n), avg(n), (array_agg(value ORDER BY t))[1], (array_agg(value ORDER BY t DESC))[1]
         FROM src GROUP BY machine_id, key, bucket
         ON CONFLICT (machine_id, key, bucket) DO UPDATE SET n = excluded.n, mn = excluded.mn, mx = excluded.mx, mean = excluded.mean, first = excluded.first, last = excluded.last
         RETURNING 1
       ) SELECT count(*) AS n FROM up`,
      [new Date(now).toISOString(), since],
    );
    const { rows: raw } = await this.db.query<{ n: string | number }>(
      `WITH d AS (
         DELETE FROM archive_samples s USING archive_pvs p
         WHERE p.machine_id = s.machine_id AND p.key = s.key AND s.t < $1::timestamptz - make_interval(days => p.raw_days)
         RETURNING 1
       ) SELECT count(*) AS n FROM d`,
      [new Date(now).toISOString()],
    );
    const { rows: ru } = await this.db.query<{ n: string | number }>(
      `WITH d AS (
         DELETE FROM archive_rollups r USING archive_pvs p
         WHERE p.machine_id = r.machine_id AND p.key = r.key AND r.bucket < $1::timestamptz - make_interval(days => p.rollup_days)
         RETURNING 1
       ) SELECT count(*) AS n FROM d`,
      [new Date(now).toISOString()],
    );
    if (Number(raw[0]?.n ?? 0) > 0) this.last.clear();
    return { rolled: Number(rolled[0]?.n ?? 0), deletedRaw: Number(raw[0]?.n ?? 0), deletedRollups: Number(ru[0]?.n ?? 0) };
  }
}
