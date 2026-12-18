import type { EntryInput, EntryLink, EntryPhoto, EntryStatus, EntryType, LogbookEntry, LogbookRevision } from '@technician/api-contract';
import { canonicalJson, type AuditActor } from './audit.js';
import type { ChangedSince } from './changedSince.js';
import type { Db } from './db.js';
import { badRequest, notFound } from './errors.js';
import { isUuid } from './repo.js';

/**
 * Machine logbook. An entry is a row in logbook_entries plus append-only rows in
 * logbook_revisions; logbook_entries.head_revision points at the current one.
 * Nothing here deletes or overwrites a revision.
 */

export const ENTRY_TYPES: EntryType[] = ['fault', 'fix', 'change', 'inspection', 'handover', 'note'];
export const ENTRY_STATUSES: EntryStatus[] = ['open', 'closed'];
const LINK_KINDS: EntryLink['kind'][] = ['block', 'tag', 'network', 'hardware', 'alarm', 'document'];
const MAX_LINKS = 50;

/**
 * v0.6 (sync contract): EntryInput and LogbookEntry gain `programChanged` = "this changed the PLC program"
 * (default true for type 'change', false otherwise). Not in the frozen r0 types, hence these local extensions.
 */
export type EntryInputV6 = EntryInput & { programChanged?: boolean };
/** detectedBy: 'checksum' marks the entry the drift check wrote itself (origin 'checksum-drift'). */
export type LogbookEntryV6 = LogbookEntry & { programChanged: boolean; detectedBy?: 'checksum' };
export type LogbookRevisionV6 = LogbookRevision & { programChanged: boolean };
export const defaultProgramChanged = (type: EntryType) => type === 'change';

/** Who wrote it when it is not a user (the drift check): shown as the author name. */
export interface SaveOptions {
  authorLabel?: string;
  /** Machine-written entries, e.g. 'checksum-drift' (not counted as a logged program change). */
  origin?: string;
}

/** The stored content of one revision, normalised so two saves can be compared. */
export interface EntryContent {
  type: EntryType;
  status: EntryStatus;
  title: string;
  body: string;
  occurredAt: string;
  downtimeMinutes: number | null;
  safety: boolean;
  links: EntryLink[];
  versionId: string | null;
  programChanged: boolean;
}

type Patch = Partial<EntryContent> & Pick<EntryContent, 'type' | 'title'>;

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());
const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

function cleanLinks(raw: unknown): EntryLink[] {
  if (!Array.isArray(raw)) throw badRequest('links must be a list');
  if (raw.length > MAX_LINKS) throw badRequest(`at most ${MAX_LINKS} links`);
  return raw.map((l) => {
    const x = l as Partial<EntryLink>;
    if (!x || !LINK_KINDS.includes(x.kind as EntryLink['kind'])) throw badRequest(`link kind must be one of ${LINK_KINDS.join(', ')}`);
    if (typeof x.ref !== 'string' || !x.ref || x.ref.length > 300) throw badRequest('link ref is required (max 300 characters)');
    if (x.label !== undefined && (typeof x.label !== 'string' || x.label.length > 300)) throw badRequest('link label: max 300 characters');
    if (x.versionId !== undefined && (typeof x.versionId !== 'string' || !isUuid(x.versionId))) throw badRequest('link versionId must be a version id');
    const link: EntryLink = { kind: x.kind!, ref: x.ref, label: x.label ?? x.ref };
    if (x.versionId) link.versionId = x.versionId;
    return link;
  });
}

