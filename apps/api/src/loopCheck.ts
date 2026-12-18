import { createHash, randomUUID } from 'node:crypto';
import { zipSync, type Zippable } from 'fflate';
import type { IoPoint, LocationKey, LoopCheck, LoopCheckInput, LoopLiveEvidence, LoopPointInput, LoopPointResult, LoopResult } from '@technician/api-contract';
import { audit, type AuditActor } from './audit.js';
import type { Db } from './db.js';
import { badRequest, HttpError, notFound } from './errors.js';
import type { FileStore } from './fileStore.js';
import { csvLine, CSV_BOM, ioListFor } from './io.js';
import { saveEntry } from './logbook.js';
import { isUuid } from './repo.js';
import type { VersionCache } from './versionCache.js';

/**
 * Loop checks (F9, offline part): two people check each I/O point from the field device to the
 * PLC/HMI and record ok / nok / na. Every save is kept (history); the check shows the latest per point.
 * Safety I/O is never checked from here. Completion writes an immutable protocol document and a
 * logbook entry; afterwards the check is read-only.
 */

export const SAFETY_REFUSAL = "safety I/O is checked with the safety program's own procedure";
const RESULTS: LoopResult[] = ['ok', 'nok', 'na'];
const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());
const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

interface CheckRow {
  id: string;
  machine_id: string;
  version_id: string;
  title: string;
  status: LoopCheck['status'];
  point_keys: unknown;
  recheck_of: string | null;
  created_by_name: string;
  created_at: unknown;
  completed_at: unknown;
  protocol_document_id: string | null;
  logbook_entry_id: string | null;
}

interface ResultRow {
  seq: string | number;
  loop_check_id: string;
  point_key: string;
  result: LoopResult;
  note: string | null;
  checked_by_name: string;
  witness_name: string;
  symbol: string | null;
  address: string;
  at: unknown;
  live_evidence?: unknown;
}

export interface LoopPhotoRow {
  id: string;
  loop_check_id: string;
  point_key: string;
  sha256: string;
  file_name: string;
  content_type: string;
  bytes: number | string;
}

const toResult = (r: ResultRow, photos: string[]): LoopPointResult => {
  const out: LoopPointResult = {
    key: r.point_key,
    result: r.result,
    photos,
    checkedByName: r.checked_by_name,
    witnessName: r.witness_name,
    at: iso(r.at),
    address: r.address,
  };
  if (r.note) out.note = r.note;
  if (r.symbol) out.symbol = r.symbol;
  if (r.live_evidence) out.liveEvidence = json<LoopLiveEvidence>(r.live_evidence);
  return out;
};

const LIVE_WINDOW_MS = 30 * 60_000;

/** F9 live: the samples of the point's tag between `since` and now, from the gateway's stored samples. */
export async function liveEvidenceFor(db: Db, machineId: string, p: IoPoint, sinceRaw: string): Promise<LoopLiveEvidence> {
  const since = Date.parse(sinceRaw);
  const now = Date.now();
  if (!Number.isFinite(since) || since > now + 5000 || now - since > LIVE_WINDOW_MS) throw badRequest('liveSince must be a time within the last 30 minutes');
  if (!p.symbol) throw badRequest('This point has no symbol, so the gateway cannot watch it');
  if (p.direction !== 'input') throw badRequest('The live check is for inputs; outputs are tested with the output test procedure');
  const key = `tag:${p.symbol}`;
  const from = new Date(since).toISOString();
  const to = new Date(now).toISOString();
  const base = await db.query<{ value: unknown }>('SELECT value FROM samples WHERE machine_id = $1 AND key = $2 AND t <= $3 ORDER BY t DESC LIMIT 1', [machineId, key, from]);
  const { rows } = await db.query<{ value: unknown; t: unknown; source_time: unknown }>(
    'SELECT value, t, source_time FROM samples WHERE machine_id = $1 AND key = $2 AND t > $3 AND t <= $4 ORDER BY t, seq LIMIT 2000',
    [machineId, key, from, to],
  );
  // JSONB comes back parsed from both Postgres and PGlite
  const val = (v: unknown) => (v === undefined ? null : (v as LoopLiveEvidence['from']));
  let prev = base.rows[0] ? JSON.stringify(val(base.rows[0].value)) : undefined;
  const ev: LoopLiveEvidence = { key, watchedFrom: from, watchedTo: to, changes: 0 };
  if (base.rows[0]) ev.from = val(base.rows[0].value);
  for (const r of rows) {
    const v = JSON.stringify(val(r.value));
    if (prev !== undefined && v !== prev) {
      ev.changes++;
      if (ev.changes === 1) ev.firstChangeAt = iso(r.source_time ?? r.t);
    }
    if (prev === undefined) ev.from = val(r.value);
    prev = v;
    ev.to = val(r.value);
  }
  return ev;
}

