import { randomUUID } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type {
  AlarmCategory,
  AlarmDataset,
  AlarmFile,
  AlarmFileKind,
  AlarmOccurrence,
  Cone,
  EntryLink,
  OccurrenceLabel,
  StateConfig,
  StopCard,
} from '@technician/api-contract';
import { alarmCards, cone, type HmiAlarmInput } from '@technician/analysis';
import {
  analyse,
  importFile,
  type AlarmRecord,
  type AnalyseResult,
  type HmiAlarmDef,
  type LogbookPrior,
  type StopLabel,
  type StopListEntry,
  type TagSample,
} from '@technician/alarms';
import type { ProgramModel } from '@technician/program-model';
import type { Db } from './db.js';
import { audit } from './audit.js';
import { HttpError, notFound } from './errors.js';
import type { FileStore } from './fileStore.js';
import { isUuid } from './repo.js';
import type { VersionCache } from './versionCache.js';

/**
 * R2 alarm datasets: storage and the glue between the database, the program model
 * (@technician/analysis) and the offline alarm analysis (@technician/alarms).
 */

export const FILE_KINDS: AlarmFileKind[] = ['alarm-log', 'hmi-alarms', 'tag-log', 'stops'];
export const CATEGORIES: AlarmCategory[] = ['N1', 'N2', 'N3', 'N4', 'N5', 'X1', 'X2'];

// ---------------------------------------------------------------- blobs

function toBuffer(v: unknown): Buffer {
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  if (typeof v === 'string' && v.startsWith('\\x')) return Buffer.from(v.slice(2), 'hex');
  throw new Error('Unexpected blob value');
}
export const toBlob = (v: unknown): Buffer => gzipSync(Buffer.from(JSON.stringify(v), 'utf8'));
export const fromBlob = <T>(v: unknown): T => JSON.parse(gunzipSync(toBuffer(v)).toString('utf8')) as T;

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());
const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

// ---------------------------------------------------------------- datasets and files

interface DatasetRow {
  id: string;
  machine_id: string;
  version_id: string;
  name: string;
  timezone: string;
  states: unknown;
  analysed_at: unknown;
  summary: unknown;
  created_by_name: string;
  created_at: unknown;
}

interface FileRow {
  id: string;
  dataset_id: string;
  kind: AlarmFileKind;
  file_name: string;
  format: string;
  row_count: number;
  first_at: string | null;
  last_at: string | null;
  warnings: unknown;
  uploaded_at: unknown;
}

const FILE_COLUMNS = 'id, dataset_id, kind, file_name, format, row_count, first_at, last_at, warnings, uploaded_at';

function toFile(r: FileRow): AlarmFile {
  const f: AlarmFile = {
    id: r.id,
    kind: r.kind,
    fileName: r.file_name,
    format: r.format,
    rows: Number(r.row_count),
    warnings: json<string[]>(r.warnings) ?? [],
    uploadedAt: iso(r.uploaded_at),
  };
  if (r.first_at) f.firstAt = r.first_at;
  if (r.last_at) f.lastAt = r.last_at;
  return f;
}

function toDataset(r: DatasetRow, files: AlarmFile[]): AlarmDataset {
  const d: AlarmDataset = {
    id: r.id,
    machineId: r.machine_id,
    name: r.name,
    versionId: r.version_id,
    timezone: r.timezone,
    files,
    states: json<StateConfig>(r.states) ?? {},
    createdByName: r.created_by_name,
    createdAt: iso(r.created_at),
  };
  if (r.analysed_at) d.analysedAt = iso(r.analysed_at);
  if (r.summary) d.summary = json<NonNullable<AlarmDataset['summary']>>(r.summary);
  return d;
}

export async function listDatasets(db: Db, machineId: string): Promise<AlarmDataset[]> {
  const { rows } = await db.query<DatasetRow>('SELECT * FROM alarm_datasets WHERE machine_id = $1 ORDER BY created_at DESC, id', [machineId]);
  if (!rows.length) return [];
  const files = await db.query<FileRow>(`SELECT ${FILE_COLUMNS} FROM alarm_files WHERE dataset_id = ANY($1::uuid[]) ORDER BY uploaded_at, id`, [rows.map((r) => r.id)]);
  return rows.map((r) => toDataset(r, files.rows.filter((f) => f.dataset_id === r.id).map(toFile)));
}

