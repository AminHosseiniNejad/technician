/**
 * Importers: bytes of one uploaded file -> detected format + records. Pure: no I/O.
 *
 * alarm-log:  WinCC Comfort/Advanced CSV ("Time_ms";"MsgProc";"StateAfter";"MsgClass";"MsgNumber";
 *             "Var1".."Var8";"TimeString";"MsgText";"PLC"), WinCC flexible CSV (same without PLC),
 *             WinCC Unified CSV (English/German headers, one row per alarm instance or per state change),
 *             generic CSV (time;id;text;state;class), with or without a header row.
 * hmi-alarms: id, text, class, trigger tag, trigger bit (TIA/WinCC export saved as CSV).
 * tag-log:    WinCC tag logging ("VarName;TimeString;VarValue;Validity;Time_ms"), generic long
 *             (time;tag;value) or wide (time;tagA;tagB...) CSV.
 * stops:      start;end;planned;cause.
 *
 * Bytes: UTF-8 / UTF-16 (BOM or sniffed) else Windows-1252; separators ';' ',' tab.
 * Times: local wall clock in the dataset zone -> UTC; TimeString is preferred over Time_ms.
 * Rows in the repeated autumn hour are flagged 'dst-ambiguous', rows going back in time 'out-of-order'.
 */
import type { AlarmFileKind } from '@technician/api-contract';
import { decodeBytes, findColumn, parseCsv } from './util.js';
import { detectDateOrder, localToUtc, parseTimeMs, parseTimeString, type DateOrder } from './time.js';
import type {
  AlarmRecord,
  HmiAlarmDef,
  ImportOptions,
  ImportResult,
  StopListEntry,
  TagSample,
  TimeFlag,
} from './types.js';

type Bytes = Uint8Array | ArrayBuffer | string;

export function importFile(kind: 'alarm-log', fileName: string, bytes: Bytes, opts: ImportOptions): ImportResult<AlarmRecord>;
export function importFile(kind: 'hmi-alarms', fileName: string, bytes: Bytes, opts: ImportOptions): ImportResult<HmiAlarmDef>;
export function importFile(kind: 'tag-log', fileName: string, bytes: Bytes, opts: ImportOptions): ImportResult<TagSample>;
export function importFile(kind: 'stops', fileName: string, bytes: Bytes, opts: ImportOptions): ImportResult<StopListEntry>;
export function importFile(
  kind: AlarmFileKind,
  fileName: string,
  bytes: Bytes,
  opts: ImportOptions,
): ImportResult<AlarmRecord | HmiAlarmDef | TagSample | StopListEntry>;
export function importFile(
  kind: AlarmFileKind,
  fileName: string,
  bytes: Bytes,
  opts: ImportOptions,
): ImportResult<AlarmRecord | HmiAlarmDef | TagSample | StopListEntry> {
  const { text, encoding } = decodeBytes(bytes);
  const rows = parseCsv(text);
  switch (kind) {
    case 'alarm-log':
      return importAlarmLog(fileName, rows, encoding, opts);
    case 'hmi-alarms':
      return importHmiAlarms(fileName, rows, encoding);
    case 'tag-log':
      return importTagLog(fileName, rows, encoding, opts);
    case 'stops':
      return importStopList(fileName, rows, encoding, opts);
    default:
      throw new Error(`Unknown file kind: ${String(kind)}`);
  }
}

// ================================================================ time resolution

interface RawTime {
  /** Wall-clock ms in the dataset zone, or an absolute instant. */
  wall?: number;
  utc?: number;
}

/** Read a time from a TimeString cell, falling back to a Time_ms cell. */
function readTime(timeString: string | undefined, timeMs: string | undefined, order: DateOrder): RawTime | undefined {
  if (timeString) {
    const p = parseTimeString(timeString, order);
    if (p) {
      if ('utc' in p) return { utc: p.utc };
      // TimeString has whole seconds only: take the milliseconds from Time_ms when it is the same second.
      const w = timeMs ? parseTimeMs(timeMs) : undefined;
      if (w !== undefined && p.wall % 1000 === 0 && Math.floor(w / 1000) * 1000 === p.wall) return { wall: w };
      return { wall: p.wall };
    }
  }
  if (timeMs) {
    const w = parseTimeMs(timeMs);
    if (w !== undefined) return { wall: w };
  }
  return undefined;
}