async function hydrate(db: Db, rows: CheckRow[]): Promise<LoopCheck[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [results, photos] = await Promise.all([
    db.query<ResultRow>(
      `SELECT DISTINCT ON (loop_check_id, point_key) * FROM loop_check_results WHERE loop_check_id = ANY($1::uuid[])
       ORDER BY loop_check_id, point_key, seq DESC`,
      [ids],
    ),
    db.query<LoopPhotoRow>('SELECT * FROM loop_check_photos WHERE loop_check_id = ANY($1::uuid[]) ORDER BY created_at, id', [ids]),
  ]);
  return rows.map((r) => {
    const keys = json<LocationKey[]>(r.point_keys);
    const keySet = new Set(keys);
    const photoIds = (key: string) => photos.rows.filter((p) => p.loop_check_id === r.id && p.point_key === key).map((p) => p.id);
    const order = new Map(keys.map((k, i) => [k, i]));
    const res = results.rows
      .filter((x) => x.loop_check_id === r.id && keySet.has(x.point_key))
      .sort((a, b) => order.get(a.point_key)! - order.get(b.point_key)!)
      .map((x) => toResult(x, photoIds(x.point_key)));
    const counts = { total: keys.length, ok: 0, nok: 0, na: 0, open: 0 };
    for (const x of res) counts[x.result]++;
    counts.open = keys.length - res.length;
    const lc: LoopCheck = {
      id: r.id,
      machineId: r.machine_id,
      versionId: r.version_id,
      title: r.title,
      status: r.status,
      createdByName: r.created_by_name,
      createdAt: iso(r.created_at),
      pointKeys: keys,
      results: res,
      counts,
    };
    if (r.completed_at) lc.completedAt = iso(r.completed_at);
    if (r.protocol_document_id) lc.protocolDocumentId = r.protocol_document_id;
    if (r.logbook_entry_id) lc.logbookEntryId = r.logbook_entry_id;
    return lc;
  });
}

export async function getLoopCheck(db: Db, id: string): Promise<LoopCheck> {
  if (!isUuid(id)) throw notFound('Loop check');
  const { rows } = await db.query<CheckRow>('SELECT * FROM loop_checks WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Loop check');
  return (await hydrate(db, rows))[0]!;
}

export async function listLoopChecks(db: Db, machineId: string): Promise<LoopCheck[]> {
  const { rows } = await db.query<CheckRow>('SELECT * FROM loop_checks WHERE machine_id = $1 ORDER BY created_at DESC, id', [machineId]);
  return hydrate(db, rows);
}

/** Every recorded result of one point, oldest first (re-recording keeps the old ones). */
export async function pointHistory(db: Db, id: string, key: string): Promise<LoopPointResult[]> {
  const lc = await getLoopCheck(db, id);
  if (!lc.pointKeys.includes(key)) throw notFound('Point');
  const { rows } = await db.query<ResultRow>('SELECT * FROM loop_check_results WHERE loop_check_id = $1 AND point_key = $2 ORDER BY seq', [id, key]);
  return rows.map((r) => toResult(r, []));
}

// ---------------------------------------------------------------- create / record

