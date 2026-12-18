import type { ArchiveSeries } from '@technician/api-contract';
import type { Db } from '../db.js';

/**
 * v0.16 archive retrieval with post-processing (see ArchiveSeries in the contract):
 *   raw | mean_<s> | min_<s> | max_<s> | first_<s> | last_<s> | count_<s> | optimized_<n>
 * The last value before `from` is returned at `from`; where the raw values have expired, hourly rollups fill in.
 */

export type Process = { op: 'raw' } | { op: 'mean' | 'min' | 'max' | 'first' | 'last' | 'count'; seconds: number } | { op: 'optimized'; n: number };

export const RAW_LIMIT = 100_000;
const MAX_BINS = 100_000;

export function parseProcess(raw: string | undefined): Process {
  const s = (raw ?? 'optimized_1000').trim();
  if (s === 'raw') return { op: 'raw' };
  const m = /^(mean|min|max|first|last|count|optimized)_(\d{1,9})$/.exec(s);
  if (!m) throw new Error('process must be raw, mean_<s>, min_<s>, max_<s>, first_<s>, last_<s>, count_<s> or optimized_<n>');
  const n = Number(m[2]);
  if (m[1] === 'optimized') {
    if (n < 10 || n > 20_000) throw new Error('optimized_<n>: n from 10 to 20000');
    return { op: 'optimized', n };
  }
  if (n < 1) throw new Error('bin size must be at least 1 second');
  return { op: m[1] as 'mean', seconds: n };
}

export const processName = (p: Process) => (p.op === 'raw' ? 'raw' : p.op === 'optimized' ? `optimized_${p.n}` : `${p.op}_${p.seconds}`);

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());
const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

export function pointValue(v: unknown): number | boolean | null {
  if (typeof v === 'boolean' || v === null) return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return null;
}

type Point = ArchiveSeries['points'][number];

const NUM = `CASE jsonb_typeof(value) WHEN 'boolean' THEN CASE WHEN value = 'true'::jsonb THEN 1 ELSE 0 END
  WHEN 'number' THEN (value #>> '{}')::float8 ELSE NULL END`;

async function rawPoints(db: Db, machineId: string, key: string, from: string, to: string): Promise<{ points: Point[]; truncated: boolean }> {
  const { rows } = await db.query<{ t: unknown; value: unknown; quality: string }>(
    'SELECT t, value, quality FROM archive_samples WHERE machine_id = $1 AND key = $2 AND t >= $3 AND t <= $4 ORDER BY t LIMIT $5',
    [machineId, key, from, to, RAW_LIMIT + 1],
  );
  const truncated = rows.length > RAW_LIMIT;
  return {
    truncated,
    points: rows.slice(0, RAW_LIMIT).map((r) => {
      const p: Point = { t: iso(r.t), v: pointValue(json(r.value)), source: 'raw' };
      if (!r.quality.startsWith('Good')) p.q = r.quality;
      return p;
    }),
  };
}

async function binnedPoints(db: Db, machineId: string, key: string, fromMs: number, toMs: number, op: string, widthMs: number, band: boolean): Promise<Point[]> {
  const agg: Record<string, string> = {
    mean: 'avg(n)',
    min: 'min(n)',
    max: 'max(n)',
    count: 'count(*)',
    first: '(array_agg(value ORDER BY t))[1]',
    last: '(array_agg(value ORDER BY t DESC))[1]',
  };
  const { rows } = await db.query<{ b: number; v: unknown; mn: number | null; mx: number | null; n: string | number; last: unknown }>(
    `SELECT b, ${agg[op]} AS v, min(n) AS mn, max(n) AS mx, count(*) AS n, (array_agg(value ORDER BY t DESC))[1] AS last
     FROM (
       SELECT floor(extract(epoch FROM (t - $3::timestamptz)) * 1000 / $5)::bigint AS b, t, value, ${NUM} AS n
       FROM archive_samples WHERE machine_id = $1 AND key = $2 AND t >= $3 AND t <= $4
     ) x GROUP BY b ORDER BY b`,
    [machineId, key, new Date(fromMs).toISOString(), new Date(toMs).toISOString(), widthMs],
  );
  return rows.map((r) => {
    const v = op === 'first' || op === 'last' ? pointValue(json(r.v)) : r.v === null ? null : Number(r.v);
    // booleans: a mean of 0/1 is a fraction; optimized shows the last state with the min/max band instead
    const lastV = pointValue(json(r.last));
    const p: Point = { t: new Date(fromMs + Number(r.b) * widthMs).toISOString(), v: band && typeof lastV === 'boolean' ? lastV : v, n: Number(r.n), source: 'raw' };
    if (band) {
      if (r.mn !== null) p.min = Number(r.mn);
      if (r.mx !== null) p.max = Number(r.mx);
    }
    return p;
  });
}