/**
 * Resolve the primary time of each row to UTC, walking the rows in chronological file order
 * (files written newest-first are walked backwards) so the repeated autumn hour is read from order.
 */
function resolvePrimary(times: (RawTime | undefined)[], tz: string): { utc: (number | undefined)[]; flags: (TimeFlag | undefined)[] } {
  const approx = times.map((t) => (t ? (t.utc ?? t.wall!) : undefined));
  let asc = 0;
  let desc = 0;
  let prev: number | undefined;
  for (const a of approx) {
    if (a === undefined) continue;
    if (prev !== undefined) {
      if (a > prev) asc++;
      else if (a < prev) desc++;
    }
    prev = a;
  }
  const descending = desc > asc * 2 && desc > 2;
  const order = times.map((_, i) => i);
  if (descending) order.reverse();
  const utc: (number | undefined)[] = new Array(times.length).fill(undefined);
  const flags: (TimeFlag | undefined)[] = new Array(times.length).fill(undefined);
  let prevUtc: number | undefined;
  for (const i of order) {
    const t = times[i];
    if (!t) continue;
    let u: number;
    let flag: TimeFlag | undefined;
    if (t.utc !== undefined) u = t.utc;
    else {
      const r = localToUtc(t.wall!, tz, prevUtc);
      u = r.utc;
      if (r.ambiguous) flag = 'dst-ambiguous';
    }
    if (prevUtc !== undefined && u < prevUtc - 1000) flag = 'out-of-order';
    utc[i] = u;
    flags[i] = flag;
    prevUtc = u;
  }
  return { utc, flags };
}

function resolveSecondary(t: RawTime | undefined, tz: string, after: number | undefined): { utc?: number; flag?: TimeFlag } {
  if (!t) return {};
  if (t.utc !== undefined) return { utc: t.utc };
  const r = localToUtc(t.wall!, tz, after);
  return { utc: r.utc, flag: r.ambiguous ? 'dst-ambiguous' : undefined };
}

const iso = (u: number) => new Date(u).toISOString();

function span(utcs: (number | undefined)[]): { firstAt?: string; lastAt?: string } {
  let lo = Infinity;
  let hi = -Infinity;
  for (const u of utcs) {
    if (u === undefined) continue;
    if (u < lo) lo = u;
    if (u > hi) hi = u;
  }
  return lo === Infinity ? {} : { firstAt: iso(lo), lastAt: iso(hi) };
}

function flagWarnings(flags: (TimeFlag | undefined)[], warnings: string[]): void {
  const dst = flags.filter((f) => f === 'dst-ambiguous').length;
  const ooo = flags.filter((f) => f === 'out-of-order').length;
  if (dst) warnings.push(`${dst} row(s) in the repeated autumn hour (DST); resolved from row order`);
  if (ooo) warnings.push(`${ooo} row(s) out of time order (clock change or drift)`);
}

// ================================================================ alarm log

const OVERFLOW_RE = /buffer\s*overflow|overflow|überlauf|uberlauf|överfyll|overfyll|puffer\s*voll|buffer\s*full|bufferten?\s*full/i;

export function isOverflowText(text: string): boolean {
  return OVERFLOW_RE.test(text);
}

const WINCC_CLASSES: Record<string, string> = {
  '0': 'Alarm',
  '1': 'Errors',
  '2': 'Warnings',
  '3': 'System',
  '4': 'Diagnosis',
};