export async function createLoopCheck(db: Db, versions: VersionCache, actor: NonNullable<AuditActor>, machineId: string, b: LoopCheckInput | undefined): Promise<string> {
  if (!b || typeof b !== 'object') throw badRequest('body expected');
  if (typeof b.versionId !== 'string' || !isUuid(b.versionId)) throw badRequest('versionId is required');
  const title = typeof b.title === 'string' ? b.title.trim() : '';
  if (!title || title.length > 200) throw badRequest('title is required (max 200 characters)');
  const v = await db.query('SELECT 1 FROM program_versions WHERE id = $1 AND machine_id = $2', [b.versionId, machineId]);
  if (!v.rows.length) throw badRequest('versionId is not a version of this machine');
  const points = ioListFor(await versions.get(b.versionId));
  const byKey = new Map(points.map((p) => [p.key, p]));
  let prev: LoopCheck | undefined;
  if (b.recheckOf !== undefined && b.recheckOf !== null) {
    prev = typeof b.recheckOf === 'string' ? await getLoopCheck(db, b.recheckOf).catch(() => undefined) : undefined;
    if (!prev || prev.machineId !== machineId) throw badRequest('recheckOf is not a loop check of this machine');
  }

  let keys: LocationKey[];
  if (b.pointKeys !== undefined && b.pointKeys !== null) {
    if (!Array.isArray(b.pointKeys) || b.pointKeys.some((k) => typeof k !== 'string')) throw badRequest('pointKeys must be a list of location keys');
    keys = [...new Set(b.pointKeys)];
    const unknown = keys.filter((k) => !byKey.has(k));
    if (unknown.length) throw badRequest(`Unknown I/O points: ${unknown.slice(0, 5).join(', ')}`);
    if (keys.some((k) => byKey.get(k)!.safety)) throw badRequest(SAFETY_REFUSAL);
  } else if (prev) {
    // Recheck: only the points that were nok or still open in the earlier check (and still exist, non-safety).
    const latest = new Map(prev.results.map((r) => [r.key, r.result]));
    keys = prev.pointKeys.filter((k) => (latest.get(k) === undefined || latest.get(k) === 'nok') && byKey.has(k) && !byKey.get(k)!.safety);
  } else {
    keys = points.filter((p) => !p.safety).map((p) => p.key);
  }
  if (!keys.length) throw badRequest('No I/O points to check');
  // Keep I/O list order.
  const order = new Map(points.map((p, i) => [p.key, i]));
  keys.sort((x, y) => order.get(x)! - order.get(y)!);

  const id = randomUUID();
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO loop_checks (id, machine_id, version_id, title, status, point_keys, recheck_of, created_by, created_by_name) VALUES ($1,$2,$3,$4,'in-progress',$5::jsonb,$6,$7,$8)`,
      [id, machineId, b.versionId, title, JSON.stringify(keys), prev?.id ?? null, actor.id ?? null, actor.displayName],
    );
    await audit(tx, actor, 'loopcheck.create', 'loop-check', id, `Started loop check "${title}" (${keys.length} points)`, {
      machineId,
      versionId: b.versionId,
      points: keys.length,
      recheckOf: prev?.id,
    });
  });
  return id;
}

async function pointOf(versions: VersionCache, lc: LoopCheck, key: string): Promise<IoPoint> {
  if (!lc.pointKeys.includes(key)) throw notFound('Point');
  const p = ioListFor(await versions.get(lc.versionId)).find((x) => x.key === key);
  if (!p) throw notFound('Point');
  if (p.safety) throw badRequest(SAFETY_REFUSAL);
  return p;
}

export function assertOpen(lc: LoopCheck) {
  if (lc.status === 'completed') throw new HttpError(409, 'conflict', 'This loop check is completed and read-only');
}

export async function recordPoint(db: Db, versions: VersionCache, actor: NonNullable<AuditActor>, id: string, key: string, b: LoopPointInput | undefined): Promise<void> {
  const lc = await getLoopCheck(db, id);
  assertOpen(lc);
  const p = await pointOf(versions, lc, key);
  if (!b || !RESULTS.includes(b.result)) throw badRequest('result must be ok, nok or na');
  const name = (v: unknown, f: string) => {
    if (v === undefined || v === null) return '';
    if (typeof v !== 'string' || v.length > 200) throw badRequest(`${f}: text, max 200 characters`);
    return v.trim();
  };
  const checkedBy = name(b.checkedByName, 'checkedByName');
  const witness = name(b.witnessName, 'witnessName');
  if (b.result !== 'na' && (!checkedBy || !witness)) throw badRequest('checkedByName and witnessName are both required for ok and nok');
  if (b.note !== undefined && b.note !== null && (typeof b.note !== 'string' || b.note.length > 4000)) throw badRequest('note: text, max 4000 characters');
  const note = b.note?.trim() || null;
  const live = b.liveSince !== undefined && b.liveSince !== null ? await liveEvidenceFor(db, lc.machineId, p, String(b.liveSince)) : undefined;
  await db.transaction(async (tx) => {
    // Lock the check so a completion cannot interleave.
    const { rows } = await tx.query<{ status: string }>('SELECT status FROM loop_checks WHERE id = $1 FOR UPDATE', [id]);
    if (rows[0]?.status !== 'in-progress') throw new HttpError(409, 'conflict', 'This loop check is completed and read-only');
    const prev = await tx.query('SELECT 1 FROM loop_check_results WHERE loop_check_id = $1 AND point_key = $2 LIMIT 1', [id, key]);
    await tx.query(
      `INSERT INTO loop_check_results (loop_check_id, point_key, result, note, checked_by_name, witness_name, symbol, address, recorded_by, at, live_evidence)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp(),$10::jsonb)`,
      [id, key, b.result, note, checkedBy, witness, p.symbol ?? null, p.address, actor.id ?? null, live ? JSON.stringify(live) : null],
    );
    await audit(tx, actor, 'loopcheck.record', 'loop-check', id, `${prev.rows.length ? 'Re-recorded' : 'Recorded'} ${p.address}${p.symbol ? ` ${p.symbol}` : ''}: ${b.result}`, {
      key,
      result: b.result,
      checkedByName: checkedBy,
      witnessName: witness,
      note: note ?? undefined,
      live,
    });
  });
}

export async function addPhoto(
  db: Db,
  versions: VersionCache,
  actor: NonNullable<AuditActor>,
  id: string,
  key: string,
  photo: { sha256: string; fileName: string; contentType: string; bytes: number },
): Promise<string> {
  const lc = await getLoopCheck(db, id);
  assertOpen(lc);
  await pointOf(versions, lc, key);
  const photoId = randomUUID();
  await db.transaction(async (tx) => {
    await tx.query(
      'INSERT INTO loop_check_photos (id, loop_check_id, point_key, sha256, file_name, content_type, bytes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [photoId, id, key, photo.sha256, photo.fileName, photo.contentType, photo.bytes, actor.id ?? null],
    );
    await audit(tx, actor, 'loopcheck.photo', 'loop-check', id, `Added photo ${photo.fileName} to point ${key}`, { photoId, key, sha256: photo.sha256, bytes: photo.bytes });
  });
  return photoId;
}

// ---------------------------------------------------------------- protocol

export const PROTOCOL_HEADER = ['Station', 'Rack', 'Slot', 'Subslot', 'Channel', 'Module', 'Address', 'Symbol', 'Comment', 'Direction', 'Signal', 'Result', 'Note', 'Checked by', 'Witness', 'At', 'Photos', 'Live check'];

interface ProtocolRow {
  p?: IoPoint;
  key: string;
  r?: LoopPointResult;
}

async function protocolRows(versions: VersionCache, lc: LoopCheck): Promise<ProtocolRow[]> {
  const points = new Map(ioListFor(await versions.get(lc.versionId)).map((p) => [p.key, p]));
  const results = new Map(lc.results.map((r) => [r.key, r]));
  return lc.pointKeys.map((key) => ({ key, p: points.get(key), r: results.get(key) }));
}

/** The protocol as table rows (PROTOCOL_HEADER order), shared by the CSV and the Excel download. */
export async function protocolTable(versions: VersionCache, lc: LoopCheck): Promise<(string | number | undefined)[][]> {
  return (await protocolRows(versions, lc)).map(({ p, r, key }) => [
    p?.station,
    p?.rack,
    p?.slot,
    p?.subslot,
    p && !p.noModule ? p.channel : '',
    p?.noModule ? '(no module)' : p?.moduleName,
    r?.address ?? p?.address ?? key,
    r?.symbol ?? p?.symbol,
    p?.comment,
    p?.direction,
    p?.signal,
    r?.result ?? 'open',
    r?.note,
    r?.checkedByName,
    r?.witnessName,
    r?.at,
    r?.photos.length ?? 0,
    liveText(r?.liveEvidence),
  ]);
}

export async function protocolCsv(versions: VersionCache, lc: LoopCheck): Promise<string> {
  const lines = [csvLine(PROTOCOL_HEADER), ...(await protocolTable(versions, lc)).map(csvLine)];
  return CSV_BOM + lines.join('\r\n') + '\r\n';
}

/** "0 -> 1 at 10:02:03 (2 changes)" / "no change seen 10:01-10:04" for the protocol. */
export function liveText(e?: LoopLiveEvidence): string {
  if (!e) return '';
  const hm = (t: string) => t.slice(11, 19);
  if (!e.changes) return `no change seen ${hm(e.watchedFrom)}-${hm(e.watchedTo)} UTC`;
  return `${JSON.stringify(e.from)} -> ${JSON.stringify(e.to)} at ${hm(e.firstChangeAt ?? e.watchedFrom)} UTC (${e.changes} change${e.changes === 1 ? '' : 's'})`;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export async function protocolHtml(versions: VersionCache, lc: LoopCheck, machineName: string, versionLabel: string, completedAt: string): Promise<string> {
  const rows = await protocolRows(versions, lc);
  const c = lc.counts;
  const body = rows
    .map(
      ({ p, r, key }) => `<tr class="${r?.result ?? 'open'}"><td>${esc(r?.address ?? p?.address ?? key)}</td><td>${esc(r?.symbol ?? p?.symbol)}</td><td>${esc(p?.comment)}</td><td>${esc(
        p?.noModule ? '(no module)' : [p?.moduleName, p?.slot !== undefined ? `slot ${p.slot}` : '', p && !p.noModule ? `ch ${p.channel}` : ''].filter(Boolean).join(' · '),
      )}</td><td><b>${esc(r?.result ?? 'open')}</b></td><td>${esc(r?.note)}</td><td>${esc(r?.checkedByName)}</td><td>${esc(r?.witnessName)}</td><td>${esc(r?.at?.replace('T', ' ').slice(0, 16))}</td><td>${esc(liveText(r?.liveEvidence))}</td></tr>`,
    )
    .join('\n');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Loop check ${esc(lc.title)}</title>
<style>
body{font-family:Arial,Helvetica,sans-serif;font-size:11px;margin:16mm}
h1{font-size:18px;margin:0 0 4px}
table{border-collapse:collapse;width:100%}
th,td{border:1px solid #999;padding:3px 4px;text-align:left;vertical-align:top}
th{background:#eee}
tr.nok td{background:#fde2e2} tr.open td{background:#fff6d6}
.meta td{border:none;padding:1px 8px 1px 0}
@media print{body{margin:10mm}}
</style></head><body>
<h1>Loop check: ${esc(lc.title)}</h1>
<table class="meta">
<tr><td>Machine</td><td>${esc(machineName)}</td></tr>
<tr><td>Program version</td><td>${esc(versionLabel)}</td></tr>
<tr><td>Started</td><td>${esc(lc.createdAt.replace('T', ' ').slice(0, 16))} by ${esc(lc.createdByName)}</td></tr>
<tr><td>Completed</td><td>${esc(completedAt.replace('T', ' ').slice(0, 16))}</td></tr>
<tr><td>Points</td><td>${c.total} total · ${c.ok} ok · ${c.nok} not ok · ${c.na} n/a · ${c.open} open</td></tr>
</table>
<p>Safety I/O is not part of this protocol: it is checked with the safety program's own procedure.</p>
<table>
<thead><tr><th>Address</th><th>Symbol</th><th>Comment</th><th>Module</th><th>Result</th><th>Note</th><th>Checked by (field)</th><th>Witness (PLC/HMI)</th><th>At (UTC)</th><th>Live check (gateway)</th></tr></thead>
<tbody>
${body}
</tbody></table>
</body></html>
`;
}

