import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { zipSync, type Zippable } from 'fflate';
import type { Machine } from '@technician/api-contract';
import type { Db } from './db.js';
import type { FileStore } from './fileStore.js';
import { allAuditEvents, audit, verifyAudit, type AuditActor } from './audit.js';
import { HttpError } from './errors.js';
import { exportLogbook } from './logbook.js';
import { DOCUMENT_COLUMNS, getMachine, isUuid, toDocument, toVersion, VERSION_COLUMNS, type DocumentRow, type VersionRow } from './repo.js';
import { machinesOfRequest } from './scope.js';

/**
 * v0.17 machine lifecycle: retiring (read-only, hidden), the export an admin downloads before deleting a machine
 * with protected records, the fingerprint that shows whether records changed since that export, and the deletion
 * for good (immediately for machines without protected records, after the grace period for the others).
 */

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const safeName = (s: string) => s.replace(/[^\w.\- ]+/g, '_').replace(/^\.+/, '_').slice(0, 150) || 'file';
const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());
const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));
const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const DELETION_EXPORT_MAX_AGE_MS = 24 * 3600_000;

/** Counts of the records that are protected (kept unless the machine is deleted through the export path). */
export async function protectedCounts(db: Db, machineId: string) {
  const { rows } = await db.query<Record<string, string | number>>(
    `SELECT
       (SELECT count(*) FROM logbook_entries WHERE machine_id = $1) AS logbook,
       (SELECT count(*) FROM maintenance_annexes WHERE machine_id = $1) AS annexes,
       (SELECT count(*) FROM write_requests WHERE machine_id = $1) AS writes`,
    [machineId],
  );
  const n = (k: string) => Number(rows[0]?.[k] ?? 0);
  return { logbookEntries: n('logbook'), maintenanceAnnexes: n('annexes'), writeRequests: n('writes') };
}

/**
 * A short hash over the machine's protected records and documents (counts and latest change times). It changes when a
 * logbook entry, photo, acknowledgement, annex, signature, written value or document is added or changed.
 */
export async function recordsFingerprint(db: Db, machineId: string): Promise<string> {
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT
       (SELECT count(*) || ':' || coalesce(max(r.created_at)::text, '') FROM logbook_revisions r JOIN logbook_entries e ON e.id = r.entry_id WHERE e.machine_id = $1) AS revisions,
       (SELECT count(*) || ':' || coalesce(max(p.created_at)::text, '') FROM logbook_photos p JOIN logbook_entries e ON e.id = p.entry_id WHERE e.machine_id = $1) AS photos,
       (SELECT count(*) || ':' || coalesce(max(a.at)::text, '') FROM handover_acks a JOIN logbook_entries e ON e.id = a.entry_id WHERE e.machine_id = $1) AS acks,
       (SELECT count(*) || ':' || coalesce(max(updated_at)::text, '') FROM maintenance_annexes WHERE machine_id = $1) AS annexes,
       (SELECT count(*) || ':' || coalesce(max(s.signed_at)::text, '') FROM annex_signatures s JOIN maintenance_annexes x ON x.id = s.annex_id WHERE x.machine_id = $1) AS signatures,
       (SELECT count(*) || ':' || coalesce(max(greatest(requested_at, decided_at, done_at))::text, '') FROM write_requests WHERE machine_id = $1) AS writes,
       (SELECT count(*) || ':' || coalesce(max(created_at)::text, '') FROM documents WHERE machine_id = $1) AS documents`,
    [machineId],
  );
  return createHash('sha256').update(JSON.stringify(rows[0] ?? {})).digest('hex').slice(0, 32);
}

// ---------------------------------------------------------------- export

function logbookHtml(machine: Machine, entries: Awaited<ReturnType<typeof exportLogbook>>['entries']): string {
  const rows = entries
    .map((e) => {
      const r = e.revisions[e.revisions.length - 1] as unknown as Record<string, unknown> | undefined;
      if (!r) return '';
      return `<tr><td>${esc(String(r.occurredAt ?? '').slice(0, 16).replace('T', ' '))}</td><td>${esc(r.type)}</td><td>${esc(r.status)}</td><td>${r.safety ? 'yes' : ''}</td><td><strong>${esc(r.title)}</strong><div class="b">${esc(r.body)}</div></td><td>${esc(r.authorName ?? e.authorName)}</td><td>${e.revisions.length}</td></tr>`;
    })
    .join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Logbook – ${esc(machine.name)}</title>
<style>body{font:14px system-ui,sans-serif;margin:2rem}table{border-collapse:collapse;width:100%}td,th{border:1px solid #bbb;padding:.35rem;vertical-align:top;text-align:left}.b{white-space:pre-wrap;margin-top:.25rem}</style></head>
<body><h1>Logbook – ${esc(machine.name)}</h1><p>${esc([machine.site, machine.line, machine.serial].filter(Boolean).join(' · '))}</p>
<p>Latest revision of each entry. Every revision, photo and acknowledgement is in logbook.json; photos are in photos/.</p>
<table><thead><tr><th>When</th><th>Type</th><th>Status</th><th>Safety</th><th>Entry</th><th>Author</th><th>Revisions</th></tr></thead><tbody>
${rows}
</tbody></table></body></html>`;
}