async function rollupPoints(db: Db, machineId: string, key: string, from: string, to: string): Promise<Point[]> {
  const { rows } = await db.query<{ bucket: unknown; n: number; mn: number | null; mx: number | null; mean: number | null; last: unknown }>(
    'SELECT bucket, n, mn, mx, mean, last FROM archive_rollups WHERE machine_id = $1 AND key = $2 AND bucket >= $3 AND bucket < $4 ORDER BY bucket',
    [machineId, key, from, to],
  );
  return rows.map((r) => {
    const last = pointValue(json(r.last));
    const p: Point = { t: iso(r.bucket), v: typeof last === 'boolean' || r.mean === null ? last : Number(r.mean), n: Number(r.n), source: 'rollup' };
    if (r.mn !== null) p.min = Number(r.mn);
    if (r.mx !== null) p.max = Number(r.mx);
    return p;
  });
}

/** The value in force at `from` (last raw value before it, else the last rollup's last value). */
async function valueAt(db: Db, machineId: string, key: string, from: string): Promise<Point | undefined> {
  const { rows } = await db.query<{ value: unknown; quality: string }>('SELECT value, quality FROM archive_samples WHERE machine_id = $1 AND key = $2 AND t < $3 ORDER BY t DESC LIMIT 1', [machineId, key, from]);
  if (rows[0]) {
    const p: Point = { t: from, v: pointValue(json(rows[0].value)), source: 'raw' };
    if (!rows[0].quality.startsWith('Good')) p.q = rows[0].quality;
    return p;
  }
  const r = await db.query<{ last: unknown }>('SELECT last FROM archive_rollups WHERE machine_id = $1 AND key = $2 AND bucket < $3 ORDER BY bucket DESC LIMIT 1', [machineId, key, from]);
  return r.rows[0] ? { t: from, v: pointValue(json(r.rows[0].last)), source: 'rollup' } : undefined;
}

export async function retrieve(db: Db, machineId: string, key: string, label: string, fromMs: number, toMs: number, proc: Process): Promise<ArchiveSeries> {
  if (proc.op !== 'raw' && proc.op !== 'optimized' && (toMs - fromMs) / (proc.seconds * 1000) > MAX_BINS) {
    throw new Error(`At most ${MAX_BINS} bins: choose a larger bin size or a shorter time range`);
  }
  const from = new Date(fromMs).toISOString();
  const to = new Date(toMs).toISOString();
  const out: ArchiveSeries = { key, label, process: processName(proc), points: [] };

  // where raw values start for this key; before that, hourly rollups
  const { rows: first } = await db.query<{ t: unknown }>('SELECT min(t) AS t FROM archive_samples WHERE machine_id = $1 AND key = $2', [machineId, key]);
  const rawStart = first[0]?.t ? Date.parse(iso(first[0].t)) : Infinity;
  const before = await valueAt(db, machineId, key, from);
  if (before && proc.op !== 'count') out.points.push(before);
  if (fromMs < rawStart) out.points.push(...(await rollupPoints(db, machineId, key, from, new Date(Math.min(toMs, rawStart === Infinity ? toMs : rawStart)).toISOString())));
  const rawFrom = Math.max(fromMs, rawStart === Infinity ? toMs + 1 : rawStart);
  if (rawFrom > toMs) return out;

  if (proc.op === 'raw') {
    const r = await rawPoints(db, machineId, key, new Date(rawFrom).toISOString(), to);
    out.points.push(...r.points);
    if (r.truncated) out.truncated = true;
    return out;
  }
  if (proc.op === 'optimized') {
    const { rows } = await db.query<{ n: string | number }>('SELECT count(*) AS n FROM archive_samples WHERE machine_id = $1 AND key = $2 AND t >= $3 AND t <= $4', [machineId, key, new Date(rawFrom).toISOString(), to]);
    if (Number(rows[0]?.n ?? 0) <= proc.n) {
      out.points.push(...(await rawPoints(db, machineId, key, new Date(rawFrom).toISOString(), to)).points);
      return out;
    }
    const bins = Math.max(1, Math.floor(proc.n / 2));
    out.points.push(...(await binnedPoints(db, machineId, key, rawFrom, toMs, 'mean', Math.max(1, (toMs - rawFrom) / bins), true)));
    return out;
  }
  out.points.push(...(await binnedPoints(db, machineId, key, rawFrom, toMs, proc.op, proc.seconds * 1000, false)));
  return out;
}