/**
 * Complete: write the protocol zip (CSV + HTML + manifest with SHA-256) as an internal machine
 * document (category loop-check) and a logbook inspection entry linking it. One transaction.
 */
export async function completeLoopCheck(db: Db, files: FileStore, versions: VersionCache, actor: NonNullable<AuditActor> & { id: string }, id: string): Promise<void> {
  const lc = await getLoopCheck(db, id);
  assertOpen(lc);
  const m = await db.query<{ name: string }>('SELECT name FROM machines WHERE id = $1', [lc.machineId]);
  const v = await db.query<{ seq: number; label: string | null }>('SELECT seq, label FROM program_versions WHERE id = $1', [lc.versionId]);
  const machineName = m.rows[0]?.name ?? '-';
  const versionLabel = `v${v.rows[0]?.seq ?? '?'}${v.rows[0]?.label ? ` ${v.rows[0].label}` : ''}`;
  const completedAt = new Date().toISOString();
  const date = completedAt.slice(0, 10);

  const out: Record<string, Uint8Array> = {};
  const enc = (s: string) => new TextEncoder().encode(s);
  out['loop-check.csv'] = enc(await protocolCsv(versions, lc));
  out['loop-check.html'] = enc(await protocolHtml(versions, lc, machineName, versionLabel, completedAt));
  out['results.json'] = enc(JSON.stringify({ ...lc, status: 'completed', completedAt, machineName, versionLabel }, null, 2));
  const manifest = {
    format: 'technician-loop-check',
    formatVersion: 1,
    loopCheckId: lc.id,
    machineId: lc.machineId,
    versionId: lc.versionId,
    completedAt,
    completedBy: actor.displayName,
    counts: lc.counts,
    files: Object.entries(out).map(([path, data]) => ({ path, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') })),
  };
  out['manifest.json'] = enc(JSON.stringify(manifest, null, 2));
  const zip = zipSync(out as Zippable, { level: 6 });
  const data = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  const sha256 = await files.put(data);

  const docId = randomUUID();
  const entryId = randomUUID();
  const docTitle = `Loop check ${lc.title} ${date}`;
  const c = lc.counts;
  await db.transaction(async (tx) => {
    const { rows } = await tx.query<{ status: string }>('SELECT status FROM loop_checks WHERE id = $1 FOR UPDATE', [id]);
    if (rows[0]?.status !== 'in-progress') throw new HttpError(409, 'conflict', 'This loop check is completed and read-only');
    const next = await tx.query<{ next: number }>(
      'SELECT coalesce(max(version), 0) + 1 AS next FROM documents WHERE machine_id = $1 AND lower(title) = lower($2) AND deleted_at IS NULL',
      [lc.machineId, docTitle],
    );
    await tx.query(
      `INSERT INTO documents (id, machine_id, title, category, visibility, file_name, content_type, bytes, sha256, version, created_by)
       VALUES ($1,$2,$3,'loop-check','internal',$4,'application/zip',$5,$6,$7,$8)`,
      [docId, lc.machineId, docTitle, `loop-check-${date}.zip`, data.length, sha256, next.rows[0]!.next, actor.id],
    );
    await audit(tx, actor, 'document.upload', 'document', docId, `Stored loop check protocol "${docTitle}"`, {
      machineId: lc.machineId,
      category: 'loop-check',
      visibility: 'internal',
      sha256,
      bytes: data.length,
      loopCheckId: lc.id,
    });
    const status = c.nok === 0 && c.open === 0 ? 'closed' : 'open';
    const r = await saveEntry(tx, actor, entryId, {
      machineId: lc.machineId,
      type: 'inspection',
      status,
      title: `Loop check: ${lc.title}`.slice(0, 200),
      body: `Loop check completed on ${versionLabel}: ${c.total} points, ${c.ok} ok, ${c.nok} not ok, ${c.na} n/a, ${c.open} open.${c.nok || c.open ? ' Points not ok or open need a recheck.' : ''}`,
      versionId: lc.versionId,
      links: [{ kind: 'document', ref: docId, label: docTitle }],
    });
    await audit(tx, actor, 'logbook.save', 'logbook-entry', entryId, `Created logbook entry "Loop check: ${lc.title}" (revision ${r.revision})`, {
      machineId: lc.machineId,
      revision: r.revision,
      conflict: false,
    });
    await tx.query(`UPDATE loop_checks SET status = 'completed', completed_at = $1, protocol_document_id = $2, logbook_entry_id = $3 WHERE id = $4`, [completedAt, docId, entryId, id]);
    await audit(tx, actor, 'loopcheck.complete', 'loop-check', id, `Completed loop check "${lc.title}": ${c.ok} ok, ${c.nok} not ok, ${c.na} n/a, ${c.open} open`, {
      documentId: docId,
      logbookEntryId: entryId,
      counts: c,
    });
  });
}
