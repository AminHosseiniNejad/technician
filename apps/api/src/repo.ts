import type { ExportManifest, Machine, MachineDocument, ProgramStatusState, VersionStats, VersionSummary } from '@technician/api-contract';
import type { PlcInfo, SourceTool } from '@technician/program-model';
import type { Db } from './db.js';
import { notFound } from './errors.js';
import { programStates } from './programState.js';

/** v0.6 (sync contract): Machine also carries `programStatus` for list badges. */
export type MachineV6 = Machine & { programStatus?: ProgramStatusState };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string) => UUID.test(s);

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d));
const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));
const opt = (v: unknown) => (v === null || v === undefined ? undefined : String(v));

// ---------------------------------------------------------------- versions

export const VERSION_COLUMNS = `v.id, v.machine_id, v.seq, v.export_hash, v.label, v.tool, v.tool_version, v.plc, v.stats, v.created_at,
  coalesce(u.display_name, v.created_by_label, '-') AS created_by_name, v.source, v.manifest,
  (SELECT t.name FROM upload_tokens t WHERE t.id = v.upload_token_id) AS upload_token_name`;

export interface VersionRow {
  id: string;
  machine_id: string;
  seq: number;
  export_hash: string;
  label: string | null;
  tool: SourceTool;
  tool_version: string | null;
  plc: unknown;
  stats: unknown;
  created_at: unknown;
  created_by_name: string;
  source?: string | null;
  manifest?: unknown;
  upload_token_name?: string | null;
}

/** v0.6 additive fields on every version summary: where it came from and the export helper's manifest. */
export type VersionSummaryV6 = VersionSummary & { source?: string; uploadTokenName?: string; manifest?: ExportManifest };

export function toVersion(r: VersionRow): VersionSummaryV6 {
  return {
    id: r.id,
    machineId: r.machine_id,
    seq: Number(r.seq),
    exportHash: r.export_hash,
    label: opt(r.label),
    tool: r.tool,
    toolVersion: opt(r.tool_version),
    plc: json<PlcInfo>(r.plc),
    createdAt: iso(r.created_at),
    createdBy: r.created_by_name,
    stats: json<VersionStats>(r.stats),
    ...(r.source ? { source: r.source } : {}),
    ...(r.upload_token_name ? { uploadTokenName: r.upload_token_name } : {}),
    ...(r.manifest ? { manifest: json<ExportManifest>(r.manifest) } : {}),
  };
}

export async function getVersionSummary(db: Db, id: string): Promise<VersionSummary> {
  if (!isUuid(id)) throw notFound('Version');
  const { rows } = await db.query<VersionRow>(
    `SELECT ${VERSION_COLUMNS} FROM program_versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.id = $1`,
    [id],
  );
  if (!rows[0]) throw notFound('Version');
  return toVersion(rows[0]);
}

// ---------------------------------------------------------------- machines

interface MachineRow {
  id: string;
  public_slug: string;
  name: string;
  site: string | null;
  line: string | null;
  serial: string | null;
  description: string | null;
  created_at: unknown;
  document_count: number | string;
  retired_at?: unknown;
  retired_by_name?: string | null;
  retired_reason?: string | null;
  deletion_requested_at?: unknown;
  deletion_due_at?: unknown;
  deletion_by_name?: string | null;
  deletion_reason?: string | null;
  deletion_export_sha256?: string | null;
}

