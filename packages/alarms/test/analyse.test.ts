import { describe, expect, it } from 'vitest';
import type { Cone, StateConfig } from '@technician/api-contract';
import {
  analyse,
  backtest,
  buildOccurrences,
  fitWeights,
  type AlarmRecord,
  type AnalyseInput,
  type StopListEntry,
  type TagSample,
} from '../src/index.js';
import { stubCone } from './helpers.js';

const T0 = Date.parse('2026-03-02T08:00:00Z');
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
let row = 0;
/** Alarm occurrence as records: raise at `sec`, clear after `dur` seconds (undefined: no clear). */
function alarm(id: string, sec: number, dur: number | undefined, cls = 'Errors', text = `Alarm ${id}`): AlarmRecord[] {
  const out: AlarmRecord[] = [{ row: ++row, alarmId: id, text, alarmClass: cls, event: 'raise', at: at(sec) }];
  if (dur !== undefined) out.push({ row: ++row, alarmId: id, text, alarmClass: cls, event: 'clear', at: at(sec + dur) });
  return out;
}
const tag = (name: string, sec: number, value: string | number): TagSample => ({ row: ++row, tag: name, at: at(sec), value: String(value) });

const CFG: StateConfig = {
  runTag: 'Line_Run',
  modeTag: 'Line_Mode',
  modeMap: { '1': 'production', '2': 'setup', '3': 'maintenance' },
  operatorKeys: ['tag:EStop'],
};
/** Production from T0; a 10 min long day by default. */
function base(extra: TagSample[] = [], end = 36000): TagSample[] {
  return [tag('Line_Run', 0, 1), tag('Line_Mode', 0, 1), ...extra, tag('Line_Mode', end, 1)];
}
function run(input: Partial<AnalyseInput> & { records: AlarmRecord[] }) {
  return analyse({ states: CFG, tagLog: base(), ...input });
}
const occ = (r: ReturnType<typeof run>, id: string) => r.occurrences.filter((o) => o.alarmId === id);

describe('pairing', () => {
  it('pairs raise/clear/ack, counts missing clears, orphan clears and overflow messages', () => {
    const recs: AlarmRecord[] = [
      { row: 1, alarmId: '1', text: 'A', event: 'clear', at: at(1) }, // active before the log
      { row: 2, alarmId: '1', text: 'A', event: 'raise', at: at(10) },
      { row: 3, alarmId: '1', text: 'A', event: 'ack', at: at(12) },
      { row: 4, alarmId: '1', text: 'A', event: 'clear', at: at(20) },
      { row: 5, alarmId: '2', text: 'B', event: 'raise', at: at(30) },
      { row: 6, alarmId: '2', text: 'B', event: 'raise', at: at(40) }, // clear lost
      { row: 7, alarmId: '2', text: 'B', event: 'clear', at: at(45) },
      { row: 8, alarmId: 'S1', text: 'Buffer overflow', event: 'raise', at: at(50), overflow: true },
    ];
    const { occurrences, stats } = buildOccurrences(recs, [{ id: '1', text: 'A', alarmClass: 'Warnings' }]);
    expect(occurrences).toHaveLength(4);
    expect(occurrences[0]).toMatchObject({ alarmId: '1', ackedAt: at(12), clearedAt: at(20), durationMs: 10000, alarmClass: 'Warnings' });
    expect(occurrences[1]!.clearedAt).toBeUndefined();
    expect(occurrences[2]).toMatchObject({ raisedAt: at(40), clearedAt: at(45) });
    expect(stats).toEqual({ missingClears: 1, orphanClears: 1, openAtEnd: 1, overflowMessages: 1 });
  });
});

