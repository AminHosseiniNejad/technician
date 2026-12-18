/**
 * F1 live: capture around a PLC alarm, built on request from the stored samples (kept for the machine's retention):
 * the trigger and its condition cone from 30 s before to 10 s after the alarm, and the cone evaluated with the last
 * known value of every tag at the alarm time. Deterministic; it never guesses a value that was not sampled.
 */
import type { AlarmCapture, AlarmCard, PlcEvent, SampleSeries } from '@technician/api-contract';
import { cone, evaluateCone, type RecordedValue } from '@technician/analysis';
import type { Db } from '../db.js';
import { notFound } from '../errors.js';
import type { VersionCache } from '../versionCache.js';
import type { AlarmResults } from '../alarmStore.js';
import { getConfigRow, machineAlarmCards, resolveVersionId } from './service.js';

export const CAPTURE_BEFORE_MS = 30_000;
export const CAPTURE_AFTER_MS = 10_000;
const MAX_KEYS = 60;

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').replace(/\s*\(cleared\)$/, '').trim();

/** Program/HMI alarm for a PLC event: same id, else same text, else the event text starts with the alarm text. */
export function matchAlarm(cards: AlarmCard[], e: Pick<PlcEvent, 'id' | 'text'>): AlarmCard | undefined {
  const id = norm(e.id);
  const text = norm(e.text);
  return (
    cards.find((c) => norm(c.id) === id) ??
    cards.find((c) => norm(c.text) === text) ??
    cards.find((c) => c.text.trim().length >= 8 && text.startsWith(norm(c.text)))
  );
}

interface SampleRow {
  key: string;
  t: unknown;
  value: unknown;
  quality: string;
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());

