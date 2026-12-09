/**
 * End-to-end on the synthetic demo dataset (fixtures/alarms/demo, made by generate.ts).
 * Cones are stubs built from the fixture's own trigger map (trigger-map.json): each alarm's trigger
 * tag expanded through the program logic listed there (see helpers.coneFromLogic). The real cones
 * come from @technician/analysis; this keeps the test independent of it.
 */
import { describe, expect, it } from 'vitest';
import { NOMINAL } from '@technician/api-contract';
import { analyse, backtest, importFile } from '../src/index.js';
import { demoTriggerMap, readDemo } from './helpers.js';

const TZ = 'Europe/Stockholm';

function loadDemo() {
  const alarms = importFile('alarm-log', 'alarm-log.csv', readDemo('alarm-log.csv'), { timezone: TZ, fileId: 'f-alarms' });
  const tags = importFile('tag-log', 'tag-log.csv', readDemo('tag-log.csv'), { timezone: TZ, fileId: 'f-tags' });
  const stops = importFile('stops', 'stops.csv', readDemo('stops.csv'), { timezone: TZ, fileId: 'f-stops' });
  const hmi = importFile('hmi-alarms', 'hmi-alarms.csv', readDemo('hmi-alarms.csv'), { timezone: TZ });
  return { alarms, tags, stops, hmi };
}

describe('demo fixture end-to-end', () => {
  const { alarms, tags, stops, hmi } = loadDemo();
  const tm = demoTriggerMap();
  const input = {
    records: alarms.records,
    hmiAlarms: hmi.records,
    tagLog: tags.records,
    stopList: stops.records,
    states: tm.states,
    coneFor: tm.coneFor,
    triggerKeyOf: tm.triggerKeyOf,
    logbookPriors: [],
    labels: { occurrence: new Map(), stop: new Map() },
  };
  const result = analyse(input);

  it('imports all four files', () => {
    expect(alarms.file.format).toBe('wincc-advanced-csv');
    expect(alarms.file.warnings.join(' ')).toMatch(/windows-1252/);
    expect(alarms.records.some((r) => r.text === 'Motor M1 överlast')).toBe(true);
    expect(alarms.records.filter((r) => r.overflow)).toHaveLength(2); // raise + clear of one message
    expect(tags.file.format).toBe('wincc-taglog-csv');
    expect(stops.records).toHaveLength(32);
    expect(hmi.records).toHaveLength(22);
  });

  it('reads the repeated autumn hour from row order', () => {
    const manual = result.occurrences.filter((o) => o.alarmId === '17' && o.raisedAt.startsWith('2026-10-25'));
    expect(manual.map((o) => [o.raisedAt, o.timeFlag])).toEqual([
      ['2026-10-25T00:10:00.000Z', 'dst-ambiguous'], // 02:10 CEST
      ['2026-10-25T01:20:00.000Z', 'dst-ambiguous'], // 02:20 CET
    ]);
    expect(manual.every((o) => o.state === 'maintenance' && o.category === 'N1')).toBe(true);
  });

  it('finds stops, states, episodes and every category', () => {
    const s = result.stops.map((c) => c.stop);
    expect(s).toHaveLength(32);
    expect(s.filter((x) => x.planned)).toHaveLength(9);
    expect(s.every((x) => x.source === 'run-tag')).toBe(true);
    const floods = result.episodes.filter((e) => e.kind === 'flood');
    expect(floods).toHaveLength(1);
    const first = result.occurrences.find((o) => o.id === floods[0]!.firstOutId)!;
    expect(first).toMatchObject({ alarmId: '15', category: 'X1' });
    // outfeed jam stops: 6 and 20 at the same ms, the code says 20 is upstream
    const ties = result.episodes.filter((e) => e.kind === 'stop-window' && e.tieBrokenByCode);
    expect(ties).toHaveLength(3);
    for (const e of ties) expect(result.occurrences.find((o) => o.id === e.firstOutId)!.alarmId).toBe('20');
    for (const c of ['N1', 'N2', 'N3', 'N4', 'N5', 'X1', 'X2'] as const) expect(result.kpis.byCategory[c]).toBeGreaterThan(0);
    // every unplanned stop has an X1 first alarm
    for (const c of result.stops.filter((x) => !x.stop.planned)) expect(c.firstAlarm?.category).toBe('X1');
    expect(result.kpis.chattering[0]!.alarmId).toBe('21');
    expect(result.kpis.standing).toBe(1);
    expect(result.kpis.hiddenShare).toBeGreaterThan(0.5);
    const dq = result.kpis.dataQuality.find((d) => d.fileId === 'f-alarms')!;
    expect(dq.issues.join('\n')).toMatch(/buffer overflow/);
    expect(dq.issues.join('\n')).toMatch(/out of time order/);
    expect(dq.issues.join('\n')).toMatch(/repeated autumn hour/);
    expect(dq.score).toBeLessThan(100);
    expect(result.kpis.weekly.length).toBeGreaterThanOrEqual(5);
    // nominal rows are still there, only categorised
    expect(result.occurrences.filter((o) => NOMINAL.includes(o.category)).length).toBeGreaterThan(1000);
  });

  it('back-test: top-3 share >= 0.6', () => {
    const bt = backtest(result.stops);
    expect(bt.stopsWithCause).toBe(20);
    expect(bt.top3Share).toBeGreaterThanOrEqual(0.6);
    expect(bt.top3Share).toBeGreaterThanOrEqual(0.9); // only the "unknown cause" stop misses
    expect(bt.misses.map((m) => m.documentedCause)).toEqual(['Okänd orsak, återstartad']);
  });

  it('is deterministic', () => {
    const again = analyse({ ...input, records: [...input.records].reverse() });
    expect(JSON.stringify(again)).toBe(JSON.stringify(result));
  });
});