describe('category rules', () => {
  it('N1 expected for the state: configured, learned (>= 80 % outside production) and X2 when 3x longer than its median', () => {
    // setup from 1000 s to 2000 s
    const tagLog = base([tag('Line_Run', 1000, 0), tag('Line_Mode', 1010, 2), tag('Line_Mode', 1990, 1), tag('Line_Run', 2000, 1)]);
    const r = run({
      tagLog,
      states: { ...CFG, expectedOutsideProduction: ['17'] },
      records: [
        ...alarm('17', 1100, 30, 'Information'),
        ...alarm('16', 1200, 20),
        ...alarm('16', 1300, 20),
        ...alarm('16', 1400, 20),
        ...alarm('16', 1500, 90), // 4.5x the median
      ],
    });
    expect(occ(r, '17')[0]).toMatchObject({ state: 'setup', category: 'N1' });
    expect(occ(r, '17')[0]!.reason).toMatch(/configured/);
    expect(occ(r, '16').map((o) => o.category)).toEqual(['N1', 'N1', 'N1', 'X2']);
    expect(occ(r, '16')[3]!.reason).toMatch(/3x its median/);
  });

  it('N2 consequence: cause in the code, or a usual predecessor', () => {
    const cones: Record<string, Cone> = { B: stubCone('tag:B_Trig', ['tag:A_Trig']) };
    const triggers: Record<string, string> = { A: 'tag:A_Trig', B: 'tag:B_Trig' };
    const records = [...alarm('A', 100, 300), ...alarm('B', 103, 300)];
    // P precedes Q by 2 s in 4 of 4 raises (no code link)
    for (const s of [1000, 2000, 3000, 4000]) records.push(...alarm('P', s, 200), ...alarm('Q', s + 2, 200));
    const r = run({ records, coneFor: (id) => cones[id], triggerKeyOf: (id) => triggers[id] });
    const a = occ(r, 'A')[0]!;
    const b = occ(r, 'B')[0]!;
    expect(b).toMatchObject({ category: 'N2', parentId: a.id });
    expect(b.reason).toMatch(/in this alarm's cone/);
    expect(occ(r, 'Q').every((o) => o.category === 'N2' && /70 %/.test(o.reason))).toBe(true);
    expect(occ(r, 'P').every((o) => o.category === 'X2')).toBe(true);
  });

  it('N3 operator action: E-stop (tag-log change or alarm trigger) <= 30 s before, outside production', () => {
    const tagLog = base([tag('Line_Run', 1000, 0), tag('EStop', 0, 1), tag('EStop', 1200, 0), tag('Line_Run', 1600, 1)]);
    const r = run({
      tagLog,
      records: [...alarm('C', 1210, 200), ...alarm('E', 1300, 100), ...alarm('C', 1320, 100), ...alarm('D', 1500, 100)],
      triggerKeyOf: (id) => (id === 'E' ? 'tag:EStop' : undefined),
    });
    const c = occ(r, 'C');
    expect(c[0]).toMatchObject({ category: 'N3', state: 'stopped' });
    expect(c[0]!.reason).toMatch(/EStop changed to 0/);
    expect(occ(r, 'E')[0]!.category).toBe('N3'); // the E-stop alarm itself, outside production
    expect(c[1]!.reason).toMatch(/N3 operator action 20 s before: alarm E/);
  });

  it('N4 routine message: info/warning class, cleared < 60 s', () => {
    const r = run({ records: [...alarm('W', 100, 20, 'Warnings'), ...alarm('V', 200, 20, 'Varning'), ...alarm('L', 300, 120, 'Warnings')] });
    expect(occ(r, 'W')[0]!.category).toBe('N4');
    expect(occ(r, 'V')[0]!.category).toBe('N4');
    expect(occ(r, 'L')[0]!.category).toBe('X2'); // not cleared quickly
  });

  it('N5 nuisance: chattering, fleeting, standing', () => {
    const r = run({
      records: [
        ...alarm('CH', 100, 5),
        ...alarm('CH', 120, 5),
        ...alarm('CH', 150, 5),
        ...alarm('FL', 400, 1.2),
        ...alarm('ST', 500, 30 * 3600),
        ...alarm('OP', 600, undefined),
      ],
      to: at(40 * 3600),
    });
    expect(occ(r, 'CH').map((o) => o.reason)).toEqual(Array(3).fill('N5 chattering: 3 raises in 60 s'));
    expect(occ(r, 'FL')[0]!.reason).toMatch(/^N5 fleeting/);
    expect(occ(r, 'ST')[0]!.reason).toMatch(/^N5 standing: active 30 h/);
    expect(occ(r, 'OP')[0]!.reason).toMatch(/^N5 standing.*not cleared/);
    expect(r.kpis.standing).toBe(1);
  });

  it('X1 first-out of an unplanned stop wins over the N rules; X2 otherwise', () => {
    const tagLog = base([tag('Line_Run', 1000, 0), tag('Line_Run', 1300, 1)]);
    const r = run({
      tagLog,
      records: [
        ...alarm('W', 995, 20, 'Warnings'), // would be N4
        ...alarm('X', 998, 200),
        ...alarm('LATE', 1005, 200),
        ...alarm('Y', 5000, 300), // production, no stop
      ],
    });
    expect(occ(r, 'W')[0]).toMatchObject({ category: 'X1', state: 'production' });
    expect(occ(r, 'W')[0]!.reason).toMatch(/first alarm before the unplanned stop/);
    expect(occ(r, 'X')[0]!.category).toBe('X2');
    expect(occ(r, 'X')[0]!.reason).toMatch(/near a stop/);
    expect(occ(r, 'Y')[0]!.category).toBe('X2');
    expect(r.stops).toHaveLength(1);
    expect(r.stops[0]!.firstAlarm!.alarmId).toBe('W');
    expect(r.stops[0]!.window.map((o) => o.alarmId)).toEqual(['W', 'X', 'LATE']);
  });

  it('labels override the rule category and keep the rule reason', () => {
    const records = alarm('W', 100, 20, 'Warnings');
    const label = { category: 'X2' as const, cause: 'real fault', byName: 'Tech', at: '2026-03-03T00:00:00Z' };
    const r = run({ records, labels: { occurrence: new Map([[`W@${at(100)}`, label]]) } });
    expect(occ(r, 'W')[0]).toMatchObject({ category: 'X2', label });
    expect(occ(r, 'W')[0]!.reason).toMatch(/Labelled X2 by Tech \(rule: N4/);
  });
});

describe('episodes', () => {
  it('detects a flood (> 10 in 10 min) with X1 first-out, same-ms tie broken by the code', () => {
    const records: AlarmRecord[] = [];
    // '1' and '9' at the same ms; 9's trigger is in 1's cone, so 9 is upstream and wins (id order would pick 1)
    records.push(...alarm('1', 100, 30), ...alarm('9', 100, 30));
    for (let k = 0; k < 10; k++) records.push(...alarm(`F${k}`, 110 + k * 20, 30));
    records.push(...alarm('Z', 2000, 30));
    const cones: Record<string, Cone> = { '1': stubCone('tag:One', ['tag:Nine']) };
    const r = run({ records, coneFor: (id) => cones[id], triggerKeyOf: (id) => ({ '1': 'tag:One', '9': 'tag:Nine' })[id] });
    const floods = r.episodes.filter((e) => e.kind === 'flood');
    expect(floods).toHaveLength(1);
    expect(floods[0]).toMatchObject({ count: 12, tieBrokenByCode: true, start: at(100), end: at(290) });
    const nine = occ(r, '9')[0]!;
    expect(floods[0]!.firstOutId).toBe(nine.id);
    expect(nine.category).toBe('X1');
    expect(occ(r, '1')[0]).toMatchObject({ category: 'N2', parentId: nine.id });
    expect(occ(r, 'Z')[0]!.episodeId).toBeUndefined();
    expect(r.kpis.floods).toBe(1);
    expect(r.kpis.peakPer10Min).toBe(12);
    expect(r.kpis.percentTimeInFlood).toBeGreaterThan(0);
  });

  it('without a code link the tie is broken by id and not flagged', () => {
    const records: AlarmRecord[] = [];
    records.push(...alarm('1', 100, 30), ...alarm('9', 100, 30));
    for (let k = 0; k < 10; k++) records.push(...alarm(`F${k}`, 110 + k * 20, 30));
    const r = run({ records });
    const f = r.episodes.find((e) => e.kind === 'flood')!;
    expect(f.tieBrokenByCode).toBe(false);
    expect(f.firstOutId).toBe(occ(r, '1')[0]!.id);
  });
});

describe('states and stops', () => {
  it('stops from run-bit falling edges >= minStopSeconds; planned from the mode; enriched from the stop list', () => {
    const tagLog = base([
      tag('Line_Run', 1000, 0),
      tag('Line_Run', 1030, 1), // 30 s: too short
      tag('Line_Run', 2000, 0),
      tag('Line_Run', 2300, 1), // unplanned 5 min
      tag('Line_Run', 5000, 0),
      tag('Line_Mode', 5015, 2),
      tag('Line_Mode', 5900, 1),
      tag('Line_Run', 6000, 1), // planned (setup)
      tag('Line_Run', 9000, 0), // open at the end
    ]);
    const stopList: StopListEntry[] = [
      { row: 1, start: at(2060), end: at(2300), planned: false, cause: 'Jam at outfeed' },
      { row: 2, start: at(20000), planned: true, cause: 'Cleaning' }, // no edge: kept as a stop-list stop
    ];
    const r = run({ tagLog, stopList, records: [], to: at(12000) });
    const stops = r.stops.map((c) => c.stop);
    expect(stops.map((s) => [s.start, s.durationMs, s.planned, s.source, s.documentedCause])).toEqual([
      [at(2000), 300000, false, 'run-tag', 'Jam at outfeed'],
      [at(5000), 1000000, true, 'run-tag', undefined],
      [at(9000), undefined, false, 'run-tag', undefined],
      [at(20000), undefined, true, 'stop-list', 'Cleaning'],
    ]);
    expect(r.states.find((s) => s.start === at(5015))!.state).toBe('setup');
  });

  it('stop list only: stops and states from the list', () => {
    const stopList: StopListEntry[] = [{ row: 1, start: at(1000), end: at(1600), planned: false, cause: 'X' }];
    const r = analyse({ states: {}, records: [...alarm('A', 500, 10), ...alarm('B', 1200, 10)], stopList });
    expect(r.stops.map((c) => c.stop.source)).toEqual(['stop-list']);
    expect(occ(r, 'A')[0]!.state).toBe('production');
    expect(occ(r, 'B')[0]!.state).toBe('stopped');
  });

  it('no states at all: unknown', () => {
    const r = analyse({ states: {}, records: alarm('A', 500, 10) });
    expect(r.occurrences[0]!.state).toBe('unknown');
    expect(r.stops).toEqual([]);
  });
});

describe('stop card ranking and back-test', () => {
  it('ranks the documented cause first in a constructed case', () => {
    // A's trigger is computed from X (depth 1) and Y (depth 2 via M); Y changed 3 s before the stop
    // and has logbook fixes. The documented cause names Y.
    const cone: Cone = {
      root: {
        key: 'tag:A_Trig',
        label: 'A_Trig',
        negated: false,
        path: ['tag:A_Trig'],
        depth: 0,
        kind: 'memory',
        writers: [{ blockId: 'FB1', network: 2, text: '"A_Trig" := "X" OR "M"' }],
        children: [
          { key: 'tag:X', label: 'X', negated: false, path: [], depth: 1, kind: 'input', writers: [], children: [] },
          {
            key: 'tag:M',
            label: 'M',
            negated: false,
            path: [],
            depth: 1,
            kind: 'memory',
            writers: [{ blockId: 'FB1', network: 3, text: '"M" := NOT "Y_Sensor"' }],
            children: [{ key: 'tag:Y_Sensor', label: 'Y_Sensor', negated: true, path: [], depth: 2, kind: 'input', writers: [], children: [] }],
          },
        ],
      },
      leaves: [],
      truncated: false,
    };
    const tagLog = base([tag('Y_Sensor', 0, 1), tag('Y_Sensor', 997, 0), tag('Line_Run', 1000, 0), tag('Line_Run', 1300, 1)]);
    const r = run({
      tagLog,
      records: [...alarm('A', 998, 200, 'Errors', 'Infeed blocked')],
      stopList: [{ row: 1, start: at(1000), end: at(1300), planned: false, cause: 'Y_Sensor dirty, cleaned' }],
      coneFor: (id) => (id === 'A' ? cone : undefined),
      triggerKeyOf: (id) => (id === 'A' ? 'tag:A_Trig' : undefined),
      logbookPriors: [{ key: 'tag:Y_Sensor', count: 3, entryIds: ['lb1', 'lb2', 'lb3'] }],
    });
    const card = r.stops[0]!;
    expect(card.causes.map((c) => c.key)).toEqual(['tag:Y_Sensor', 'A', 'tag:X']);
    expect(card.causes[0]!.score).toBeGreaterThan(card.causes[1]!.score);
    const ev = card.causes[0]!.evidence;
    expect(ev.some((e) => e.blockId === 'FB1' && e.network === 3)).toBe(true);
    expect(ev.some((e) => /Last logged input to change/.test(e.text))).toBe(true);
    expect(ev.some((e) => e.logbookEntryId === 'lb1')).toBe(true);
    expect(card.causes[1]!.evidence[0]!.text).toMatch(/First alarm before the stop: A "Infeed blocked"/);
    const bt = backtest(r.stops);
    expect(bt).toMatchObject({ stopsWithCause: 1, top1: 1, top3: 1, top3Share: 1, misses: [] });
  });

  it('back-test: misses list and planned stops ignored', () => {
    const mk = (cause: string, planned: boolean, labels: string[]) => ({
      stop: { id: cause, start: at(0), planned, source: 'stop-list' as const, documentedCause: cause },
      causes: labels.map((l, i) => ({ key: `k${i}`, label: l, score: 1 - i / 10, evidence: [] })),
      window: [],
    });
    const bt = backtest([mk('motor overload', false, ['Motor overload']), mk('Air low', false, ['Jam', 'x', 'Tryckluft']), mk('weekly cleaning', true, [])]);
    expect(bt).toMatchObject({ stopsWithCause: 2, top1: 1, top3: 1, top3Share: 0.5 });
    expect(bt.misses).toEqual([{ stopId: 'Air low', documentedCause: 'Air low', candidates: ['Jam', 'x', 'Tryckluft'] }]);
  });

  it('learned weights: >= 50 labels re-fit each feature by counting hits', () => {
    const zero = { firstOut: 0, coneDepth: 0, lastChange: 0, logbook: 0, windowOrder: 0 };
    const labelled = Array.from({ length: 50 }, () => ({
      candidates: [
        { key: 'A', label: 'Alarm A', features: { ...zero, firstOut: 1, windowOrder: 1 }, evidence: [] },
        { key: 'tag:Sensor_S', label: 'Sensor_S', features: { ...zero, coneDepth: 0.5, lastChange: 1 }, evidence: [] },
      ],
      label: { cause: 'Sensor_S broken', byName: 'T', at: at(0) },
    }));
    const few = fitWeights(labelled.slice(0, 5), 20);
    expect(few.learned).toBe(false);
    const w = fitWeights(labelled, 50);
    expect(w.learned).toBe(true);
    expect(w.labelsUsed).toBe(50);
    expect(w.weights.lastChange).toBeGreaterThan(0.9);
    expect(w.weights.firstOut).toBeLessThan(0.05);
  });
});

describe('KPIs and data quality', () => {
  it('computes rates, chattering, bad actors, categories, weekly buckets and data quality', () => {
    const records: AlarmRecord[] = [];
    for (const s of [100, 120, 150]) records.push(...alarm('CH', s, 5));
    for (let k = 0; k < 5; k++) records.push(...alarm('W', 1000 + k * 600, 20, 'Warnings'));
    records.push({ row: ++row, alarmId: 'S9', text: 'Alarm buffer overflow', alarmClass: 'System', event: 'raise', at: at(4000), overflow: true });
    records.push({ ...alarm('OO', 3990, 10)[0]!, timeFlag: 'out-of-order' });
    records.push(...alarm('LATE', 4 * 3600, 10)); // > 1 h without rows during production before it
    for (const r of records) r.fileId = 'file-1';
    const r = run({ records, to: at(5 * 3600) });
    const k = r.kpis;
    expect(k.from).toBe(at(0));
    expect(k.to).toBe(at(5 * 3600));
    expect(k.avgPer10Min).toBeCloseTo(11 / 30, 2);
    expect(k.chattering).toEqual([{ alarmId: 'CH', text: 'Alarm CH', count: 3 }]);
    expect(k.badActors[0]).toMatchObject({ alarmId: 'W', count: 5, category: 'N4' });
    expect(Object.values(k.byCategory).reduce((a, b) => a + b, 0)).toBe(11);
    expect(k.byCategory.N4).toBe(5);
    expect(k.hiddenShare).toBeCloseTo(5 / 11, 2);
    expect(k.weekly).toEqual([{ week: '2026-W10', count: 11, stops: 0, x1: 0 }]);
    const dq = k.dataQuality.find((d) => d.fileId === 'file-1')!;
    expect(dq.issues.join('\n')).toMatch(/1 gap\(s\) over 1 h during production/);
    expect(dq.issues.join('\n')).toMatch(/1 buffer overflow/);
    expect(dq.issues.join('\n')).toMatch(/1 row\(s\) out of time order/);
    expect(dq.score).toBe(100 - 5 - 15 - 3);
  });
});

describe('determinism', () => {
  it('same input -> same output, independent of record order', () => {
    const tagLog = base([tag('Line_Run', 1000, 0), tag('Line_Run', 1300, 1)]);
    const records = [...alarm('A', 995, 20), ...alarm('B', 998, 200), ...alarm('C', 3000, 5), ...alarm('C', 3010, 5), ...alarm('C', 3020, 5)];
    const a = run({ tagLog, records });
    const b = run({ tagLog, records: [...records].reverse() });
    const c = run({ tagLog, records });
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(JSON.stringify(c)).toBe(JSON.stringify(a));
    expect(a.occurrences[0]!.id).toMatch(/^occ_[0-9a-f]{14}$/);
    expect(a.stops[0]!.stop.id).toMatch(/^stop_[0-9a-f]{14}$/);
  });
});
