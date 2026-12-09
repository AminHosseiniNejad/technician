import { describe, expect, it } from 'vitest';
import type { AlarmOccurrence, Assignment, Cone, ConeNode, Expr } from '@technician/api-contract';
import { assignmentTokens, exprRefs, exprTokens, splitAnnotation, tokenizeText, tokensText } from './code/exprText';
import { coneAsText, coneStats, flattenCone } from './code/coneUtil';
import { clip, layoutTimeline, ticks, timeScale } from './alarms/timeline';
import { countByCategory, filterOccurrences, formatDuration, inRange, isNominal } from './alarms/alarmUtil';
import { occurrenceQueryString } from './api/client';

// ---------------------------------------------------------------- expressions

const ref = (name: string, negated = false): Expr => ({ op: 'ref', key: `tag:${name}`, label: `"${name}"`, ...(negated ? { negated } : {}) });

describe('expression tokens', () => {
  it('renders Siemens-style text with brackets only where needed', () => {
    const e: Expr = { op: 'and', args: [{ op: 'or', args: [ref('Start_PB'), ref('Motor_Run')] }, ref('Stop_PB', true)] };
    expect(tokensText(exprTokens(e))).toBe('("Start_PB" OR "Motor_Run") AND NOT "Stop_PB"');
    const e2: Expr = { op: 'or', args: [{ op: 'and', args: [ref('A'), ref('B', true)] }, ref('C')] };
    expect(tokensText(exprTokens(e2))).toBe('"A" AND NOT "B" OR "C"');
    const e3: Expr = { op: 'not', arg: { op: 'or', args: [ref('A'), ref('B')] } };
    expect(tokensText(exprTokens(e3))).toBe('NOT ("A" OR "B")');
  });

  it('renders edges, comparisons, calls and opaque parts', () => {
    expect(tokensText(exprTokens({ op: 'edge', kind: 'pos', arg: ref('Ack') }))).toBe('P_TRIG("Ack")');
    expect(tokensText(exprTokens({ op: 'cmp', cmp: '>', left: ref('Level'), right: { op: 'const', value: '80' } }))).toBe('"Level" > 80');
    expect(tokensText(exprTokens({ op: 'call', name: 'TON', args: [{ name: 'IN', value: ref('Run') }, { name: 'PT', value: { op: 'const', value: 'T#5s' } }] }))).toBe(
      'TON(IN := "Run", PT := T#5s)',
    );
    expect(exprTokens({ op: 'opaque', text: 'x := 1' })).toEqual([{ t: 'opaque', text: '[x := 1]' }]);
  });

  it('collects every operand once, in order', () => {
    const e: Expr = { op: 'and', args: [ref('A'), { op: 'or', args: [ref('B'), ref('A')] }] };
    expect(exprRefs(e).map((r) => r.key)).toEqual(['tag:A', 'tag:B']);
  });

  it('tokenises the server text with clickable operands and marks the target', () => {
    const a: Assignment = {
      target: { key: 'tag:Motor_Run', label: '"Motor_Run"' },
      kind: '=',
      expr: { op: 'and', args: [{ op: 'or', args: [ref('Start_PB'), ref('Motor_Run')] }, ref('Stop_PB', true)] },
      text: '"Motor_Run" := ("Start_PB" OR "Motor_Run") AND NOT "Stop_PB"',
      blockId: 'OB1',
      network: 1,
    };
    const toks = assignmentTokens(a);
    expect(tokensText(toks)).toBe(a.text);
    const refs = toks.filter((x) => x.t === 'ref');
    expect(refs.map((x) => x.text)).toEqual(['"Motor_Run"', '"Start_PB"', '"Motor_Run"', '"Stop_PB"']);
    expect(refs.filter((x) => x.t === 'ref' && x.target)).toHaveLength(1);
    expect(toks.some((x) => x.t === 'kw' && x.text === 'NOT')).toBe(true);
  });

  it('respects identifier boundaries, longest labels and opaque brackets', () => {
    const refs = [
      { key: 'local:Run', label: '#Run' },
      { key: 'local:RunTime', label: '#RunTime' },
      { key: 'db:X.Y', label: '"DB".Y' },
      { key: 'db:X', label: '"DB"' },
    ];
    const toks = tokenizeText('#RunTime := #Run AND "DB".Y OR "DB".Z [#Run := 1]', refs);
    const r = toks.filter((x) => x.t === 'ref').map((x) => x.text);
    expect(r).toEqual(['#RunTime', '#Run', '"DB".Y', '"DB"']);
    expect(toks[toks.length - 1]).toEqual({ t: 'opaque', text: '[#Run := 1]' });
    expect(tokensText(toks)).toBe('#RunTime := #Run AND "DB".Y OR "DB".Z [#Run := 1]');
  });

  it('falls back to rendering when the text is empty (S/R with SET .. IF)', () => {
    const a: Assignment = { target: { key: 'tag:F', label: '"F"' }, kind: 'S', expr: ref('M'), text: '', blockId: 'OB1', network: 2 };
    expect(tokensText(assignmentTokens(a))).toBe('SET "F" IF "M"');
  });

  it('splits STL annotations', () => {
    expect(splitAnnotation('      L     "Pointer_Index"  // reads "Pointer_Index"')).toEqual({ code: '      L     "Pointer_Index"', note: 'reads "Pointer_Index"' });
    expect(splitAnnotation('// Scale raw value')).toEqual({ code: '// Scale raw value' });
  });
});

