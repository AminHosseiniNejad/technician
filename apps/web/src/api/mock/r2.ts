/**
 * Mock of the R2 routes. Runs the real pure packages in the browser:
 * - @technician/analysis for code-to-text, cones, tag and alarm cards on the demo program;
 * - @technician/alarms for imports (uploaded files are really parsed), analysis, KPIs and back-test.
 * One analysed demo dataset is seeded for machine m1 (see ./alarmDemo.ts).
 */
import { alarmCards, cone, networkText, tagCard, type HmiAlarmInput } from '@technician/analysis';
import {
  analyse,
  backtest,
  importFile,
  suggestStates,
  type AlarmRecord,
  type AnalyseResult,
  type HmiAlarmDef,
  type StopLabel,
  type StopListEntry,
  type TagSample,
} from '@technician/alarms';
import type {
  AlarmCategory,
  AlarmDataset,
  AlarmFile,
  AlarmFileKind,
  EntryInput,
  EntryLink,
  OccurrenceLabel,
  ProgramModel,
  SaveEntryResponse,
  StopCard,
  User,
} from '@technician/api-contract';
import { ApiRequestError, type Api } from '../client';
import { filterOccurrences } from '../../alarms/alarmUtil';
import { DEMO_HMI, DEMO_STATES, DEMO_TZ, generateDemo } from './alarmDemo';

type R2Api = Pick<
  Api,
  | 'blockText'
  | 'cone'
  | 'tagCard'
  | 'alarmCards'
  | 'listAlarmDatasets'
  | 'createAlarmDataset'
  | 'getAlarmDataset'
  | 'uploadAlarmFile'
  | 'deleteAlarmFile'
  | 'stateSuggestions'
  | 'putStates'
  | 'analyseDataset'
  | 'occurrences'
  | 'episodes'
  | 'stops'
  | 'alarmKpis'
  | 'labelOccurrence'
  | 'labelStop'
  | 'backtest'
>;

export interface R2Deps {
  needUser: () => User;
  needAdmin: () => User;
  delay: (ms?: number) => Promise<unknown>;
  notFound: (what: string) => ApiRequestError;
  versionMachine: (versionId: string) => string | undefined;
  model: (versionId: string) => ProgramModel | undefined;
  saveEntryAs: (id: string, input: EntryInput, user: Pick<User, 'displayName'>, at?: string) => SaveEntryResponse;
  /** Logbook entries of the machine linked to this ref. */
  logbookCount: (machineId: string, ref: string) => Promise<number>;
}

interface Store {
  ds: AlarmDataset;
  records: AlarmRecord[];
  hmi: Map<string, HmiAlarmDef[]>;
  tagLog: TagSample[];
  stopList: StopListEntry[];
  result?: AnalyseResult;
  occLabels: Map<string, OccurrenceLabel>;
  stopLabels: Map<string, StopLabel>;
}