export async function getDataset(db: Db, id: string): Promise<AlarmDataset> {
  if (!isUuid(id)) throw notFound('Alarm dataset');
  const { rows } = await db.query<DatasetRow>('SELECT * FROM alarm_datasets WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Alarm dataset');
  const files = await db.query<FileRow>(`SELECT ${FILE_COLUMNS} FROM alarm_files WHERE dataset_id = $1 ORDER BY uploaded_at, id`, [id]);
  return toDataset(rows[0], files.rows.map(toFile));
}

export interface DatasetRecords {
  records: AlarmRecord[];
  hmiAlarms: HmiAlarmDef[];
  tagLog: TagSample[];
  stopList: StopListEntry[];
}

/** Parsed records of a dataset's files, per kind, in upload order. */
export async function loadRecords(db: Db, datasetId: string, kinds: AlarmFileKind[] = FILE_KINDS): Promise<DatasetRecords> {
  const { rows } = await db.query<{ kind: AlarmFileKind; records: unknown }>(
    'SELECT kind, records FROM alarm_files WHERE dataset_id = $1 AND kind = ANY($2::text[]) ORDER BY uploaded_at, id',
    [datasetId, kinds],
  );
  const out: DatasetRecords = { records: [], hmiAlarms: [], tagLog: [], stopList: [] };
  for (const r of rows) {
    const recs = fromBlob<unknown[]>(r.records);
    if (r.kind === 'alarm-log') out.records.push(...(recs as AlarmRecord[]));
    else if (r.kind === 'hmi-alarms') out.hmiAlarms.push(...(recs as HmiAlarmDef[]));
    else if (r.kind === 'tag-log') out.tagLog.push(...(recs as TagSample[]));
    else out.stopList.push(...(recs as StopListEntry[]));
  }
  return out;
}

export const toHmiInputs = (defs: HmiAlarmDef[]): HmiAlarmInput[] =>
  defs.map((h) => ({ id: h.id, text: h.text, alarmClass: h.alarmClass, triggerTag: h.triggerTag ?? '', triggerBit: h.triggerBit }));

/** The machine's dataset to show alarm counts from: the latest analysed one, else the latest created. */
export async function latestDatasetId(db: Db, machineId: string): Promise<string | undefined> {
  const { rows } = await db.query<{ id: string }>(
    'SELECT id FROM alarm_datasets WHERE machine_id = $1 ORDER BY analysed_at DESC NULLS LAST, created_at DESC LIMIT 1',
    [machineId],
  );
  return rows[0]?.id;
}

// ---------------------------------------------------------------- labels

interface OccLabelRow {
  alarm_id: string;
  raised_at: string;
  category: AlarmCategory;
  cause: string | null;
  by_name: string;
  at: unknown;
}
interface StopLabelRow {
  stop_start: string;
  cause: string;
  by_name: string;
  at: unknown;
  logbook_entry_id: string | null;
}

export const occLabelKey = (alarmId: string, raisedAt: string) => `${alarmId}@${raisedAt}`;

function toOccLabel(r: OccLabelRow): OccurrenceLabel {
  const l: OccurrenceLabel = { category: r.category, byName: r.by_name, at: iso(r.at) };
  if (r.cause) l.cause = r.cause;
  return l;
}
function toStopLabel(r: StopLabelRow): StopLabel {
  const l: StopLabel = { cause: r.cause, byName: r.by_name, at: iso(r.at) };
  if (r.logbook_entry_id) l.logbookEntryId = r.logbook_entry_id;
  return l;
}

export async function loadLabels(db: Db, datasetId: string): Promise<{ occurrence: Map<string, OccurrenceLabel>; stop: Map<string, StopLabel> }> {
  const [o, s] = await Promise.all([
    db.query<OccLabelRow>('SELECT * FROM alarm_occurrence_labels WHERE dataset_id = $1', [datasetId]),
    db.query<StopLabelRow>('SELECT * FROM alarm_stop_labels WHERE dataset_id = $1', [datasetId]),
  ]);
  return {
    occurrence: new Map(o.rows.map((r) => [occLabelKey(r.alarm_id, r.raised_at), toOccLabel(r)])),
    stop: new Map(s.rows.map((r) => [r.stop_start, toStopLabel(r)])),
  };
}

export async function saveOccurrenceLabel(
  tx: Db,
  datasetId: string,
  occ: AlarmOccurrence,
  label: { category: AlarmCategory; cause?: string },
  by: { id?: string | null; displayName: string },
): Promise<OccurrenceLabel> {
  const { rows } = await tx.query<OccLabelRow>(
    `INSERT INTO alarm_occurrence_labels (dataset_id, alarm_id, raised_at, category, cause, by_id, by_name, at) VALUES ($1,$2,$3,$4,$5,$6,$7, now())
     ON CONFLICT (dataset_id, alarm_id, raised_at) DO UPDATE SET category = EXCLUDED.category, cause = EXCLUDED.cause, by_id = EXCLUDED.by_id, by_name = EXCLUDED.by_name, at = EXCLUDED.at
     RETURNING *`,
    [datasetId, occ.alarmId, occ.raisedAt, label.category, label.cause ?? null, by.id ?? null, by.displayName],
  );
  return toOccLabel(rows[0]!);
}