export async function buildCapture(deps: { db: Db; versions: VersionCache; alarmResults: AlarmResults }, machineId: string, event: PlcEvent): Promise<AlarmCapture> {
  const at = Date.parse(event.sourceTime);
  const from = new Date(at - CAPTURE_BEFORE_MS).toISOString();
  const to = new Date(at + CAPTURE_AFTER_MS).toISOString();
  const row = await getConfigRow(deps.db, machineId);
  const notes: string[] = [];
  const out: AlarmCapture = { event, from, to, samplingMs: row?.sampling_ms ?? 1000, series: [], notes };

  const vid = row ? await resolveVersionId(deps.db, row) : (await deps.db.query<{ id: string }>('SELECT id FROM program_versions WHERE machine_id = $1 ORDER BY seq DESC LIMIT 1', [machineId])).rows[0]?.id;
  if (!vid) {
    notes.push('No program version is stored for this machine, so the alarm cannot be linked to logic.');
    return out;
  }
  const version = await deps.versions.get(vid);
  const card = event.kind === 'alarm' ? matchAlarm(await machineAlarmCards(deps, machineId, version), event) : undefined;
  if (!card) {
    notes.push('The event could not be matched to an alarm in the program or HMI export (by id or text).');
    return out;
  }
  out.alarm = { id: card.id, text: card.text };
  if (!card.trigger) {
    notes.push('The alarm has no known trigger tag in the export, so there is no condition cone to show.');
    return out;
  }
  out.alarm.trigger = card.trigger;

  const c = cone(version.model, card.trigger.key, 4);
  const keys = [card.trigger.key, ...c.leaves.map((l) => l.key)].slice(0, MAX_KEYS);
  if (c.leaves.length + 1 > MAX_KEYS) notes.push(`The cone has ${c.leaves.length} conditions; the first ${MAX_KEYS - 1} are shown.`);

  // the last value at or before the window start (so a flat signal still has a line) plus everything in the window
  const before = await deps.db.query<SampleRow>(
    `SELECT DISTINCT ON (key) key, t, value, quality FROM samples WHERE machine_id = $1 AND key = ANY($2::text[]) AND t <= $3 ORDER BY key, t DESC`,
    [machineId, keys, from],
  );
  const inside = await deps.db.query<SampleRow>(
    `SELECT key, t, value, quality FROM samples WHERE machine_id = $1 AND key = ANY($2::text[]) AND t > $3 AND t <= $4 ORDER BY t, seq`,
    [machineId, keys, from, to],
  );
  const byKey = new Map<string, SampleRow[]>();
  for (const r of [...before.rows, ...inside.rows]) {
    let l = byKey.get(r.key);
    if (!l) byKey.set(r.key, (l = []));
    l.push(r);
  }
  const good = (r: SampleRow) => r.quality.startsWith('Good');
  const valueAt = new Map<string, RecordedValue>();
  const series: SampleSeries[] = [];
  const unsampled: string[] = [];
  const labels = new Map<string, string>([[c.root.key, c.root.label], ...c.leaves.map((l) => [l.key, l.label] as [string, string])]);
  const label = (k: string) => labels.get(k) ?? k.replace(/^(tag|db|addr|local):/, '');
  for (const k of keys) {
    const rows = byKey.get(k) ?? [];
    if (!rows.length) {
      unsampled.push(label(k));
      continue;
    }
    series.push({
      key: k,
      label: label(k),
      points: rows.map((r) => ({ t: Date.parse(iso(r.t)) < Date.parse(from) ? from : iso(r.t), v: good(r) && (typeof r.value === 'boolean' || typeof r.value === 'number') ? r.value : null })),
    });
    const last = rows.filter((r) => Date.parse(iso(r.t)) <= at && good(r)).pop();
    if (last) valueAt.set(k, last.value as RecordedValue);
  }
  out.series = series;
  if (unsampled.length) notes.push(`No samples in the window for: ${unsampled.slice(0, 10).join(', ')}${unsampled.length > 10 ? ` and ${unsampled.length - 10} more` : ''}. They were not being sampled by the gateway then.`);
  notes.push(`Values are samples every ${out.samplingMs} ms or on change; a pulse shorter than that is invisible. Edges, timers, counters and calls are shown as "not decidable".`);

  const ev = evaluateCone(version.model, card.trigger.key, valueAt);
  out.evaluation = {
    key: ev.key,
    label: ev.label,
    value: (ev.value ?? null) as never,
    writers: ev.writers.map((w) => (w.result === undefined ? { blockId: w.blockId, network: w.network, kind: w.kind, text: w.text } : { ...w, result: w.result })),
    conditions: ev.conditions.map((x) => {
      const o: NonNullable<AlarmCapture['evaluation']>['conditions'][number] = { key: x.key, label: x.label, negated: x.negated, depth: x.depth, value: (x.value ?? null) as never };
      if (x.fulfilled !== undefined) o.fulfilled = x.fulfilled;
      if (x.channel) o.channel = x.channel;
      return o;
    }),
    missing: ev.missing,
    truncated: ev.truncated,
  };
  return out;
}

export async function eventBySeq(db: Db, machineId: string, seq: number): Promise<PlcEvent> {
  const { rows } = await db.query<{ seq: string | number; kind: 'alarm' | 'diagnostic'; event_id: string; text: string; severity: number | null; state: string | null; source_time: unknown; server_time: unknown; hardware_id: string | null }>(
    'SELECT * FROM plc_events WHERE machine_id = $1 AND seq = $2 ORDER BY received_at DESC LIMIT 1',
    [machineId, seq],
  );
  const r = rows[0];
  if (!r) throw notFound('Event');
  const e: PlcEvent = { seq: Number(r.seq), kind: r.kind, id: r.event_id, text: r.text, sourceTime: iso(r.source_time), serverTime: iso(r.server_time) };
  if (r.severity !== null) e.severity = r.severity;
  if (r.state === 'raised' || r.state === 'cleared' || r.state === 'acked') e.state = r.state;
  if (r.hardware_id) e.hardwareId = r.hardware_id;
  return e;
}