/** Free-text or numeric state -> event. */
export function stateToEvent(raw: string | undefined): AlarmRecord['event'] | undefined {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v) return undefined;
  if (v === '1') return 'raise';
  if (v === '0') return 'clear';
  if (v === '2' || v === '3') return 'ack';
  if (/ack|quitt|kvitt|confirm|bestätigt|^q$|^cq$|^kq$/.test(v)) return 'ack';
  if (/clear|went|gehend|gegangen|går|gar|gått|inactive|inaktiv|normal|reset|^out$|^off$|^g$|^0$/.test(v)) return 'clear';
  if (/rais|came|kommend|gekommen|kommer|^kom|active|aktiv|^in$|^on$|^c$|^k$|^set$|incoming/.test(v)) return 'raise';
  return undefined;
}

function importAlarmLog(fileName: string, rows: string[][], encoding: string, opts: ImportOptions): ImportResult<AlarmRecord> {
  const warnings: string[] = [];
  if (encoding !== 'utf-8' && encoding !== 'string') warnings.push(`Decoded as ${encoding}`);
  if (!rows.length) return emptyResult('alarm-log', fileName, 'empty', ['File is empty']);
  const header = rows[0]!;
  const has = (names: string[]) => findColumn(header, names) >= 0;

  if (has(['stateafter']) && (has(['msgnumber']) || has(['time_ms']))) {
    return importWinccClassic(fileName, header, rows.slice(1), warnings, opts);
  }
  const raiseCol = findColumn(header, ['raise time', 'raised', 'raisetime', 'came in', 'kommend', 'kommt', 'kommer', 'came', 'incoming']);
  if (raiseCol >= 0) return importUnifiedInstances(fileName, header, rows.slice(1), warnings, opts);
  if (has(['modification time', 'änderungszeit']) && has(['event text', 'meldetext', 'alarm text', 'name'])) {
    const r = importGeneric(fileName, header, rows.slice(1), warnings, opts, true);
    if (r) return { ...r, file: { ...r.file, format: 'wincc-unified-csv' } };
  }
  return importGeneric(fileName, header, rows.slice(1), warnings, opts, true) ?? importGeneric(fileName, undefined, rows, warnings, opts, false)!;
}

function emptyResult<R>(kind: AlarmFileKind, fileName: string, format: string, warnings: string[]): ImportResult<R> {
  return { file: { kind, fileName, format, rows: 0, warnings }, records: [] };
}

function importWinccClassic(
  fileName: string,
  header: string[],
  data: string[][],
  warnings: string[],
  opts: ImportOptions,
): ImportResult<AlarmRecord> {
  const c = {
    timeMs: findColumn(header, ['time_ms']),
    state: findColumn(header, ['stateafter']),
    cls: findColumn(header, ['msgclass']),
    num: findColumn(header, ['msgnumber']),
    ts: findColumn(header, ['timestring']),
    text: findColumn(header, ['msgtext']),
    plc: findColumn(header, ['plc']),
  };
  const format = c.plc >= 0 ? 'wincc-advanced-csv' : 'wincc-flexible-csv';
  const order = detectDateOrder(data.slice(0, 500).map((r) => r[c.ts] ?? ''));
  const times = data.map((r) => readTime(r[c.ts], r[c.timeMs], order));
  const { utc, flags } = resolvePrimary(times, opts.timezone);
  const records: AlarmRecord[] = [];
  let badTime = 0;
  const unknownStates = new Set<string>();
  data.forEach((r, i) => {
    const u = utc[i];
    if (u === undefined) {
      badTime++;
      return;
    }
    const sa = (r[c.state] ?? '').trim();
    const event: AlarmRecord['event'] | undefined =
      sa === '1' ? 'raise' : sa === '0' ? 'clear' : sa === '2' || sa === '3' ? 'ack' : stateToEvent(sa);
    if (!event) {
      unknownStates.add(sa);
      return;
    }
    const clsRaw = (r[c.cls] ?? '').trim();
    const alarmClass = WINCC_CLASSES[clsRaw] ?? (clsRaw ? (/^\d+$/.test(clsRaw) ? `Class ${clsRaw}` : clsRaw) : undefined);
    const num = (r[c.num] ?? '').trim();
    const text = (r[c.text] ?? '').trim();
    const alarmId = alarmClass === 'System' ? `S${num}` : num;
    const rec: AlarmRecord = { row: i + 1, alarmId, text, event, at: iso(u) };
    if (opts.fileId) rec.fileId = opts.fileId;
    if (alarmClass) rec.alarmClass = alarmClass;
    if (flags[i]) rec.timeFlag = flags[i];
    if (isOverflowText(text)) rec.overflow = true;
    const plc = c.plc >= 0 ? (r[c.plc] ?? '').trim() : '';
    if (plc) rec.plc = plc;
    records.push(rec);
  });
  if (badTime) warnings.push(`${badTime} row(s) with an unreadable time were skipped`);
  if (unknownStates.size) warnings.push(`Unknown StateAfter value(s) skipped: ${[...unknownStates].join(', ')}`);
  flagWarnings(flags, warnings);
  return { file: { kind: 'alarm-log', fileName, format, rows: data.length, ...span(utc), warnings }, records };
}