// ---------------------------------------------------------------- cone

const node = (key: string, over: Partial<ConeNode> = {}, children: ConeNode[] = []): ConeNode => ({
  key,
  label: `"${key}"`,
  negated: false,
  path: [key],
  depth: 0,
  writers: [],
  kind: 'input',
  children,
  ...over,
});

describe('cone flattening', () => {
  // Motor_Run := Enable AND NOT Fault; Enable := (Start OR Enable) AND Stop; Fault := Overload
  const enable = node('Enable', { kind: 'memory', path: ['Run', 'Enable'], writers: [{ blockId: 'OB1', network: 1, text: '' }] }, [
    node('Start', { path: ['Run', 'Enable', 'Start'], channel: 'PLC_1/0/2//0' }),
    node('Enable', { path: ['Run', 'Enable', 'Enable'], cycle: true, kind: 'memory', writers: [{ blockId: 'OB1', network: 1, text: '' }] }),
    node('Stop', { path: ['Run', 'Enable', 'Stop'] }),
  ]);
  const fault = node('Fault', { negated: true, kind: 'memory', path: ['Run', 'Fault'], writers: [{ blockId: 'FB10', network: 2, text: '' }] }, [
    node('Overload', { path: ['Run', 'Fault', 'Overload'] }),
  ]);
  const root = node('Run', { kind: 'output', writers: [{ blockId: 'OB1', network: 5, text: '' }] }, [enable, fault]);

  it('keeps the expression order, indents and flips the required value under a negation', () => {
    const rows = flattenCone(root);
    expect(rows.map((r) => [r.node.key, r.level, r.need])).toEqual([
      ['Enable', 1, 1],
      ['Start', 2, 1],
      ['Enable', 2, 1],
      ['Stop', 2, 1],
      ['Fault', 1, 0],
      ['Overload', 2, 0],
    ]);
    expect(rows[2]!.leaf).toBe(true);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });

  it('marks cut-offs and limits levels', () => {
    const cut = node('Run', {}, [node('X', { writers: [{ blockId: 'FC1', network: 1, text: '' }], path: ['Run', 'X'] })]);
    expect(flattenCone(cut)[0]!.cutOff).toBe(true);
    expect(flattenCone(root, 1).map((r) => r.node.key)).toEqual(['Enable', 'Fault']);
  });

  it('counts and writes a logbook text', () => {
    const cone: Cone = { root, leaves: [], truncated: false };
    expect(coneStats(cone)).toEqual({ conditions: 6, inputs: 3, cycles: 1, withChannel: 1 });
    const text = coneAsText(cone, (n) => (n ? 'måste vara 1' : 'måste vara 0'));
    expect(text.split('\n')[0]).toBe('"Run"');
    expect(text).toContain('    - "Overload": måste vara 0');
    expect(text).toContain('[PLC_1/0/2//0]');
  });
});