/** Validate a PUT body. Omitted optional fields are left out (an update keeps their current value). */
export function parseInput(b: EntryInputV6 | undefined): { machineId: string; patch: Patch; baseRevision?: number } {
  if (!b || typeof b !== 'object') throw badRequest('body expected');
  if (typeof b.machineId !== 'string' || !isUuid(b.machineId)) throw badRequest('machineId is required');
  if (!ENTRY_TYPES.includes(b.type)) throw badRequest(`type must be one of ${ENTRY_TYPES.join(', ')}`);
  const title = typeof b.title === 'string' ? b.title.trim() : '';
  if (!title || title.length > 200) throw badRequest('title is required (max 200 characters)');
  const patch: Patch = { type: b.type, title };
  if (b.status !== undefined) {
    if (!ENTRY_STATUSES.includes(b.status)) throw badRequest('status must be open or closed');
    patch.status = b.status;
  }
  if (b.body !== undefined && b.body !== null) {
    if (typeof b.body !== 'string' || b.body.length > 20000) throw badRequest('body: text, max 20000 characters');
    patch.body = b.body;
  }
  if (b.occurredAt !== undefined && b.occurredAt !== null) {
    const t = typeof b.occurredAt === 'string' ? Date.parse(b.occurredAt) : NaN;
    if (Number.isNaN(t)) throw badRequest('occurredAt must be an ISO date');
    patch.occurredAt = new Date(t).toISOString();
  }
  if (b.downtimeMinutes !== undefined) {
    const d = b.downtimeMinutes as number | null;
    if (d !== null && (!Number.isInteger(d) || d < 0 || d > 1_000_000)) throw badRequest('downtimeMinutes must be a whole number of minutes');
    patch.downtimeMinutes = d;
  }
  if (b.safety !== undefined) {
    if (typeof b.safety !== 'boolean') throw badRequest('safety must be true or false');
    patch.safety = b.safety;
  }
  if (b.links !== undefined) patch.links = cleanLinks(b.links);
  if (b.versionId !== undefined) {
    if (b.versionId !== null && (typeof b.versionId !== 'string' || !isUuid(b.versionId))) throw badRequest('versionId must be a version id');
    patch.versionId = b.versionId ?? null;
  }
  if (b.programChanged !== undefined && b.programChanged !== null) {
    if (typeof b.programChanged !== 'boolean') throw badRequest('programChanged must be true or false');
    patch.programChanged = b.programChanged;
  }
  let baseRevision: number | undefined;
  if (b.baseRevision !== undefined && b.baseRevision !== null) {
    if (!Number.isInteger(b.baseRevision) || b.baseRevision < 0) throw badRequest('baseRevision must be a revision number');
    baseRevision = b.baseRevision;
  }
  return { machineId: b.machineId, patch, baseRevision };
}

interface RevisionRow {
  entry_id: string;
  revision: number;
  type: EntryType;
  status: EntryStatus;
  title: string;
  body: string;
  occurred_at: unknown;
  downtime_minutes: number | null;
  safety: boolean;
  links: unknown;
  version_id: string | null;
  program_changed: boolean | null;
  author_label: string | null;
  base_revision: number | null;
  conflict: boolean;
  author_id: string | null;
  author_name: string;
  created_at: unknown;
}

const toContent = (r: RevisionRow): EntryContent => ({
  type: r.type,
  status: r.status,
  title: r.title,
  body: r.body,
  occurredAt: iso(r.occurred_at),
  downtimeMinutes: r.downtime_minutes === null ? null : Number(r.downtime_minutes),
  safety: Boolean(r.safety),
  links: json<EntryLink[]>(r.links) ?? [],
  versionId: r.version_id,
  programChanged: r.program_changed === null || r.program_changed === undefined ? defaultProgramChanged(r.type) : Boolean(r.program_changed),
});

const sameContent = (a: EntryContent, b: EntryContent) => canonicalJson(a) === canonicalJson(b);

const REVISION_SELECT = `SELECT r.*, coalesce(u.display_name, r.author_label, '-') AS author_name
  FROM logbook_revisions r LEFT JOIN users u ON u.id = r.author_id`;

export interface SaveResult {
  outcome: 'created' | 'updated' | 'unchanged';
  revision: number;
  conflict: boolean;
  machineId: string;
  title: string;
}

/**
 * Create or update an entry (call inside a transaction).
 * - Unknown id: create revision 1.
 * - Same content as the head, or a repeat of a save already stored (same author and
 *   baseRevision, same content): nothing new is stored (idempotent offline sync).
 * - baseRevision older than the head: stored anyway as a new revision, marked conflict.
 */