function importUnifiedInstances(
  fileName: string,
  header: string[],
  data: string[][],
  warnings: string[],
  opts: ImportOptions,
): ImportResult<AlarmRecord> {
  const c = {
    id: findColumn(header, ['id', 'alarm id', 'alarmid', 'nummer', 'number', 'nr', 'name']),
    name: findColumn(header, ['name']),
    text: findColumn(header, ['event text', 'alarm text', 'meldetext', 'larmtext', 'text', 'message']),
    raise: findColumn(header, ['raise time', 'raised', 'raisetime', 'came in', 'kommend', 'kommt', 'kommer', 'came', 'incoming']),
    clear: findColumn(header, ['clear time', 'cleared', 'cleartime', 'went out', 'gehend', 'geht', 'går', 'went', 'outgoing']),
    ack: findColumn(header, ['acknowledgment time', 'acknowledgement time', 'acknowledged', 'ack time', 'quittiert', 'quittierzeit', 'kvitterad']),
    cls: findColumn(header, ['alarm class', 'class', 'meldeklasse', 'larmklass', 'klass']),
  };
  if (c.id < 0) c.id = c.name;
  const sample = data.slice(0, 500).flatMap((r) => [r[c.raise] ?? '', r[c.clear] ?? '']);
  const order = detectDateOrder(sample);
  const raw = data.map((r) => readTime(r[c.raise], undefined, order));
  const { utc, flags } = resolvePrimary(raw, opts.timezone);
  const records: AlarmRecord[] = [];
  let badTime = 0;
  data.forEach((r, i) => {
    const u = utc[i];
    if (u === undefined) {
      badTime++;
      return;
    }
    const text = (r[c.text] ?? '').trim();
    const alarmId = (r[c.id] ?? '').trim() || text;
    const alarmClass = c.cls >= 0 ? (r[c.cls] ?? '').trim() || undefined : undefined;
    const base = (event: AlarmRecord['event'], at: number, flag?: TimeFlag): AlarmRecord => {
      const rec: AlarmRecord = { row: i + 1, alarmId, text, event, at: iso(at) };
      if (opts.fileId) rec.fileId = opts.fileId;
      if (alarmClass) rec.alarmClass = alarmClass;
      if (flag) rec.timeFlag = flag;
      if (isOverflowText(text)) rec.overflow = true;
      return rec;
    };
    records.push(base('raise', u, flags[i]));
    const cl = resolveSecondary(readTime(c.clear >= 0 ? r[c.clear] : undefined, undefined, order), opts.timezone, u);
    if (cl.utc !== undefined) records.push(base('clear', cl.utc, cl.flag));
    const ak = resolveSecondary(readTime(c.ack >= 0 ? r[c.ack] : undefined, undefined, order), opts.timezone, u);
    if (ak.utc !== undefined) records.push(base('ack', ak.utc, ak.flag));
  });
  if (badTime) warnings.push(`${badTime} row(s) with an unreadable raise time were skipped`);
  flagWarnings(flags, warnings);
  return {
    file: { kind: 'alarm-log', fileName, format: 'wincc-unified-csv', rows: data.length, ...span(records.map((r) => Date.parse(r.at))), warnings },
    records,
  };
}