// ---------------------------------------------------------------- timeline

const T0 = Date.UTC(2026, 10, 10, 0, 0, 0);
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
let n = 0;
const occ = (alarmId: string, from: number, to: number | undefined, category: AlarmOccurrence['category'] = 'X2'): AlarmOccurrence => ({
  id: `o${++n}`,
  alarmId,
  text: `Alarm ${alarmId}`,
  raisedAt: iso(from),
  ...(to !== undefined ? { clearedAt: iso(to), durationMs: (to - from) * 60_000 } : {}),
  state: 'production',
  category,
  reason: 'r',
});

describe('timeline layout', () => {
  it('scales and clamps time to x and back', () => {
    const s = timeScale(T0, T0 + 100 * 60_000, 100, 300);
    expect(s.x(T0)).toBe(100);
    expect(s.x(T0 + 50 * 60_000)).toBe(200);
    expect(s.x(T0 - 1e9)).toBe(100);
    expect(s.x(T0 + 1e12)).toBe(300);
    expect(s.t(200)).toBe(T0 + 50 * 60_000);
  });

  it('picks nice ticks aligned to the clock', () => {
    const r = ticks(T0 + 7 * 60_000, T0 + 24 * 3600_000, 8, 0);
    expect(r.step).toBe(3 * 3600_000);
    expect(r.times[0]).toBe(T0 + 3 * 3600_000);
    expect(r.times.every((t) => (t - T0) % r.step === 0)).toBe(true);
    expect(r.times.length).toBeLessThanOrEqual(8);
  });

  it('lays out state bands and one row per alarm in order of first raise', () => {
    const s = timeScale(T0, T0 + 120 * 60_000, 0, 1200);
    const items = [occ('B', 30, 40), occ('A', 10, 12), occ('B', 60, undefined), occ('A', 100, 100.01)];
    const states = [
      { start: iso(-30), end: iso(20), state: 'production' as const },
      { start: iso(20), end: iso(50), state: 'production' as const },
      { start: iso(50), end: iso(80), state: 'setup' as const },
      { start: iso(200), end: iso(300), state: 'stopped' as const },
    ];
    const l = layoutTimeline(items, states, s, { top: 0, laneHeight: 30, rowHeight: 20, minBar: 4 });
    // Neighbouring production bands merge; out-of-range bands drop; clamped at the left edge.
    expect(l.bands.map((b) => [b.state, Math.round(b.x), Math.round(b.w)])).toEqual([
      ['production', 0, 500],
      ['setup', 500, 300],
    ]);
    expect(l.rows.map((r) => r.alarmId)).toEqual(['A', 'B']);
    expect(l.rows[1]!.y - l.rows[0]!.y).toBe(20);
    const a = l.rows[0]!.bars;
    expect(a[0]!.x).toBe(100);
    expect(a[0]!.w).toBe(20);
    expect(a[1]!.w).toBe(4); // minimum width
    const open = l.rows[1]!.bars[1]!;
    expect(open.open).toBe(true);
    expect(open.x + open.w).toBe(1200);
    expect(l.height).toBe(l.rowsTop + 2 * 20 + 8);
  });

  it('clips labels', () => {
    expect(clip('Motor 1: återkoppling saknas', 10)).toBe('Motor 1: …');
    expect(clip('kort', 10)).toBe('kort');
  });
});

// ---------------------------------------------------------------- hide nominal