export async function saveEntry(tx: Db, actor: AuditActor, id: string, body: EntryInputV6, opts: SaveOptions = {}): Promise<SaveResult> {
  if (!isUuid(id)) throw badRequest('Entry id must be a UUID');
  const { machineId, patch, baseRevision } = parseInput(body);
  const m = await tx.query('SELECT 1 FROM machines WHERE id = $1', [machineId]);
  if (!m.rows.length) throw notFound('Machine');
  if (patch.versionId) {
    const v = await tx.query('SELECT 1 FROM program_versions WHERE id = $1 AND machine_id = $2', [patch.versionId, machineId]);
    if (!v.rows.length) throw badRequest('versionId is not a version of this machine');
  }
  const authorId = actor?.id ?? null;
  const now = new Date().toISOString();

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO logbook_entries (id, machine_id, head_revision, occurred_at, created_by, created_by_label, origin) VALUES ($1, $2, 0, $3, $4, $5, $6)
     ON CONFLICT (id) DO NOTHING RETURNING id`,
    [id, machineId, patch.occurredAt ?? now, authorId, opts.authorLabel ?? null, opts.origin ?? null],
  );
  const { rows } = await tx.query<{ machine_id: string; head_revision: number }>('SELECT machine_id, head_revision FROM logbook_entries WHERE id = $1 FOR UPDATE', [id]);
  const entry = rows[0]!;
  if (entry.machine_id !== machineId) throw badRequest('An entry cannot move to another machine');
  const head = Number(entry.head_revision);

  let content: EntryContent;
  let conflict = false;
  if (inserted.rows.length || head === 0) {
    content = {
      status: 'open',
      body: '',
      occurredAt: now,
      downtimeMinutes: null,
      safety: false,
      links: [],
      versionId: null,
      ...patch,
      programChanged: patch.programChanged ?? defaultProgramChanged(patch.type),
    };
  } else {
    const headRow = (await tx.query<RevisionRow>(`${REVISION_SELECT} WHERE r.entry_id = $1 AND r.revision = $2`, [id, head])).rows[0]!;
    const before = toContent(headRow);
    content = { ...before, ...patch };
    // A changed type without an explicit choice takes the new type's default.
    if (patch.programChanged === undefined && patch.type !== before.type) content.programChanged = defaultProgramChanged(patch.type);
    if (baseRevision !== undefined && baseRevision > head) throw badRequest(`baseRevision ${baseRevision} does not exist (latest is ${head})`);
    if (sameContent(content, toContent(headRow))) return { outcome: 'unchanged', revision: head, conflict: false, machineId, title: content.title };
    // A retry of a save that is already stored (response lost on the way back).
    const repeats = await tx.query<RevisionRow>(
      `${REVISION_SELECT} WHERE r.entry_id = $1 AND r.base_revision IS NOT DISTINCT FROM $2 AND r.author_id IS NOT DISTINCT FROM $3`,
      [id, baseRevision ?? null, authorId],
    );
    if (repeats.rows.some((r) => sameContent(toContent(r), content))) return { outcome: 'unchanged', revision: head, conflict: false, machineId, title: content.title };
    conflict = baseRevision === undefined || baseRevision < head;
  }

  const revision = head + 1;
  await tx.query(
    `INSERT INTO logbook_revisions (entry_id, revision, type, status, title, body, occurred_at, downtime_minutes, safety, links, version_id, base_revision, conflict, author_id, created_at, program_changed, author_label)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16,$17)`,
    [
      id,
      revision,
      content.type,
      content.status,
      content.title,
      content.body,
      content.occurredAt,
      content.downtimeMinutes,
      content.safety,
      JSON.stringify(content.links),
      content.versionId,
      head === 0 ? null : (baseRevision ?? null),
      conflict,
      authorId,
      now,
      content.programChanged,
      authorId ? null : (opts.authorLabel ?? null),
    ],
  );
  await tx.query('UPDATE logbook_entries SET head_revision = $1, occurred_at = $2 WHERE id = $3', [revision, content.occurredAt, id]);
  return { outcome: head === 0 ? 'created' : 'updated', revision, conflict, machineId, title: content.title };
}

// ---------------------------------------------------------------- reading

export interface EntryFilter {
  machineId?: string;
  type?: string;
  status?: string;
  q?: string;
  linked?: string;
  before?: string;
  limit?: number;
  id?: string;
}

interface EntryRow extends RevisionRow {
  id: string;
  machine_id: string;
  entry_created_at: unknown;
  creator_name: string;
  creator_id: string | null;
  entry_origin: string | null;
}

export async function listEntries(db: Db, changed: ChangedSince, f: EntryFilter): Promise<LogbookEntryV6[]> {
  const params: unknown[] = [];
  const where: string[] = [];
  const add = (sql: (n: string) => string, v: unknown) => {
    params.push(v);
    where.push(sql(`$${params.length}`));
  };
  if (f.id) add((p) => `e.id = ${p}`, f.id);
  if (f.machineId) add((p) => `e.machine_id = ${p}`, f.machineId);
  if (f.type) {
    if (!ENTRY_TYPES.includes(f.type as EntryType)) throw badRequest('unknown type');
    add((p) => `r.type = ${p}`, f.type);
  }
  if (f.status) {
    if (!ENTRY_STATUSES.includes(f.status as EntryStatus)) throw badRequest('unknown status');
    add((p) => `r.status = ${p}`, f.status);
  }
  if (f.q) add((p) => `(r.title ILIKE ${p} OR r.body ILIKE ${p})`, `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  // A block filter also finds its network links (FB10 matches FB10#3).
  if (f.linked) {
    add(
      (p) => `EXISTS (SELECT 1 FROM jsonb_array_elements(r.links) l WHERE l->>'ref' = ${p} OR starts_with(l->>'ref', ${p} || '#'))`,
      f.linked,
    );
  }
  if (f.before) {
    const t = Date.parse(f.before);
    if (Number.isNaN(t)) throw badRequest('before must be an ISO date');
    add((p) => `e.occurred_at < ${p}`, new Date(t).toISOString());
  }
  params.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
  const { rows } = await db.query<EntryRow>(
    `SELECT e.id, e.machine_id, e.created_at AS entry_created_at, coalesce(cu.display_name, e.created_by_label, '-') AS creator_name, e.created_by AS creator_id, e.origin AS entry_origin,
            r.*, coalesce(ru.display_name, r.author_label, '-') AS author_name
     FROM logbook_entries e
     JOIN logbook_revisions r ON r.entry_id = e.id AND r.revision = e.head_revision
     LEFT JOIN users cu ON cu.id = e.created_by
     LEFT JOIN users ru ON ru.id = r.author_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY e.occurred_at DESC, e.created_at DESC, e.id
     LIMIT $${params.length}`,
    params,
  );
  return hydrate(db, changed, rows);
}