export async function listMachines(db: Db, q?: string, id?: string): Promise<MachineV6[]> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (id) {
    params.push(id);
    where.push(`m.id = $${params.length}`);
  }
  if (q) {
    params.push(`%${q.toLowerCase()}%`);
    where.push(`(lower(m.name) LIKE $${params.length} OR lower(coalesce(m.site,'')) LIKE $${params.length} OR lower(coalesce(m.line,'')) LIKE $${params.length} OR lower(coalesce(m.serial,'')) LIKE $${params.length})`);
  }
  const { rows } = await db.query<MachineRow>(
    `SELECT m.*,
       (SELECT count(DISTINCT lower(d.title)) FROM documents d WHERE d.machine_id = m.id AND d.deleted_at IS NULL) AS document_count
     FROM machines m ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY lower(m.name)`,
    params,
  );
  if (!rows.length) return [];
  const latest = await db.query<VersionRow>(
    `SELECT DISTINCT ON (v.machine_id) ${VERSION_COLUMNS}
     FROM program_versions v LEFT JOIN users u ON u.id = v.created_by
     WHERE v.machine_id = ANY($1::uuid[]) ORDER BY v.machine_id, v.seq DESC`,
    [rows.map((r) => r.id)],
  );
  const byMachine = new Map(latest.rows.map((r) => [r.machine_id, toVersion(r)]));
  const states = await programStates(db, rows.map((r) => r.id));
  return rows.map((r) => {
    const m: MachineV6 = {
      id: r.id,
      publicSlug: r.public_slug,
      name: r.name,
      site: opt(r.site),
      line: opt(r.line),
      serial: opt(r.serial),
      description: opt(r.description),
      createdAt: iso(r.created_at),
      latestVersion: byMachine.get(r.id),
      documentCount: Number(r.document_count),
      programStatus: states.get(r.id),
    };
    // v0.17 retired / deletion pending
    if (r.retired_at) m.retired = { at: iso(r.retired_at), byName: r.retired_by_name ?? '-', ...(r.retired_reason ? { reason: r.retired_reason } : {}) };
    if (r.deletion_due_at && r.deletion_requested_at) {
      m.deletion = { requestedAt: iso(r.deletion_requested_at), dueAt: iso(r.deletion_due_at), byName: r.deletion_by_name ?? '-', reason: r.deletion_reason ?? '' };
      if (r.deletion_export_sha256) m.deletion.exportSha256 = r.deletion_export_sha256;
    }
    return m;
  });
}

export async function getMachine(db: Db, id: string): Promise<MachineV6> {
  if (!isUuid(id)) throw notFound('Machine');
  const [m] = await listMachines(db, undefined, id);
  if (!m) throw notFound('Machine');
  return m;
}

// ---------------------------------------------------------------- documents

export interface DocumentRow {
  id: string;
  machine_id: string;
  title: string;
  category: string;
  visibility: 'public' | 'internal';
  file_name: string;
  content_type: string;
  bytes: number | string;
  sha256: string;
  version: number;
  created_at: unknown;
  created_by_name: string;
  ai_generated?: boolean;
  ai_model?: string | null;
  reviewed_by_name?: string | null;
}

export const DOCUMENT_COLUMNS = `d.id, d.machine_id, d.title, d.category, d.visibility, d.file_name, d.content_type, d.bytes, d.sha256, d.version, d.created_at,
  coalesce(u.display_name, '-') AS created_by_name, d.ai_generated, d.ai_model,
  (SELECT display_name FROM users WHERE id = d.reviewed_by) AS reviewed_by_name`;

export function toDocument(r: DocumentRow): MachineDocument {
  return {
    id: r.id,
    machineId: r.machine_id,
    title: r.title,
    category: r.category,
    visibility: r.visibility,
    fileName: r.file_name,
    contentType: r.content_type,
    bytes: Number(r.bytes),
    sha256: r.sha256,
    version: Number(r.version),
    createdAt: iso(r.created_at),
    createdBy: r.created_by_name,
    ...(r.ai_generated ? { aiGenerated: true } : {}),
    ...(r.ai_model ? { aiModel: r.ai_model } : {}),
    ...(r.reviewed_by_name ? { reviewedBy: r.reviewed_by_name } : {}),
  };
}

/** Latest version of each document title, optionally public ones only. */
export async function listDocuments(db: Db, machineId: string, publicOnly = false): Promise<MachineDocument[]> {
  const { rows } = await db.query<DocumentRow>(
    `SELECT * FROM (
       SELECT DISTINCT ON (lower(d.title)) ${DOCUMENT_COLUMNS}
       FROM documents d LEFT JOIN users u ON u.id = d.created_by
       WHERE d.machine_id = $1 AND d.deleted_at IS NULL
       ORDER BY lower(d.title), d.version DESC
     ) x ${publicOnly ? "WHERE x.visibility = 'public'" : ''}
     ORDER BY x.category, lower(x.title)`,
    [machineId],
  );
  return rows.map(toDocument);
}

export async function getDocument(db: Db, id: string): Promise<MachineDocument> {
  if (!isUuid(id)) throw notFound('Document');
  const { rows } = await db.query<DocumentRow>(
    `SELECT ${DOCUMENT_COLUMNS} FROM documents d LEFT JOIN users u ON u.id = d.created_by WHERE d.id = $1 AND d.deleted_at IS NULL`,
    [id],
  );
  if (!rows[0]) throw notFound('Document');
  return toDocument(rows[0]);
}