describe('hide nominal filter and counts', () => {
  const items = [occ('1', 0, 1, 'N1'), occ('2', 5, 6, 'N2'), occ('3', 10, 11, 'X1'), occ('4', 20, 25, 'N5'), occ('5', 30, undefined, 'N4'), occ('6', 40, 41, 'X2')];

  it('folds N1–N4 away and reports how many were hidden', () => {
    const r = filterOccurrences(items, { hideNominal: true });
    expect(r.items.map((o) => o.category)).toEqual(['X1', 'N5', 'X2']);
    expect(r.hidden).toBe(3);
    expect(r.total).toBe(6);
    const off = filterOccurrences(items, { hideNominal: false });
    expect(off.items).toHaveLength(6);
    expect(off.hidden).toBe(0);
    expect(isNominal('N5')).toBe(false);
    expect(isNominal('N4')).toBe(true);
  });

  it('combines with categories, range and alarm id', () => {
    expect(filterOccurrences(items, { hideNominal: true, categories: ['N1', 'X1'] })).toMatchObject({ hidden: 1, total: 2 });
    const r = filterOccurrences(items, { from: iso(9), to: iso(35), hideNominal: true });
    // N4 raised at 30 and still active is in range; N2 cleared at 6 is not.
    expect(r.items.map((o) => o.alarmId)).toEqual(['3', '4']);
    expect(r.hidden).toBe(1);
    expect(filterOccurrences(items, { alarmId: '6' }).items).toHaveLength(1);
    expect(inRange(items[0]!, iso(2))).toBe(false);
  });

  it('counts per category and formats durations', () => {
    expect(countByCategory(items)).toEqual({ N1: 1, N2: 1, N3: 0, N4: 1, N5: 1, X1: 1, X2: 1 });
    expect(formatDuration(45_000)).toBe('45 s');
    expect(formatDuration(200_000)).toBe('3 min 20 s');
    expect(formatDuration(3_900_000)).toBe('1 h 5 min');
    expect(formatDuration(undefined)).toBe('–');
  });

  it('builds the occurrences query string', () => {
    expect(occurrenceQueryString({ category: ['X1', 'X2'], hideNominal: true, limit: 500 })).toBe('?category=X1%2CX2&hideNominal=1&limit=500');
    expect(occurrenceQueryString({ hideNominal: false })).toBe('');
  });
});

// ---------------------------------------------------------------- mock R2 API (runs the real analysis packages)

describe('mock R2 API', () => {
  it('serves code text, cones, stop cards and labels for the demo', async () => {
    const store = new Map<string, string>();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    const { mockApi } = await import('./api/mock');
    await mockApi.login({ username: 'admin', password: 'admin' });
    const text = await mockApi.blockText('m1-v2', 'OB1');
    expect(text[0]!.assignments[0]!.text).toContain('"System_Running" :=');
    const cone = await mockApi.cone('m1-v2', 'tag:System_Running', 4);
    expect(flattenCone(cone.root).some((r) => r.node.cycle)).toBe(true);
    expect(flattenCone(cone.root).find((r) => r.node.key === 'tag:Fault_Active')?.need).toBe(0);

    const stops = await mockApi.stops('ds1');
    expect(stops.length).toBeGreaterThan(10);
    expect(stops[0]!.stop.start >= stops[1]!.stop.start).toBe(true);
    const card = stops.find((s) => !s.stop.planned && s.causes.length)!;
    const labelled = await mockApi.labelStop('ds1', card.stop.id, { cause: card.causes[0]!.label, toLogbook: true });
    expect(labelled.label?.cause).toBe(card.causes[0]!.label);
    expect(labelled.label?.logbookEntryId).toBeDefined();

    const all = await mockApi.occurrences('ds1', { limit: 1 });
    const shown = await mockApi.occurrences('ds1', { hideNominal: true, limit: 1 });
    expect(shown.total).toBeLessThan(all.total);
    const bt = await mockApi.backtest('ds1');
    expect(bt.stopsWithCause).toBeGreaterThan(0);
  });
});