/** time;id;text;state;class — with a header (any order, lenient names) or positional without one. */
function importGeneric(
  fileName: string,
  header: string[] | undefined,
  data: string[][],
  warnings: string[],
  opts: ImportOptions,
  requireHeader: boolean,
): ImportResult<AlarmRecord> | undefined {
  let c: { time: number; id: number; text: number; state: number; cls: number };
  if (header) {
    c = {
      time: findColumn(header, ['time', 'timestamp', 'timestring', 'modification time', 'änderungszeit', 'date', 'datum', 'zeit', 'tid', 'tidpunkt']),
      id: findColumn(header, ['id', 'alarm id', 'alarmid', 'msgnumber', 'number', 'nummer', 'nr', 'name']),
      text: findColumn(header, ['text', 'event text', 'alarm text', 'msgtext', 'meldetext', 'larmtext', 'message']),
      state: findColumn(header, ['state', 'status', 'event', 'zustand', 'tillstånd', 'tillstand', 'stateafter']),
      cls: findColumn(header, ['class', 'alarm class', 'meldeklasse', 'klass', 'larmklass', 'msgclass']),
    };
    if (c.time < 0 || (c.id < 0 && c.text < 0)) {
      if (requireHeader) return undefined;
    }
  } else {
    c = { time: 0, id: 1, text: 2, state: 3, cls: 4 };
    warnings.push('No recognised header; read as time;id;text;state;class');
  }
  if (header && c.time < 0) return undefined;
  const order = detectDateOrder(data.slice(0, 500).map((r) => r[c.time] ?? ''));
  const times = data.map((r) => readTime(r[c.time], undefined, order));
  const { utc, flags } = resolvePrimary(times, opts.timezone);
  const records: AlarmRecord[] = [];
  let badTime = 0;
  data.forEach((r, i) => {
    const u = utc[i];
    if (u === undefined) {
      badTime++;
      return;
    }
    const text = c.text >= 0 ? (r[c.text] ?? '').trim() : '';
    const alarmId = (c.id >= 0 ? (r[c.id] ?? '').trim() : '') || text;
    if (!alarmId) return;
    const event = c.state >= 0 ? (stateToEvent(r[c.state]) ?? 'raise') : 'raise';
    const rec: AlarmRecord = { row: i + 1, alarmId, text, event, at: iso(u) };
    if (opts.fileId) rec.fileId = opts.fileId;
    const cls = c.cls >= 0 ? (r[c.cls] ?? '').trim() : '';
    if (cls) rec.alarmClass = cls;
    if (flags[i]) rec.timeFlag = flags[i];
    if (isOverflowText(text)) rec.overflow = true;
    records.push(rec);
  });
  if (badTime) warnings.push(`${badTime} row(s) with an unreadable time were skipped`);
  if (c.state < 0) warnings.push('No state column: every row read as a raise');
  flagWarnings(flags, warnings);
  return { file: { kind: 'alarm-log', fileName, format: 'generic-csv', rows: data.length, ...span(utc), warnings }, records };
}

// ================================================================ HMI alarm configuration