export async function getEntry(db: Db, changed: ChangedSince, id: string): Promise<LogbookEntryV6> {
  if (!isUuid(id)) throw notFound('Logbook entry');
  const [e] = await listEntries(db, changed, { id, limit: 1 });
  if (!e) throw notFound('Logbook entry');
  return e;
}

async function hydrate(db: Db, changed: ChangedSince, rows: EntryRow[]): Promise<LogbookEntryV6[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const machines = [...new Set(rows.map((r) => r.machine_id))];
  const [photos, acks, latest] = await Promise.all([
    db.query<PhotoRow>('SELECT * FROM logbook_photos WHERE entry_id = ANY($1::uuid[]) ORDER BY created_at, id', [ids]),
    db.query<{ entry_id: string; user_id: string; user_name: string; at: unknown }>(
      `SELECT a.entry_id, a.user_id, coalesce(u.display_name, '-') AS user_name, a.at FROM handover_acks a LEFT JOIN users u ON u.id = a.user_id
       WHERE a.entry_id = ANY($1::uuid[]) ORDER BY a.at`,
      [ids],
    ),
    db.query<{ machine_id: string; id: string }>(
      'SELECT DISTINCT ON (machine_id) machine_id, id FROM program_versions WHERE machine_id = ANY($1::uuid[]) ORDER BY machine_id, seq DESC',
      [machines],
    ),
  ]);
  const latestByMachine = new Map(latest.rows.map((r) => [r.machine_id, r.id]));
  const group = <T extends { entry_id: string }>(list: T[]) => {
    const m = new Map<string, T[]>();
    for (const x of list) m.set(x.entry_id, [...(m.get(x.entry_id) ?? []), x]);
    return m;
  };
  const photosBy = group(photos.rows);
  const acksBy = group(acks.rows);

  return Promise.all(
    rows.map(async (r): Promise<LogbookEntryV6> => {
      const c = toContent(r);
      return {
        id: r.id,
        machineId: r.machine_id,
        type: c.type,
        status: c.status,
        title: c.title,
        body: c.body,
        occurredAt: c.occurredAt,
        downtimeMinutes: c.downtimeMinutes ?? undefined,
        safety: c.safety,
        links: c.links,
        versionId: c.versionId ?? undefined,
        programChanged: c.programChanged,
        ...(r.entry_origin === 'checksum-drift' ? { detectedBy: 'checksum' as const } : {}),
        revision: Number(r.revision),
        authorName: r.creator_name,
        authorId: r.creator_id ?? undefined,
        createdAt: iso(r.entry_created_at),
        updatedAt: iso(r.created_at),
        updatedByName: r.author_name,
        photos: (photosBy.get(r.id) ?? []).map(toPhoto),
        acknowledgements: c.type === 'handover' ? (acksBy.get(r.id) ?? []).map((a) => ({ userId: a.user_id, userName: a.user_name, at: iso(a.at) })) : [],
        changedSince: await changed.forLinks(c.links, c.versionId ?? undefined, latestByMachine.get(r.machine_id)),
      };
    }),
  );
}