const bad = (msg: string) => new ApiRequestError(400, 'bad-request', msg);
const KINDS: AlarmFileKind[] = ['alarm-log', 'hmi-alarms', 'tag-log', 'stops'];
const uuid = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function createR2(d: R2Deps): { api: R2Api } {
  const stores = new Map<string, Store>();
  let seq = 0;

  const model = (versionId: string) => {
    d.needUser();
    const m = d.model(versionId);
    if (!m) throw d.notFound('version');
    return m;
  };
  const store = (id: string) => {
    d.needUser();
    const s = stores.get(id);
    if (!s) throw d.notFound('dataset');
    return s;
  };
  const hmiOf = (s: Store) => [...s.hmi.values()].flat();
  const hmiInputs = (defs: HmiAlarmDef[]): HmiAlarmInput[] =>
    defs.filter((h) => h.triggerTag).map((h) => ({ id: h.id, text: h.text, alarmClass: h.alarmClass, triggerTag: h.triggerTag!, triggerBit: h.triggerBit }));
  const out = (s: Store): AlarmDataset => structuredClone(s.ds);
  const needResult = (s: Store) => {
    if (!s.result) throw new ApiRequestError(409, 'conflict', 'Dataset not analysed yet');
    return s.result;
  };

  function run(s: Store): void {
    const m = d.model(s.ds.versionId);
    const defs = hmiOf(s);
    const cards = m ? alarmCards(m, hmiInputs(defs)) : [];
    const trigger = new Map(cards.filter((c) => c.trigger).map((c) => [c.id, c.trigger!.key]));
    s.result = analyse({
      records: s.records,
      hmiAlarms: defs,
      tagLog: s.tagLog,
      stopList: s.stopList,
      states: s.ds.states,
      timezone: s.ds.timezone,
      triggerKeyOf: (id) => trigger.get(id),
      coneFor: (id) => (m && trigger.get(id) ? cone(m, trigger.get(id)!, 4) : undefined),
      labels: { occurrence: s.occLabels, stop: s.stopLabels },
    });
    const occ = s.result.occurrences;
    s.ds.summary = {
      occurrences: occ.length,
      stops: s.result.stops.length,
      x1: occ.filter((o) => o.category === 'X1').length,
      x2: occ.filter((o) => o.category === 'X2').length,
      hiddenShare: s.result.kpis.hiddenShare,
    };
  }

  // ---------------------------------------------------------------- seed: one analysed dataset on m1
  {
    const demo = generateDemo();
    const span = (xs: { at?: string; start?: string }[]) => {
      const ts = xs.map((x) => x.at ?? x.start ?? '').filter(Boolean).sort();
      return { firstAt: ts[0], lastAt: ts[ts.length - 1] };
    };
    const file = (id: string, kind: AlarmFileKind, fileName: string, format: string, rows: number, extra: Partial<AlarmFile>): AlarmFile => ({
      id,
      kind,
      fileName,
      format,
      rows,
      warnings: [],
      uploadedAt: '2026-12-01T09:05:00Z',
      ...extra,
    });
    const overflowRow = demo.records.find((r) => r.overflow)?.row;
    const ds: AlarmDataset = {
      id: 'ds1',
      machineId: 'm1',
      name: 'TB-01 november (HMI-export)',
      versionId: 'm1-v2',
      timezone: DEMO_TZ,
      files: [
        file('f-log', 'alarm-log', 'AlarmLog_TB01_2026-11.csv', 'wincc-advanced-csv', demo.records.length, {
          ...span(demo.records),
          warnings: overflowRow ? [`Rad ${overflowRow}: meddelandebuffert överfull – meddelanden kan saknas runt denna tid.`] : [],
        }),
        file('f-hmi', 'hmi-alarms', 'HMI_Alarms_TB01.csv', 'generic-csv', DEMO_HMI.length, {}),
        file('f-tags', 'tag-log', 'TagLog_TB01_2026-11.csv', 'wincc-advanced-tag-csv', demo.tagLog.length, {
          ...span(demo.tagLog),
          warnings: ['Kolumnen "Validity" saknas; alla värden räknas som giltiga.'],
        }),
        file('f-stops', 'stops', 'Stopplista_TB01.csv', 'generic-csv', demo.stopList.length, span(demo.stopList)),
      ],
      states: structuredClone(DEMO_STATES),
      createdByName: 'Admin (demo)',
      createdAt: '2026-12-01T09:00:00Z',
    };
    const s: Store = {
      ds,
      records: demo.records,
      hmi: new Map([['f-hmi', DEMO_HMI]]),
      tagLog: demo.tagLog,
      stopList: demo.stopList,
      occLabels: new Map(),
      stopLabels: new Map(),
    };
    stores.set(ds.id, s);
    // Analysed lazily on first use (keeps mock start-up fast).
    ds.analysedAt = '2026-12-01T09:14:00Z';
    ds.summary = { occurrences: 0, stops: 0, x1: 0, x2: 0, hiddenShare: 0 };
  }
  const ensure = (s: Store) => {
    if (s.ds.analysedAt && !s.result) run(s);
    return s;
  };

  const linksForCause = (s: Store, card: StopCard, cause: string): EntryLink[] => {
    const m = d.model(s.ds.versionId);
    const c = card.causes.find((x) => x.label === cause || x.key === cause);
    const links: EntryLink[] = [];
    const seen = new Set<string>();
    const add = (l: EntryLink) => {
      if (seen.has(l.kind + l.ref)) return;
      seen.add(l.kind + l.ref);
      links.push(l);
    };
    if (card.firstAlarm) add({ kind: 'alarm', ref: card.firstAlarm.alarmId, label: card.firstAlarm.text, versionId: s.ds.versionId });
    if (c) {
      if (/^(tag|db|addr|local):/.test(c.key)) add({ kind: 'tag', ref: c.key, label: c.label, versionId: s.ds.versionId });
      for (const e of c.evidence) {
        if (e.blockId && e.network) {
          const b = m?.blocks.find((x) => x.id === e.blockId);
          const code = b ? (b.number !== undefined ? `${b.kind}${b.number}` : b.kind) : e.blockId;
          add({ kind: 'network', ref: `${e.blockId}#${e.network}`, label: `${code} ${b?.name ?? ''} · NW ${e.network}`.replace('  ', ' '), versionId: s.ds.versionId });
        }
        if (e.alarmId) add({ kind: 'alarm', ref: e.alarmId, label: e.text, versionId: s.ds.versionId });
      }
    }
    return links;
  };

  const api: R2Api = {
    async blockText(vid, bid) {
      await d.delay(80);
      const m = model(vid);
      if (!m.blocks.some((b) => b.id === bid)) throw d.notFound('block');
      return networkText(m, bid);
    },
    async cone(vid, key, depth = 4) {
      await d.delay(80);
      return cone(model(vid), key, Math.min(Math.max(depth, 1), 8));
    },
    async tagCard(vid, key) {
      await d.delay(60);
      const m = model(vid);
      const mid = d.versionMachine(vid)!;
      const defs = [...stores.values()].filter((s) => s.ds.versionId === vid).flatMap(hmiOf);
      return tagCard(m, key, await d.logbookCount(mid, key), hmiInputs(defs));
    },
    async alarmCards(vid) {
      await d.delay(80);
      const m = model(vid);
      const ss = [...stores.values()].filter((s) => s.ds.versionId === vid);
      const latest = ss.filter((s) => s.ds.analysedAt).sort((a, b) => (b.ds.analysedAt ?? '').localeCompare(a.ds.analysedAt ?? ''))[0];
      const counts: Record<string, number> = {};
      if (latest) for (const o of ensure(latest).result?.occurrences ?? []) counts[o.alarmId] = (counts[o.alarmId] ?? 0) + 1;
      return alarmCards(m, hmiInputs(ss.flatMap(hmiOf)), counts);
    },

    async listAlarmDatasets(mid) {
      await d.delay();
      d.needUser();
      return [...stores.values()]
        .filter((s) => s.ds.machineId === mid)
        .map((s) => out(ensure(s)))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async createAlarmDataset(mid, input) {
      await d.delay();
      const u = d.needAdmin();
      if (!input.name?.trim()) throw bad('name is required');
      if (d.versionMachine(input.versionId) !== mid) throw bad('versionId does not belong to this machine');
      const id = `ds-new-${++seq}`;
      const ds: AlarmDataset = {
        id,
        machineId: mid,
        name: input.name.trim(),
        versionId: input.versionId,
        timezone: input.timezone?.trim() || DEMO_TZ,
        files: [],
        states: { minStopSeconds: 60 },
        createdByName: u.displayName,
        createdAt: new Date().toISOString(),
      };
      stores.set(id, { ds, records: [], hmi: new Map(), tagLog: [], stopList: [], occLabels: new Map(), stopLabels: new Map() });
      return structuredClone(ds);
    },
    async getAlarmDataset(id) {
      await d.delay(60);
      return out(ensure(store(id)));
    },
    async uploadAlarmFile(id, file, kind, onProgress) {
      d.needAdmin();
      const s = store(id);
      if (!KINDS.includes(kind)) throw bad('unknown kind');
      for (let i = 1; i <= 6; i++) {
        await d.delay(70);
        onProgress?.(i / 6);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const fileId = `f-${uuid().slice(0, 8)}`;
      const opts = { timezone: s.ds.timezone, fileId };
      let meta;
      try {
        if (kind === 'alarm-log') {
          const r = importFile('alarm-log', file.name, bytes, opts);
          s.records.push(...r.records);
          meta = r.file;
        } else if (kind === 'hmi-alarms') {
          const r = importFile('hmi-alarms', file.name, bytes, opts);
          s.hmi.set(fileId, r.records);
          meta = r.file;
        } else if (kind === 'tag-log') {
          const r = importFile('tag-log', file.name, bytes, opts);
          s.tagLog.push(...r.records);
          meta = r.file;
        } else {
          const r = importFile('stops', file.name, bytes, opts);
          s.stopList.push(...r.records);
          meta = r.file;
        }
      } catch (e) {
        throw bad(`Could not read the file: ${e instanceof Error ? e.message : String(e)}`);
      }
      const f: AlarmFile = { ...meta, id: fileId, uploadedAt: new Date().toISOString() };
      s.ds.files.push(f);
      return structuredClone(f);
    },
    async deleteAlarmFile(id, fileId) {
      await d.delay();
      d.needAdmin();
      const s = store(id);
      if (!s.ds.files.some((f) => f.id === fileId)) throw d.notFound('file');
      s.ds.files = s.ds.files.filter((f) => f.id !== fileId);
      s.records = s.records.filter((r) => r.fileId !== fileId);
      s.tagLog = s.tagLog.filter((r) => r.fileId !== fileId);
      s.stopList = s.stopList.filter((r) => r.fileId !== fileId);
      s.hmi.delete(fileId);
    },
    async stateSuggestions(id) {
      await d.delay();
      const s = store(id);
      const m = d.model(s.ds.versionId);
      if (!m) return [];
      return suggestStates(m.tags.map((t) => ({ key: `tag:${t.name}`, label: t.name, comment: t.comment })));
    },
    async putStates(id, states) {
      await d.delay();
      const u = d.needAdmin();
      const s = store(id);
      if (states.minStopSeconds !== undefined && !(states.minStopSeconds >= 0)) throw bad('minStopSeconds must be >= 0');
      s.ds.states = { ...states, confirmedBy: u.displayName, confirmedAt: new Date().toISOString() };
      return out(s);
    },
    async analyseDataset(id) {
      await d.delay(400);
      const s = store(id);
      if (!s.records.length) throw bad('No alarm log imported');
      run(s);
      s.ds.analysedAt = new Date().toISOString();
      return out(s);
    },
    async occurrences(id, q = {}) {
      await d.delay(80);
      const r = needResult(ensure(store(id)));
      const f = filterOccurrences(r.occurrences, { from: q.from, to: q.to, categories: q.category, hideNominal: q.hideNominal, alarmId: q.alarmId });
      const offset = q.offset ?? 0;
      const limit = q.limit ?? 500;
      const lo = q.from ?? '';
      const hi = q.to ?? '￿';
      const states = r.states
        .filter((x) => x.end > lo && x.start < hi)
        .map((x) => ({ state: x.state, start: x.start < lo ? lo : x.start, end: x.end > hi ? hi : x.end }));
      return { total: f.items.length, items: structuredClone(f.items.slice(offset, offset + limit)), states };
    },
    async episodes(id) {
      await d.delay();
      return structuredClone(needResult(ensure(store(id))).episodes);
    },
    async stops(id) {
      await d.delay();
      const r = needResult(ensure(store(id)));
      return structuredClone([...r.stops].sort((a, b) => b.stop.start.localeCompare(a.stop.start)));
    },
    async alarmKpis(id) {
      await d.delay();
      return structuredClone(needResult(ensure(store(id))).kpis);
    },
    async labelOccurrence(id, occId, label) {
      await d.delay();
      const u = d.needUser();
      const s = ensure(store(id));
      const o = needResult(s).occurrences.find((x) => x.id === occId);
      if (!o) throw d.notFound('occurrence');
      const cats: AlarmCategory[] = ['N1', 'N2', 'N3', 'N4', 'N5', 'X1', 'X2'];
      if (!cats.includes(label.category)) throw bad('unknown category');
      const l: OccurrenceLabel = { category: label.category, byName: u.displayName, at: new Date().toISOString() };
      if (label.cause?.trim()) l.cause = label.cause.trim();
      s.occLabels.set(`${o.alarmId}@${o.raisedAt}`, l);
      run(s);
      return structuredClone(s.result!.occurrences.find((x) => x.alarmId === o.alarmId && x.raisedAt === o.raisedAt)!);
    },
    async labelStop(id, stopId, label) {
      await d.delay();
      const u = d.needUser();
      const s = ensure(store(id));
      const card = needResult(s).stops.find((x) => x.stop.id === stopId);
      if (!card) throw d.notFound('stop');
      const cause = label.cause?.trim();
      if (!cause) throw bad('cause is required');
      const l: StopLabel = { cause, byName: u.displayName, at: new Date().toISOString() };
      if (label.toLogbook) {
        const entryId = uuid();
        const startLocal = new Date(card.stop.start).toLocaleString('sv-SE', { timeZone: s.ds.timezone, dateStyle: 'short', timeStyle: 'short' });
        d.saveEntryAs(
          entryId,
          {
            machineId: s.ds.machineId,
            type: 'fault',
            status: 'closed',
            title: `Stopp ${startLocal}: ${cause}`,
            body: `Orsak bekräftad från stoppanalysen (${s.ds.name}).${card.firstAlarm ? `\nFörsta larm: ${card.firstAlarm.text}` : ''}`,
            occurredAt: card.stop.start,
            downtimeMinutes: card.stop.durationMs ? Math.round(card.stop.durationMs / 60000) : undefined,
            links: linksForCause(s, card, cause),
            versionId: s.ds.versionId,
          },
          u,
        );
        l.logbookEntryId = entryId;
      }
      s.stopLabels.set(card.stop.start, l);
      run(s);
      return structuredClone(s.result!.stops.find((x) => x.stop.start === card.stop.start)!);
    },
    async backtest(id) {
      await d.delay();
      return backtest(needResult(ensure(store(id))).stops);
    },
  };
  return { api };
}