function importHmiAlarms(fileName: string, rows: string[][], encoding: string): ImportResult<HmiAlarmDef> {
  const warnings: string[] = [];
  if (encoding !== 'utf-8' && encoding !== 'string') warnings.push(`Decoded as ${encoding}`);
  if (!rows.length) return emptyResult('hmi-alarms', fileName, 'empty', ['File is empty']);
  const header = rows[0]!;
  const c = {
    id: findColumn(header, ['id', 'alarm id', 'number', 'nummer', 'nr', 'alarm number', 'meldungsnummer', 'larmnummer', 'name']),
    text: findColumn(header, ['alarm text', 'event text', 'text', 'meldetext', 'larmtext', 'message']),
    cls: findColumn(header, ['alarm class', 'class', 'meldeklasse', 'klass', 'larmklass']),
    tag: findColumn(header, ['trigger tag', 'triggervariable', 'trigger variable', 'trigger', 'tag', 'variable', 'utlösande tagg']),
    bit: findColumn(header, ['trigger bit', 'triggerbit', 'bit', 'bitnummer', 'bit number']),
  };
  if (c.id < 0) {
    warnings.push('No id column found');
    return { file: { kind: 'hmi-alarms', fileName, format: 'unknown', rows: rows.length - 1, warnings }, records: [] };
  }
  const records: HmiAlarmDef[] = [];
  for (const r of rows.slice(1)) {
    const id = (r[c.id] ?? '').trim();
    if (!id) continue;
    const def: HmiAlarmDef = { id, text: c.text >= 0 ? (r[c.text] ?? '').trim() : '' };
    const cls = c.cls >= 0 ? (r[c.cls] ?? '').trim() : '';
    if (cls) def.alarmClass = cls;
    const tag = c.tag >= 0 ? (r[c.tag] ?? '').trim().replace(/^"|"$/g, '') : '';
    if (tag) def.triggerTag = tag;
    const bit = c.bit >= 0 ? Number((r[c.bit] ?? '').trim()) : NaN;
    if (Number.isFinite(bit) && (r[c.bit] ?? '').trim() !== '') def.triggerBit = bit;
    records.push(def);
  }
  if (c.tag < 0) warnings.push('No trigger tag column: alarms cannot be linked to the code');
  return { file: { kind: 'hmi-alarms', fileName, format: 'hmi-alarms-csv', rows: rows.length - 1, warnings }, records };
}

// ================================================================ tag log

function importTagLog(fileName: string, rows: string[][], encoding: string, opts: ImportOptions): ImportResult<TagSample> {
  const warnings: string[] = [];
  if (encoding !== 'utf-8' && encoding !== 'string') warnings.push(`Decoded as ${encoding}`);
  if (!rows.length) return emptyResult('tag-log', fileName, 'empty', ['File is empty']);
  const header = rows[0]!;
  const data = rows.slice(1);
  const c = {
    tag: findColumn(header, ['varname', 'tag', 'tagname', 'tag name', 'variable', 'tagg', 'signal', 'name']),
    time: findColumn(header, ['timestring', 'time', 'timestamp', 'zeitstempel', 'zeit', 'tid', 'tidpunkt', 'datum', 'date']),
    value: findColumn(header, ['varvalue', 'value', 'wert', 'värde', 'varde', 'val']),
    validity: findColumn(header, ['validity', 'gültigkeit', 'quality']),
    timeMs: findColumn(header, ['time_ms']),
  };
  const winccFormat = findColumn(header, ['varname']) >= 0 && findColumn(header, ['varvalue']) >= 0;
  if (c.time < 0 && c.timeMs < 0) {
    warnings.push('No time column found');
    return { file: { kind: 'tag-log', fileName, format: 'unknown', rows: data.length, warnings }, records: [] };
  }
  const order = detectDateOrder(data.slice(0, 500).map((r) => r[c.time] ?? ''));
  const times = data.map((r) => readTime(c.time >= 0 ? r[c.time] : undefined, c.timeMs >= 0 ? r[c.timeMs] : undefined, order));
  const { utc, flags } = resolvePrimary(times, opts.timezone);
  const records: TagSample[] = [];
  let invalid = 0;
  let badTime = 0;
  const wide = c.tag < 0 || c.value < 0;
  const valueCols = wide ? header.map((h, i) => ({ h: h.trim(), i })).filter(({ i }) => i !== c.time && i !== c.timeMs && i !== c.validity) : [];
  data.forEach((r, i) => {
    const u = utc[i];
    if (u === undefined) {
      badTime++;
      return;
    }
    if (c.validity >= 0 && (r[c.validity] ?? '').trim() === '0') {
      invalid++;
      return;
    }
    const push = (tag: string, value: string) => {
      const s: TagSample = { row: i + 1, tag, at: iso(u), value };
      if (opts.fileId) s.fileId = opts.fileId;
      if (flags[i]) s.timeFlag = flags[i];
      records.push(s);
    };
    if (wide) {
      for (const { h, i: col } of valueCols) {
        const v = (r[col] ?? '').trim();
        if (v !== '') push(h, v);
      }
    } else {
      const tag = (r[c.tag] ?? '').trim();
      if (tag) push(tag, (r[c.value] ?? '').trim());
    }
  });
  if (invalid) warnings.push(`${invalid} row(s) with validity 0 were skipped`);
  if (badTime) warnings.push(`${badTime} row(s) with an unreadable time were skipped`);
  flagWarnings(flags, warnings);
  const format = winccFormat ? 'wincc-taglog-csv' : wide ? 'generic-wide-csv' : 'generic-csv';
  return { file: { kind: 'tag-log', fileName, format, rows: data.length, ...span(utc), warnings }, records };
}