export async function saveStopLabel(
  tx: Db,
  datasetId: string,
  stopStart: string,
  cause: string,
  by: { id?: string | null; displayName: string },
  logbookEntryId: string | undefined,
): Promise<StopLabel> {
  const { rows } = await tx.query<StopLabelRow>(
    `INSERT INTO alarm_stop_labels (dataset_id, stop_start, cause, by_id, by_name, at, logbook_entry_id) VALUES ($1,$2,$3,$4,$5, now(), $6)
     ON CONFLICT (dataset_id, stop_start) DO UPDATE SET cause = EXCLUDED.cause, by_id = EXCLUDED.by_id, by_name = EXCLUDED.by_name, at = EXCLUDED.at,
       logbook_entry_id = coalesce(EXCLUDED.logbook_entry_id, alarm_stop_labels.logbook_entry_id)
     RETURNING *`,
    [datasetId, stopStart, cause, by.id ?? null, by.displayName, logbookEntryId ?? null],
  );
  return toStopLabel(rows[0]!);
}

// ---------------------------------------------------------------- program side: triggers, cones, priors

export interface ProgramContext {
  triggerKeyOf: (alarmId: string) => string | undefined;
  coneFor: (alarmId: string) => Cone | undefined;
  /** First code place writing an alarm's trigger (for logbook links). */
  firstWriterOf: (key: string) => { blockId: string; network: number } | undefined;
}

/**
 * Trigger keys per alarm id: the HMI alarm configuration (trigger tag + bit) wins, program alarms
 * (Classic message numbers, TIA Program_Alarm) fill in the rest. Cones come from the real program.
 */
export function programContext(model: ProgramModel, hmiAlarms: HmiAlarmDef[]): ProgramContext {
  const cards = alarmCards(model, toHmiInputs(hmiAlarms));
  const trig = new Map<string, string>();
  for (const c of cards) if (c.source === 'hmi' && c.trigger) trig.set(c.id, c.trigger.key);
  for (const c of cards) if (c.source === 'program' && c.trigger && !trig.has(c.id)) trig.set(c.id, c.trigger.key);
  const writerOf = new Map<string, { blockId: string; network: number }>();
  for (const c of cards) {
    const w = c.writers[0];
    if (c.trigger && w && !writerOf.has(c.trigger.key)) writerOf.set(c.trigger.key, { blockId: w.blockId, network: w.network });
  }
  const cones = new Map<string, Cone>();
  return {
    triggerKeyOf: (id) => trig.get(id),
    coneFor: (id) => {
      const key = trig.get(id);
      if (!key) return undefined;
      let c = cones.get(key);
      if (!c) cones.set(key, (c = cone(model, key, 4)));
      return c;
    },
    firstWriterOf: (key) => {
      const hit = writerOf.get(key);
      if (hit) return hit;
      const c = cone(model, key, 1);
      const w = c.root.writers[0];
      return w ? { blockId: w.blockId, network: w.network } : undefined;
    },
  };
}