export interface MachineExport {
  zip: Buffer;
  sha256: string;
  fingerprint: string;
  counts: Record<string, number>;
  fileName: string;
}

/**
 * Everything recorded about one machine as a zip with manifest.json (SHA-256 of every file): machine, program
 * versions, documents (approved annexes included) with their files, logbook (JSON, every revision, and a readable
 * logbook.html) with photos, maintenance annexes with signatures, written values, loop checks with photos, the alarm
 * log, and the audit events about the machine with the verification of the whole audit chain.
 */
export async function buildMachineExport(db: Db, files: FileStore, machineId: string, by: { username: string }, appVersion: string): Promise<MachineExport> {
  const machine = await getMachine(db, machineId);
  const fingerprint = await recordsFingerprint(db, machineId);
  const out: Record<string, Uint8Array> = {};
  const put = (name: string, data: Uint8Array | string) => {
    out[name] = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  };
  const putJson = (name: string, v: unknown) => put(name, JSON.stringify(v, null, 2));
  const tryFile = async (sha: string) => {
    try {
      return await files.get(sha);
    } catch {
      return undefined;
    }
  };
  const missingFiles: string[] = [];

  putJson('machine.json', machine);

  const versions = await db.query<VersionRow & { model: unknown }>(
    `SELECT ${VERSION_COLUMNS}, v.model FROM program_versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.machine_id = $1 ORDER BY v.seq`,
    [machineId],
  );
  for (const v of versions.rows) putJson(`versions/${v.id}.json`, { version: toVersion(v), model: json(v.model) });

  const docs = await db.query<DocumentRow & { deleted_at: unknown }>(
    `SELECT ${DOCUMENT_COLUMNS}, d.deleted_at FROM documents d LEFT JOIN users u ON u.id = d.created_by WHERE d.machine_id = $1 ORDER BY lower(d.title), d.version`,
    [machineId],
  );
  const docIndex = [];
  for (const d of docs.rows) {
    const doc = toDocument(d);
    const file = `documents/${doc.id}/${safeName(doc.fileName)}`;
    const data = await tryFile(doc.sha256);
    if (data) put(file, data);
    else missingFiles.push(file);
    docIndex.push({ ...doc, deletedAt: d.deleted_at ? iso(d.deleted_at) : undefined, file: data ? file : undefined });
  }
  putJson('documents/index.json', docIndex);

  const logbook = await exportLogbook(db, machineId);
  for (const p of logbook.photos) {
    const name = `photos/${p.id}.${EXT[p.content_type] ?? 'bin'}`;
    const data = await tryFile(p.sha256);
    if (data) put(name, data);
    else missingFiles.push(name);
  }
  putJson('logbook.json', logbook.entries);
  put('logbook.html', logbookHtml(machine, logbook.entries));

  const annexes = await db.query<Record<string, unknown>>('SELECT * FROM maintenance_annexes WHERE machine_id = $1 ORDER BY created_at', [machineId]);
  const sigs = await db.query<Record<string, unknown>>(
    'SELECT s.* FROM annex_signatures s JOIN maintenance_annexes a ON a.id = s.annex_id WHERE a.machine_id = $1 ORDER BY s.signed_at',
    [machineId],
  );
  putJson(
    'annexes.json',
    annexes.rows.map((a) => ({ ...a, sections: json(a.sections), sources: json(a.sources), signatures: sigs.rows.filter((s) => s.annex_id === a.id) })),
  );

  const writes = await db.query<Record<string, unknown>>('SELECT * FROM write_requests WHERE machine_id = $1 ORDER BY requested_at', [machineId]);
  putJson('written-values.json', writes.rows);

  const checks = await db.query<Record<string, unknown>>('SELECT * FROM loop_checks WHERE machine_id = $1 ORDER BY created_at', [machineId]);
  const results = await db.query<Record<string, unknown>>(
    'SELECT r.* FROM loop_check_results r JOIN loop_checks c ON c.id = r.loop_check_id WHERE c.machine_id = $1 ORDER BY r.seq',
    [machineId],
  );
  const lcPhotos = await db.query<{ id: string; loop_check_id: string; point_key: string; sha256: string; file_name: string; content_type: string }>(
    'SELECT p.* FROM loop_check_photos p JOIN loop_checks c ON c.id = p.loop_check_id WHERE c.machine_id = $1 ORDER BY p.created_at',
    [machineId],
  );
  for (const p of lcPhotos.rows) {
    const name = `loop-checks/photos/${p.id}.${EXT[p.content_type] ?? 'bin'}`;
    const data = await tryFile(p.sha256);
    if (data) put(name, data);
    else missingFiles.push(name);
  }
  putJson(
    'loop-checks.json',
    checks.rows.map((c) => ({ ...c, results: results.rows.filter((r) => r.loop_check_id === c.id), photos: lcPhotos.rows.filter((p) => p.loop_check_id === c.id) })),
  );

  const alarmLog = await db.query<Record<string, unknown>>('SELECT * FROM alarm_log WHERE machine_id = $1 ORDER BY at, id', [machineId]);
  putJson('alarm-log.json', alarmLog.rows);

  // audit events about this machine or its records
  const related = new Set<string>([machineId, ...logbook.entries.map((e) => e.id), ...docs.rows.map((d) => d.id), ...annexes.rows.map((a) => String(a.id)), ...writes.rows.map((w) => String(w.id)), ...checks.rows.map((c) => String(c.id))]);
  const auditEvents = (await allAuditEvents(db)).filter((e) => {
    const d = (e.details ?? {}) as Record<string, unknown>;
    return (e.objectId && related.has(e.objectId)) || d.machineId === machineId;
  });
  putJson('audit.json', auditEvents);

  const counts = {
    versions: versions.rows.length,
    documents: docs.rows.length,
    logbookEntries: logbook.entries.length,
    logbookRevisions: logbook.entries.reduce((n, e) => n + e.revisions.length, 0),
    photos: logbook.photos.length,
    maintenanceAnnexes: annexes.rows.length,
    writtenValues: writes.rows.length,
    loopChecks: checks.rows.length,
    alarmLogEvents: alarmLog.rows.length,
    auditEvents: auditEvents.length,
  };
  const manifest = {
    format: 'technician-machine-export',
    formatVersion: 1,
    appVersion,
    machine: { id: machine.id, name: machine.name, site: machine.site, line: machine.line, serial: machine.serial },
    exportedAt: new Date().toISOString(),
    exportedBy: by.username,
    recordsFingerprint: fingerprint,
    counts,
    missingFiles,
    audit: await verifyAudit(db),
    files: Object.entries(out).map(([path, data]) => ({ path, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') })),
  };
  putJson('manifest.json', manifest);
  const z = zipSync(out as Zippable, { level: 6 });
  const zip = Buffer.from(z.buffer, z.byteOffset, z.byteLength);
  return {
    zip,
    sha256: createHash('sha256').update(zip).digest('hex'),
    fingerprint,
    counts,
    fileName: `technician-machine-${safeName(machine.name).replace(/\s+/g, '_')}-${manifest.exportedAt.slice(0, 10)}.zip`,
  };
}

// ---------------------------------------------------------------- deletion for good

const FILE_REFS = [
  'SELECT 1 FROM documents WHERE sha256 = $1',
  'SELECT 1 FROM logbook_photos WHERE sha256 = $1',
  'SELECT 1 FROM loop_check_photos WHERE sha256 = $1',
  'SELECT 1 FROM alarm_files WHERE sha256 = $1',
  'SELECT 1 FROM branding WHERE logo_sha256 = $1',
];

export interface PurgeInfo {
  byName: string;
  actor?: AuditActor;
  reason?: string;
  requestedAt?: string;
  exportSha256?: string;
}

/**
 * Delete a machine and everything recorded about it, logbook, annexes and written values included, leave a
 * deleted_machines record and an audit event, then remove stored files no other record uses. Returns the counts.
 */
export async function purgeMachine(db: Db, files: FileStore, machineId: string, info: PurgeInfo): Promise<Record<string, number>> {
  const machine = await getMachine(db, machineId);
  const hashes = new Set<string>();
  const counts = await db.transaction(async (tx) => {
    const { rows } = await tx.query<Record<string, string | number>>(
      `SELECT
         (SELECT count(*) FROM logbook_entries WHERE machine_id = $1) AS "logbookEntries",
         (SELECT count(*) FROM maintenance_annexes WHERE machine_id = $1) AS "maintenanceAnnexes",
         (SELECT count(*) FROM write_requests WHERE machine_id = $1) AS "writtenValues",
         (SELECT count(*) FROM program_versions WHERE machine_id = $1) AS versions,
         (SELECT count(*) FROM documents WHERE machine_id = $1) AS documents,
         (SELECT count(*) FROM loop_checks WHERE machine_id = $1) AS "loopChecks",
         (SELECT count(*) FROM alarm_datasets WHERE machine_id = $1) AS "alarmDatasets"`,
      [machineId],
    );
    const c = Object.fromEntries(Object.entries(rows[0] ?? {}).map(([k, v]) => [k, Number(v)]));
    const sha = await tx.query<{ sha256: string }>(
      `SELECT sha256 FROM documents WHERE machine_id = $1
       UNION SELECT p.sha256 FROM logbook_photos p JOIN logbook_entries e ON e.id = p.entry_id WHERE e.machine_id = $1
       UNION SELECT p.sha256 FROM loop_check_photos p JOIN loop_checks l ON l.id = p.loop_check_id WHERE l.machine_id = $1
       UNION SELECT f.sha256 FROM alarm_files f JOIN alarm_datasets d ON d.id = f.dataset_id WHERE d.machine_id = $1`,
      [machineId],
    );
    for (const r of sha.rows) hashes.add(r.sha256);
    const entries = 'SELECT id FROM logbook_entries WHERE machine_id = $1';
    await tx.query(`DELETE FROM handover_acks WHERE entry_id IN (${entries})`, [machineId]);
    await tx.query(`DELETE FROM logbook_photos WHERE entry_id IN (${entries})`, [machineId]);
    await tx.query(`DELETE FROM logbook_revisions WHERE entry_id IN (${entries})`, [machineId]);
    await tx.query(`DELETE FROM assistant_transcripts WHERE entry_id IN (${entries})`, [machineId]);
    await tx.query('DELETE FROM logbook_entries WHERE machine_id = $1', [machineId]);
    await tx.query('DELETE FROM annex_signatures WHERE annex_id IN (SELECT id FROM maintenance_annexes WHERE machine_id = $1)', [machineId]);
    await tx.query('DELETE FROM maintenance_annexes WHERE machine_id = $1', [machineId]);
    await tx.query('DELETE FROM write_requests WHERE machine_id = $1', [machineId]);
    await tx.query('DELETE FROM machines WHERE id = $1', [machineId]);
    await tx.query(
      `INSERT INTO deleted_machines (machine_id, name, site, line, serial, requested_at, requested_by_name, reason, export_sha256, counts)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) ON CONFLICT (machine_id) DO NOTHING`,
      [machineId, machine.name, machine.site ?? null, machine.line ?? null, machine.serial ?? null, info.requestedAt ?? null, info.byName, info.reason ?? null, info.exportSha256 ?? null, JSON.stringify(c)],
    );
    await audit(
      tx,
      info.actor ?? { displayName: info.byName },
      'machine.delete',
      'machine',
      machineId,
      `Deleted machine "${machine.name}"${c.logbookEntries || c.maintenanceAnnexes || c.writtenValues ? ` with ${c.logbookEntries} logbook entries, ${c.maintenanceAnnexes} maintenance annexes and ${c.writtenValues} written values` : ''}`,
      { name: machine.name, serial: machine.serial ?? null, reason: info.reason ?? null, requestedAt: info.requestedAt ?? null, exportSha256: info.exportSha256 ?? null, deleted: c },
    );
    return c;
  });
  // stored files that no other record uses any more
  for (const h of hashes) {
    let used = false;
    for (const q of FILE_REFS) if ((await db.query(q, [h])).rows.length) used = true;
    if (!used) await files.remove(h).catch(() => undefined);
  }
  return counts;
}

/** Delete for good the machines whose grace period has run out; returns their ids. */
export async function purgeDueMachines(db: Db, files: FileStore, now = Date.now(), onPurged?: (machineId: string) => void): Promise<string[]> {
  const { rows } = await db.query<{ id: string; deletion_by_name: string | null; deletion_reason: string | null; deletion_requested_at: unknown; deletion_export_sha256: string | null }>(
    'SELECT id, deletion_by_name, deletion_reason, deletion_requested_at, deletion_export_sha256 FROM machines WHERE deletion_due_at IS NOT NULL AND deletion_due_at <= $1',
    [new Date(now).toISOString()],
  );
  const done: string[] = [];
  for (const r of rows) {
    await purgeMachine(db, files, r.id, {
      byName: r.deletion_by_name ?? '-',
      actor: { displayName: `Technician (deletion requested by ${r.deletion_by_name ?? '-'})` },
      reason: r.deletion_reason ?? undefined,
      requestedAt: r.deletion_requested_at ? iso(r.deletion_requested_at) : undefined,
      exportSha256: r.deletion_export_sha256 ?? undefined,
    });
    onPurged?.(r.id);
    done.push(r.id);
  }
  return done;
}

// ---------------------------------------------------------------- read-only guard

/** Requests that still change a retired machine: its own lifecycle, and deleting it. */
const retiredAllowed = (method: string, route: string) =>
  /^\/api\/machines\/:id\/(reinstate|retire|deletion)$/.test(route) ||
  (method === 'DELETE' && route === '/api/machines/:id') ||
  // reads that are POSTs (asking the assistant, the TIA export kit), and stopping pending writes
  /^\/api\/assistant\//.test(route) ||
  /^\/api\/machines\/:machineId\/tia-export-kit$/.test(route) ||
  /^\/api\/write\/requests\/:requestId\/(cancel|reject)$/.test(route);

/**
 * A retired machine is read-only: every request other than GET/HEAD that touches it (found from the route's
 * parameters, like the scope rules; upload-token requests included) is refused with 409 'retired'.
 */
export function registerRetiredGuard(app: FastifyInstance, db: Db): void {
  app.addHook('preHandler', async (req) => {
    if (req.method === 'GET' || req.method === 'HEAD') return;
    const route = req.routeOptions?.url ?? '';
    if (!route.startsWith('/api/') || retiredAllowed(req.method, route)) return;
    const ids = (await machinesOfRequest(db, req)).filter(Boolean);
    // creating a logbook entry (and similar) names the machine in the body
    const bodyMachine = (req.body as { machineId?: unknown } | undefined)?.machineId;
    if (typeof bodyMachine === 'string' && isUuid(bodyMachine)) ids.push(bodyMachine);
    if (!ids.length) return;
    const { rows } = await db.query<{ name: string }>('SELECT name FROM machines WHERE id = ANY($1::uuid[]) AND retired_at IS NOT NULL', [ids]);
    if (rows.length) throw new HttpError(409, 'retired', `"${rows[0]!.name}" is retired and read-only; an admin can reinstate it`);
  });
}