// ================================================================ stop list

export function parsePlanned(raw: string | undefined): boolean {
  return /^(y|yes|ja|j|1|true|x|planned|planerad|planerat|geplant|sant|wahr)$/i.test((raw ?? '').trim());
}

function importStopList(fileName: string, rows: string[][], encoding: string, opts: ImportOptions): ImportResult<StopListEntry> {
  const warnings: string[] = [];
  if (encoding !== 'utf-8' && encoding !== 'string') warnings.push(`Decoded as ${encoding}`);
  if (!rows.length) return emptyResult('stops', fileName, 'empty', ['File is empty']);
  const header = rows[0]!;
  const data = rows.slice(1);
  const c = {
    start: findColumn(header, ['start', 'from', 'från', 'fran', 'von', 'begin', 'beginn', 'starttid', 'start time', 'stop start', 'stopp start']),
    end: findColumn(header, ['end', 'to', 'till', 'slut', 'sluttid', 'bis', 'ende', 'end time', 'stop end']),
    planned: findColumn(header, ['planned', 'planerad', 'planerat', 'geplant', 'plan']),
    cause: findColumn(header, ['cause', 'orsak', 'ursache', 'reason', 'anledning', 'comment', 'kommentar', 'beschreibung', 'beskrivning', 'description', 'text']),
  };
  if (c.start < 0) {
    warnings.push('No start column found');
    return { file: { kind: 'stops', fileName, format: 'unknown', rows: data.length, warnings }, records: [] };
  }
  const order = detectDateOrder(data.slice(0, 500).flatMap((r) => [r[c.start] ?? '', c.end >= 0 ? (r[c.end] ?? '') : '']));
  const starts = data.map((r) => readTime(r[c.start], undefined, order));
  const { utc, flags } = resolvePrimary(starts, opts.timezone);
  const records: StopListEntry[] = [];
  let badTime = 0;
  data.forEach((r, i) => {
    const u = utc[i];
    if (u === undefined) {
      badTime++;
      return;
    }
    const e: StopListEntry = { row: i + 1, start: iso(u), planned: c.planned >= 0 ? parsePlanned(r[c.planned]) : false };
    if (opts.fileId) e.fileId = opts.fileId;
    const end = resolveSecondary(readTime(c.end >= 0 ? r[c.end] : undefined, undefined, order), opts.timezone, u);
    if (end.utc !== undefined) e.end = iso(end.utc);
    const cause = c.cause >= 0 ? (r[c.cause] ?? '').trim() : '';
    if (cause) e.cause = cause;
    if (flags[i]) e.timeFlag = flags[i];
    records.push(e);
  });
  if (badTime) warnings.push(`${badTime} row(s) with an unreadable start time were skipped`);
  flagWarnings(flags, warnings);
  return { file: { kind: 'stops', fileName, format: 'stop-list-csv', rows: data.length, ...span(utc), warnings }, records };
}