/** Logbook entries of the machine linked to tags, blocks/networks or alarms, counted per key. */
export async function logbookPriors(db: Db, machineId: string): Promise<LogbookPrior[]> {
  const { rows } = await db.query<{ id: string; links: unknown }>(
    `SELECT e.id, r.links FROM logbook_entries e JOIN logbook_revisions r ON r.entry_id = e.id AND r.revision = e.head_revision
     WHERE e.machine_id = $1 AND r.links <> '[]'::jsonb ORDER BY e.occurred_at DESC, e.id`,
    [machineId],
  );
  const byKey = new Map<string, LogbookPrior>();
  for (const r of rows) {
    const keys = new Set<string>();
    for (const l of json<EntryLink[]>(r.links) ?? []) {
      if (l.kind === 'tag' || l.kind === 'block' || l.kind === 'alarm') keys.add(l.ref);
      else if (l.kind === 'network') keys.add(l.ref.replace(/#[^#]*$/, ''));
    }
    for (const k of keys) {
      let p = byKey.get(k);
      if (!p) byKey.set(k, (p = { key: k, count: 0, entryIds: [] }));
      p.count++;
      p.entryIds.push(r.id);
    }
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** Logbook entries of a machine linked to one operand key (tag cards). */
export async function logbookCountForKey(db: Db, machineId: string, key: string): Promise<number> {
  const { rows } = await db.query<{ n: string | number }>(
    `SELECT count(*) AS n FROM logbook_entries e JOIN logbook_revisions r ON r.entry_id = e.id AND r.revision = e.head_revision
     WHERE e.machine_id = $1 AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.links) l WHERE l->>'kind' = 'tag' AND l->>'ref' = $2)`,
    [machineId, key],
  );
  return Number(rows[0]?.n ?? 0);
}

// ---------------------------------------------------------------- analysis results

/** Results as stored: the package's AnalyseResult (ranking/pairing included). */
export type StoredResult = AnalyseResult;

export interface LoadedResult {
  result: StoredResult;
  occById: Map<string, AlarmOccurrence>;
  stopById: Map<string, StopCard>;
  /** Rule category and reason before any label. */
  rule: Map<string, { category: AlarmCategory; reason: string }>;
  counts: Map<string, number>;
}

/** Labels set after the analysis apply at once; the stored result keeps the rule's view. */
function applyOccLabel(lr: LoadedResult, o: AlarmOccurrence, l: OccurrenceLabel | undefined): void {
  const rule = lr.rule.get(o.id)!;
  if (!l) {
    delete o.label;
    o.category = rule.category;
    o.reason = rule.reason;
    return;
  }
  o.label = l;
  o.category = l.category;
  o.reason = l.category !== rule.category ? `Labelled ${l.category} by ${l.byName} (rule: ${rule.reason})` : rule.reason;
}

export function applyStopLabel(card: StopCard, l: StopLabel | undefined): void {
  if (l) card.label = l;
  else delete card.label;
}

export function setOccLabel(lr: LoadedResult, occId: string, l: OccurrenceLabel): AlarmOccurrence | undefined {
  const o = lr.occById.get(occId);
  if (o) applyOccLabel(lr, o, l);
  return o;
}

function link(result: StoredResult, labels: { occurrence: Map<string, OccurrenceLabel>; stop: Map<string, StopLabel> }): LoadedResult {
  const occById = new Map(result.occurrences.map((o) => [o.id, o]));
  // After a JSON round trip the stop windows are copies: point them at the shared occurrence objects.
  for (const card of result.stops) {
    card.window = card.window.map((o) => occById.get(o.id) ?? o);
    if (card.firstAlarm) card.firstAlarm = occById.get(card.firstAlarm.id) ?? card.firstAlarm;
  }
  const rule = new Map<string, { category: AlarmCategory; reason: string }>();
  const counts = new Map<string, number>();
  for (const o of result.occurrences) {
    // The stored result was computed with the labels known at that time: recover the rule's view.
    const m = o.label && /^Labelled \S+ by .* \(rule: (.*)\)$/s.exec(o.reason);
    const ruleCat = (m && (/^(N[1-5]|X[12])\b/.exec(m[1]!)?.[1] as AlarmCategory | undefined)) || (o.label ? undefined : o.category);
    rule.set(o.id, { category: ruleCat ?? o.category, reason: m ? m[1]! : o.reason });
    counts.set(o.alarmId, (counts.get(o.alarmId) ?? 0) + 1);
  }
  const lr: LoadedResult = { result, occById, stopById: new Map(result.stops.map((c) => [c.stop.id, c])), rule, counts };
  for (const o of result.occurrences) applyOccLabel(lr, o, labels.occurrence.get(occLabelKey(o.alarmId, o.raisedAt)));
  for (const c of result.stops) applyStopLabel(c, labels.stop.get(c.stop.start));
  return lr;
}

/** Analysis results per dataset, decompressed once and kept in a small LRU (results can be ~10k rows). */
export class AlarmResults {
  private readonly entries = new Map<string, Promise<LoadedResult | undefined>>();
  constructor(
    private readonly db: Db,
    private readonly max = 4,
  ) {}

  get(datasetId: string): Promise<LoadedResult | undefined> {
    let p = this.entries.get(datasetId);
    if (p) {
      this.entries.delete(datasetId);
      this.entries.set(datasetId, p);
      return p;
    }
    p = this.load(datasetId);
    this.entries.set(datasetId, p);
    p.catch(() => this.entries.delete(datasetId));
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
    return p;
  }

  forget(datasetId: string): void {
    this.entries.delete(datasetId);
  }

  private async load(datasetId: string): Promise<LoadedResult | undefined> {
    const { rows } = await this.db.query<{ data: unknown }>('SELECT data FROM alarm_results WHERE dataset_id = $1', [datasetId]);
    if (!rows[0]) return undefined;
    return link(fromBlob<StoredResult>(rows[0].data), await loadLabels(this.db, datasetId));
  }
}

/**
 * Run the deterministic analysis of a dataset and store the result (one gzip JSON blob).
 * Returns the summary written to the dataset row. Do not call inside a transaction.
 */
export async function runAnalysis(
  db: Db,
  versions: VersionCache,
  ds: AlarmDataset,
  /** Runs in the same transaction as the write (the audit event). */
  alsoInTx?: (tx: Db, summary: NonNullable<AlarmDataset['summary']>) => Promise<void>,
): Promise<NonNullable<AlarmDataset['summary']>> {
  // Read outside a transaction: the version cache queries through its own handle, and an embedded
  // PGlite would wait forever for a transaction this call holds open.
  const [data, labels, priors, version] = await Promise.all([
    loadRecords(db, ds.id),
    loadLabels(db, ds.id),
    logbookPriors(db, ds.machineId),
    versions.get(ds.versionId),
  ]);
  const ctx = programContext(version.model, data.hmiAlarms);
  const result = analyse({
    records: data.records,
    hmiAlarms: data.hmiAlarms,
    tagLog: data.tagLog,
    stopList: data.stopList,
    states: ds.states,
    coneFor: ctx.coneFor,
    triggerKeyOf: ctx.triggerKeyOf,
    logbookPriors: priors,
    labels,
    timezone: ds.timezone,
  });
  const summary = {
    occurrences: result.occurrences.length,
    stops: result.stops.length,
    x1: result.kpis.byCategory.X1 ?? 0,
    x2: result.kpis.byCategory.X2 ?? 0,
    hiddenShare: result.kpis.hiddenShare,
  };
  const blob = toBlob(result);
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO alarm_results (dataset_id, data, created_at) VALUES ($1, $2, now())
       ON CONFLICT (dataset_id) DO UPDATE SET data = EXCLUDED.data, created_at = EXCLUDED.created_at`,
      [ds.id, blob],
    );
    await tx.query('UPDATE alarm_datasets SET analysed_at = now(), summary = $1::jsonb WHERE id = $2', [JSON.stringify(summary), ds.id]);
    if (alsoInTx) await alsoInTx(tx, summary);
  });
  return summary;
}

// ---------------------------------------------------------------- import (route and seed)

function importAny(kind: AlarmFileKind, fileName: string, data: Buffer, timezone: string, fileId: string) {
  const opts = { timezone, fileId };
  switch (kind) {
    case 'alarm-log':
      return importFile('alarm-log', fileName, data, opts);
    case 'hmi-alarms':
      return importFile('hmi-alarms', fileName, data, opts);
    case 'tag-log':
      return importFile('tag-log', fileName, data, opts);
    case 'stops':
      return importFile('stops', fileName, data, opts);
  }
}

/**
 * Read one uploaded file, keep its bytes in the file store and its parsed records (gzip JSON)
 * in alarm_files, audited. Returns the file id. 422 when nothing could be read.
 */
export async function storeAlarmFile(
  db: Db,
  files: FileStore,
  ds: AlarmDataset,
  kind: AlarmFileKind,
  fileName: string,
  data: Buffer,
  actor: { id?: string | null; displayName: string },
): Promise<string> {
  const id = randomUUID();
  let imported;
  try {
    imported = importAny(kind, fileName, data, ds.timezone, id);
  } catch (e) {
    throw new HttpError(422, 'unreadable', `${fileName}: ${(e as Error).message}`);
  }
  const f = imported.file;
  if (!imported.records.length) throw new HttpError(422, 'unreadable', `${fileName}: no ${kind} rows recognised. ${f.warnings.join(' ')}`.trim());
  const sha256 = await files.put(data);
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO alarm_files (id, dataset_id, kind, file_name, format, row_count, first_at, last_at, warnings, sha256, bytes, records, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13)`,
      [id, ds.id, kind, fileName, f.format, f.rows, f.firstAt ?? null, f.lastAt ?? null, JSON.stringify(f.warnings ?? []), sha256, data.length, toBlob(imported.records), actor.id ?? null],
    );
    await audit(tx, actor, 'alarm-dataset.file', 'alarm-dataset', ds.id, `Uploaded ${kind} "${fileName}" (${f.rows} rows) to "${ds.name}"`, {
      fileId: id,
      kind,
      format: f.format,
      rows: f.rows,
      sha256,
      bytes: data.length,
    });
  });
  return id;
}