export async function listRevisions(db: Db, id: string): Promise<LogbookRevisionV6[]> {
  if (!isUuid(id)) throw notFound('Logbook entry');
  const { rows } = await db.query<RevisionRow>(`${REVISION_SELECT} WHERE r.entry_id = $1 ORDER BY r.revision`, [id]);
  if (!rows.length) throw notFound('Logbook entry');
  return rows.map(toRevision);
}

export function toRevision(r: RevisionRow): LogbookRevisionV6 {
  const c = toContent(r);
  return {
    revision: Number(r.revision),
    title: c.title,
    body: c.body,
    type: c.type,
    status: c.status,
    occurredAt: c.occurredAt,
    downtimeMinutes: c.downtimeMinutes ?? undefined,
    safety: c.safety,
    links: c.links,
    programChanged: c.programChanged,
    authorName: r.author_name,
    createdAt: iso(r.created_at),
    conflict: Boolean(r.conflict),
  };
}

// ---------------------------------------------------------------- photos

export interface PhotoRow {
  id: string;
  entry_id: string;
  sha256: string;
  file_name: string;
  content_type: string;
  bytes: number | string;
  created_at: unknown;
}

export const toPhoto = (p: PhotoRow): EntryPhoto => ({
  id: p.id,
  fileName: p.file_name,
  contentType: p.content_type,
  bytes: Number(p.bytes),
  createdAt: iso(p.created_at),
});

/** Every entry with all revisions, photos and acknowledgements (export). */
/** All logbook entries with revisions, photos and acknowledgements; v0.17: of one machine only when machineId is given. */
export async function exportLogbook(db: Db, machineId?: string) {
  const one = machineId ? [machineId] : [];
  const entries = await db.query<{ id: string; machine_id: string; head_revision: number; created_at: unknown; creator_name: string }>(
    `SELECT e.id, e.machine_id, e.head_revision, e.created_at, coalesce(u.display_name, e.created_by_label, '-') AS creator_name
     FROM logbook_entries e LEFT JOIN users u ON u.id = e.created_by ${machineId ? 'WHERE e.machine_id = $1' : ''} ORDER BY e.created_at, e.id`,
    one,
  );
  const ofMachine = (alias: string) => (machineId ? ` WHERE ${alias}.entry_id IN (SELECT id FROM logbook_entries WHERE machine_id = $1)` : '');
  const revisions = await db.query<RevisionRow>(`${REVISION_SELECT}${ofMachine('r')} ORDER BY r.entry_id, r.revision`, one);
  const photos = await db.query<PhotoRow>(`SELECT * FROM logbook_photos p${ofMachine('p')} ORDER BY created_at, id`, one);
  const acks = await db.query<{ entry_id: string; user_name: string; at: unknown }>(
    `SELECT a.entry_id, coalesce(u.display_name, '-') AS user_name, a.at FROM handover_acks a LEFT JOIN users u ON u.id = a.user_id${ofMachine('a')} ORDER BY a.at`,
    one,
  );
  return {
    photos: photos.rows,
    entries: entries.rows.map((e) => ({
      id: e.id,
      machineId: e.machine_id,
      revision: Number(e.head_revision),
      authorName: e.creator_name,
      createdAt: iso(e.created_at),
      revisions: revisions.rows
        .filter((r) => r.entry_id === e.id)
        .map((r) => ({ ...toRevision(r), versionId: r.version_id ?? undefined, baseRevision: r.base_revision ?? undefined })),
      photos: photos.rows.filter((p) => p.entry_id === e.id).map((p) => ({ ...toPhoto(p), sha256: p.sha256 })),
      acknowledgements: acks.rows.filter((a) => a.entry_id === e.id).map((a) => ({ userName: a.user_name, at: iso(a.at) })),
    })),
  };
}
