import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Block, ConeNode, LiveValue } from '@tagzon/api-contract';
import { coneSatisfaction, formatLive, isStale, keepKeys, mergeValues, STREAM_SILENCE_MS, type LiveCell } from './online/liveValues';
import { blockLiveKeys, buildKeyLookup, instanceKey, instancesOf, isLiveKey, leafPaths, MAX_DB_LIVE, operandKey, visibleKeys } from './code/onlineKeys';
import { appendLive, boolLane, downsample, isBoolSeries, seriesPaths, toPoints, valueExtent, withLiveTail, type Frame, type Pt } from './online/trendChart';
import { mapDisplayFormat, operandToKey, parseWatchTableXml, previewKeys } from './online/watchXml';
import { flattenCone } from './code/coneUtil';
import { sampleQueryString } from './api/client';

// ---------------------------------------------------------------- SSE values and staleness

const lv = (key: string, value: LiveValue['value'], quality = 'Good', ageMs = 100): LiveValue => ({ key, value, quality, ageMs });

describe('live value merging', () => {
  it('merges events into a new map, later entries win, other keys are kept', () => {
    const a = mergeValues(new Map(), [lv('tag:A', true), lv('tag:B', 5)], 1000);
    const b = mergeValues(a, [lv('tag:A', false), lv('tag:A', true, 'Good', 20)], 2000);
    expect(b).not.toBe(a);
    expect(a.get('tag:A')!.value).toBe(true);
    expect(b.get('tag:A')).toMatchObject({ value: true, ageMs: 20, receivedAt: 2000 });
    expect(b.get('tag:B')).toMatchObject({ value: 5, receivedAt: 1000 });
  });

  it('ignores entries without a key and normalises missing values and ages', () => {
    const m = mergeValues(new Map(), [{ key: '', value: 1, quality: 'Good', ageMs: 0 }, { key: 'tag:X', value: undefined as never, quality: '', ageMs: -5 }], 0);
    expect([...m.keys()]).toEqual(['tag:X']);
    expect(m.get('tag:X')).toMatchObject({ value: null, quality: 'Bad', ageMs: 0 });
  });

  it('drops unsubscribed keys (block change) and keeps identity when nothing changes', () => {
    const m = mergeValues(new Map(), [lv('tag:A', 1), lv('tag:B', 2)], 0);
    expect([...keepKeys(m, new Set(['tag:A'])).keys()]).toEqual(['tag:A']);
    expect(keepKeys(m, new Set(['tag:A', 'tag:B', 'tag:C']))).toBe(m);
  });

  it('greys values older than 3x sampling, silent streams and lost connections', () => {
    const cell: LiveCell = { key: 'tag:A', value: true, quality: 'Good', ageMs: 200, receivedAt: 10_000 };
    expect(isStale(cell, 10_500, 1000)).toBe(false);
    expect(isStale({ ...cell, ageMs: 5001 }, 10_500, 1000)).toBe(true);
    // sent old (e.g. subscribed just now), then confirmed by a later 'connected' status: current
    expect(isStale({ ...cell, ageMs: 60_000 }, 15_000, 500, { lastMessageAt: 15_000, connectedAt: 15_000 })).toBe(false);
    // a 'connected' status from before the value arrived does not confirm it
    expect(isStale({ ...cell, ageMs: 60_000 }, 10_500, 500, { connectedAt: 9_000 })).toBe(true);
    // with 500 ms sampling, a value sent 1.6 s old (one sync interval) is not stale
    expect(isStale({ ...cell, ageMs: 1600 }, 10_500, 500)).toBe(false);
    // unchanged values are not stale while status events keep coming
    expect(isStale(cell, 40_000, 1000, { lastMessageAt: 39_000 })).toBe(false);
    expect(isStale(cell, 10_000 + STREAM_SILENCE_MS + 1, 1000)).toBe(true);
    expect(isStale(cell, 10_100, 1000, { connected: false })).toBe(true);
    // slow sampling widens the silence window
    expect(isStale(cell, 10_000 + 20_000, 10_000)).toBe(false);
  });

  it('formats values per watch-table format; booleans are always 1/0', () => {
    expect(formatLive(true)).toBe('1');
    expect(formatLive(false, 'hex')).toBe('0');
    expect(formatLive(255, 'hex')).toBe('16#FF');
    expect(formatLive(5, 'bin')).toBe('2#101');
    expect(formatLive(12.5, 'dec')).toBe('12');
    expect(formatLive(80.123456, 'real')).toBe('80.123');
    expect(formatLive(3, 'bool')).toBe('1');
    expect(formatLive(null)).toBe('—');
  });
});

// ---------------------------------------------------------------- cone live satisfaction

const node = (key: string, negated: boolean, children: ConeNode[] = []): ConeNode => ({
  key,
  label: key,
  negated,
  path: [key],
  depth: 1,
  writers: [],
  kind: 'input',
  children,
});

describe('cone live satisfaction', () => {
  it('evaluates each condition against its required value, negation included', () => {
    // Motor_Run := Start AND NOT Fault AND NOT (Guard_Open OR NOT Reset_OK)
    const root = node('tag:Motor_Run', false, [node('tag:Start', false), node('tag:Fault', true), node('tag:GuardOr', true, [node('tag:Guard_Open', false), node('tag:Reset_OK', true)])]);
    const rows = flattenCone(root);
    const needs = Object.fromEntries(rows.map((r) => [r.node.key, r.need]));
    expect(needs).toEqual({ 'tag:Start': 1, 'tag:Fault': 0, 'tag:GuardOr': 0, 'tag:Guard_Open': 0, 'tag:Reset_OK': 1 });
    const good = (value: boolean) => ({ value, quality: 'Good' });
    expect(coneSatisfaction(needs['tag:Start']!, good(true))).toBe('yes');
    expect(coneSatisfaction(needs['tag:Fault']!, good(true))).toBe('no');
    expect(coneSatisfaction(needs['tag:Fault']!, good(false))).toBe('yes');
    expect(coneSatisfaction(needs['tag:Reset_OK']!, good(false))).toBe('no');
  });

  it('is unknown without a value, with bad quality or for non-boolean values', () => {
    expect(coneSatisfaction(1, undefined)).toBe('unknown');
    expect(coneSatisfaction(1, { value: true, quality: 'Bad_NodeIdUnknown' })).toBe('unknown');
    expect(coneSatisfaction(1, { value: null, quality: 'Bad_WaitingForInitialData' })).toBe('unknown');
    expect(coneSatisfaction(0, { value: 12, quality: 'Good' })).toBe('unknown');
    expect(coneSatisfaction(0, { value: false, quality: 'Good_Overload' })).toBe('yes');
  });
});

// ---------------------------------------------------------------- visible keys of a block

describe('visible keys for online mode', () => {
  it('collects tag, DB and address keys of the open block only, without locals, blocks and literals', async () => {
    const { buildProgram } = await import('./api/mock/program');
    const model = buildProgram(2);
    const lk = buildKeyLookup(model.tags, model.blocks);
    const ob1 = model.blocks.find((b) => b.id === 'OB1')!;
    const keys = visibleKeys(ob1, lk);
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of ['tag:Start_PB', 'tag:EStop_OK', 'tag:System_Running', 'tag:Motor1_Run', 'tag:Speed_Actual', 'tag:Fault_Ack_Edge']) expect(keys).toContain(k);
    expect(keys.every(isLiveKey)).toBe(true);
    expect(keys.some((k) => k.startsWith('block:') || k.startsWith('local:'))).toBe(false);
    // FB10 only uses its own interface (#Enable ...): nothing to subscribe without an instance
    expect(visibleKeys(model.blocks.find((b) => b.id === 'FB10')!, lk)).toEqual([]);
    // data blocks and protected blocks show no network
    expect(visibleKeys(model.blocks.find((b) => b.kind === 'DB')!, lk)).toEqual([]);
  });

  it('names operands like the cross-reference', () => {
    const lk = buildKeyLookup([{ name: 'Motor_Run', address: '%Q4.0', datatype: 'Bool' }], [{ id: 'DB10', kind: 'DB', name: 'Motor1_DB' }]);
    expect(operandKey({ raw: '%Q4.0', kind: 'address', address: '%Q4.0' }, 'OB1', lk)).toBe('tag:Motor_Run');
    expect(operandKey({ raw: '%M1.0', kind: 'address', address: '%M1.0' }, 'OB1', lk)).toBe('addr:%M1.0');
    expect(operandKey({ raw: 'DB10.DBX0.0', kind: 'db-member', db: 'DB10', name: 'Run' }, 'OB1', lk)).toBe('db:Motor1_DB.Run');
    expect(operandKey({ raw: '"Motor1_DB".State', kind: 'symbol', name: 'Motor1_DB.State' }, 'OB1', lk)).toBe('db:Motor1_DB.State');
    expect(operandKey({ raw: '"motor_run"', kind: 'symbol', name: 'motor_run' }, 'OB1', lk)).toBe('tag:Motor_Run');
    expect(operandKey({ raw: '#x', kind: 'local', name: 'x' }, 'FB1', lk)).toBe('local:FB1.x');
    expect(operandKey({ raw: '5', kind: 'literal' }, 'OB1', lk)).toBeUndefined();
    const block = { id: 'X', kind: 'FC', protected: true, networks: [] } as unknown as Block;
    expect(visibleKeys(block, lk)).toEqual([]);
  });
});

describe('online values of data blocks and FB instances', () => {
  const fb = {
    id: 'FB10',
    name: 'Motor_FB',
    kind: 'FB',
    protected: false,
    interface: [
      { section: 'Input', members: [{ name: 'Enable', datatype: 'Bool' }] },
      { section: 'Static', members: [{ name: 'State', datatype: 'Struct', members: [{ name: 'Running', datatype: 'Bool' }, { name: 'Hours', datatype: 'Real' }] }] },
      { section: 'Temp', members: [{ name: 'tmp', datatype: 'Int' }] },
    ],
    networks: [{ index: 1, accesses: [{ operand: { raw: '#Enable', kind: 'local', name: 'Enable' } }, { operand: { raw: '#tmp', kind: 'local', name: 'tmp' } }] }],
  } as unknown as Block;
  const lk = buildKeyLookup([], [{ id: 'FB10', kind: 'FB', name: 'Motor_FB' }]);

  it('lists the leaf members of a data block, capped for the gateway', () => {
    const members = Array.from({ length: MAX_DB_LIVE + 20 }, (_, i) => ({ name: `v${i}`, datatype: 'Int' }));
    const db = { id: 'DB5', name: 'Plant_Data', kind: 'DB', protected: false, networks: [], interface: [{ section: 'Static', members }] } as unknown as Block;
    const r = blockLiveKeys(db, lk);
    expect(r.total).toBe(MAX_DB_LIVE + 20);
    expect(r.keys).toHaveLength(MAX_DB_LIVE);
    expect(r.keys[0]).toBe('db:Plant_Data.v0');
    expect(leafPaths(fb.interface)).toEqual(['Enable', 'State.Running', 'State.Hours', 'tmp']);
  });

  it("reads an FB's inputs, outputs and statics from the chosen instance DB, never its temps", () => {
    expect(instanceKey('local:FB10.Enable', fb, 'Motor1_DB')).toBe('db:Motor1_DB.Enable');
    expect(instanceKey('local:FB10.State.Running', fb, 'Motor1_DB')).toBe('db:Motor1_DB.State.Running');
    expect(instanceKey('local:FB10.tmp', fb, 'Motor1_DB')).toBe('local:FB10.tmp');
    expect(instanceKey('local:FB10.Enable', fb, undefined)).toBe('local:FB10.Enable');
    expect(blockLiveKeys(fb, lk, 'Motor1_DB').keys).toEqual(['db:Motor1_DB.Enable', 'db:Motor1_DB.State.Hours', 'db:Motor1_DB.State.Running']);
    expect(blockLiveKeys(fb, lk).keys).toEqual([]);
  });

  it('finds the instance DBs of an FB by id or name', () => {
    const blocks = [
      { id: 'DB1', kind: 'DB' as const, name: 'Motor2_DB', instanceOf: 'Motor_FB' },
      { id: 'DB2', kind: 'DB' as const, name: 'Motor1_DB', instanceOf: 'FB10' },
      { id: 'DB3', kind: 'DB' as const, name: 'Other', instanceOf: 'FB11' },
      { id: 'DB4', kind: 'DB' as const, name: 'Global' },
    ];
    expect(instancesOf({ id: 'FB10', name: 'Motor_FB' }, blocks)).toEqual(['Motor1_DB', 'Motor2_DB']);
  });
});

// ---------------------------------------------------------------- trend chart

const frame: Frame = { t0: 0, t1: 1000, x0: 0, x1: 100, yTop: 0, yBottom: 100, vMin: 0, vMax: 10 };

describe('trend downsampling and SVG paths', () => {
  it('keeps min/max per bucket so a short pulse survives downsampling', () => {
    const pts: Pt[] = Array.from({ length: 1000 }, (_, i) => ({ t: i, v: i === 503 ? 9 : 1 }));
    const ds = downsample(pts, 0, 1000, 10);
    expect(ds).toHaveLength(10);
    const b = ds[5]!;
    expect(b).toMatchObject({ min: 1, max: 9, v: 1, t: 599 });
    expect(ds.filter((p) => p.max === 9)).toHaveLength(1);
    // incoming min/max (server buckets) are folded in, and short input is returned as is
    expect(downsample([{ t: 1, v: 2, min: 0, max: 4 }], 0, 10, 5)).toEqual([{ t: 1, v: 2, min: 0, max: 4 }]);
    const merged = downsample([{ t: 0, v: 2, min: 1, max: 3 }, { t: 1, v: 2 }, { t: 2, v: 5, min: -1, max: 6 }], 0, 10, 1);
    expect(merged).toEqual([{ t: 2, v: 5, min: -1, max: 6 }]);
  });

  it('builds a step line (values hold until the next sample) with gaps at nulls and a band only where min/max differ', () => {
    const { line, band } = seriesPaths(
      [
        { t: 0, v: 0 },
        { t: 500, v: 5, min: 2, max: 8 },
        { t: 600, v: null },
        { t: 1000, v: 10 },
      ],
      frame,
    );
    // 0 holds until t=500, steps to 5, 5 holds until the null at t=600, then 10 starts a new run
    expect(line).toBe('M 0 100 L 50 100 L 50 50 L 60 50 M 100 0');
    expect(band).toBe('M 0 100 L 50 20 L 50 80 L 0 100 Z');
    expect(seriesPaths([{ t: 0, v: 1 }, { t: 1000, v: 2 }], frame).band).toBe('');
  });

  it('runs the last value on to now, never past the window', () => {
    expect(seriesPaths([{ t: 0, v: 0 }, { t: 200, v: 10 }], frame, 700).line).toBe('M 0 100 L 20 100 L 20 0 L 70 0');
    expect(seriesPaths([{ t: 0, v: 0 }], frame, 5000).line).toBe('M 0 100 L 100 100');
    // a value that went bad is not continued
    expect(seriesPaths([{ t: 0, v: 0 }, { t: 300, v: null }], frame, 900).line).toBe('M 0 100 L 30 100');
  });

  it('adds live values after the recorded samples', () => {
    const rec: Pt[] = [{ t: 100, v: 1 }, { t: 200, v: 2 }];
    expect(withLiveTail(rec, [{ t: 150, v: 9 }, { t: 250, v: 3 }, { t: 300, v: null }], 0)).toEqual([...rec, { t: 250, v: 3 }, { t: 300, v: null }]);
    expect(withLiveTail([], [{ t: 50, v: 1 }, { t: 150, v: 2 }], 100)).toEqual([{ t: 150, v: 2 }]);
    let tail: Pt[] = [];
    tail = appendLive(tail, { t: 1000, v: 1 }, 1000, 500);
    tail = appendLive(tail, { t: 1000, v: 1 }, 1100, 500); // same value event again: not added twice
    tail = appendLive(tail, { t: 1600, v: 2 }, 1600, 500); // the first point is now older than 500 ms
    expect(tail).toEqual([{ t: 1600, v: 2 }]);
  });

  it('draws booleans as step lanes with pulse ticks and TRUE fills', () => {
    const lane = boolLane(
      [
        { t: 0, v: 0 },
        { t: 200, v: 1 },
        { t: 500, v: 0, min: 0, max: 1 },
      ],
      frame,
      10,
      30,
    );
    expect(lane.step).toBe('M 0 30 L 20 30 L 20 30 L 20 10 L 50 10 L 50 10 L 50 30 L 100 30');
    expect(lane.fill).toBe('M 20 10 H 50 V 30 H 20 Z');
    expect(lane.pulses).toBe('M 50 10 V 30');
  });

  it('parses series, detects booleans and pads the value range', () => {
    const s = { points: [{ t: '2026-12-01T00:00:01Z', v: true }, { t: 'bad', v: false }, { t: '2026-12-01T00:00:00Z', v: false }] };
    expect(isBoolSeries(s)).toBe(true);
    expect(toPoints(s).map((p) => p.v)).toEqual([0, 1]);
    expect(isBoolSeries({ points: [{ t: 'x', v: 1 }] })).toBe(false);
    expect(valueExtent([{ t: 0, v: 5 }])).toEqual([4, 6]);
    expect(valueExtent([{ t: 0, v: 0, min: 0, max: 100 }])).toEqual([-5, 105]);
    expect(valueExtent([])).toEqual([0, 1]);
  });

  it('builds the samples query with encoded comma-separated keys', () => {
    expect(sampleQueryString({ keys: ['tag:A', 'db:DB 1.x'], from: 'F', to: 'T', maxPoints: 10 })).toBe('?keys=tag%3AA,db%3ADB%201.x&from=F&to=T&maxPoints=10');
  });
});

// ---------------------------------------------------------------- TIA watch table import preview

const WATCH_XML = `<?xml version="1.0" encoding="utf-8"?>
<Document>
  <SW.WatchAndForceTables.PlcWatchTable ID="0">
    <AttributeList><Name>Start &amp; stopp</Name></AttributeList>
    <ObjectList>
      <SW.WatchAndForceTables.PlcWatchTableEntry ID="1" CompositionName="Entries">
        <AttributeList><DisplayFormat>Bool</DisplayFormat><Name>"Start_PB"</Name></AttributeList>
      </SW.WatchAndForceTables.PlcWatchTableEntry>
      <SW.WatchAndForceTables.PlcWatchTableEntry ID="2" CompositionName="Entries">
        <AttributeList><DisplayFormat>Hex</DisplayFormat><ModifyValue>16#00FF</ModifyValue><Name>"Motor1_DB".State</Name></AttributeList>
      </SW.WatchAndForceTables.PlcWatchTableEntry>
      <SW.WatchAndForceTables.PlcWatchTableEntry ID="3" CompositionName="Entries">
        <AttributeList><Address>%MW20</Address><DisplayFormat>DEC+/-</DisplayFormat></AttributeList>
      </SW.WatchAndForceTables.PlcWatchTableEntry>
      <SW.WatchAndForceTables.PlcWatchTableEntry ID="4" CompositionName="Entries">
        <AttributeList><DisplayFormat>Floating-point number</DisplayFormat><Name>"Speed_Percent"</Name></AttributeList>
      </SW.WatchAndForceTables.PlcWatchTableEntry>
    </ObjectList>
  </SW.WatchAndForceTables.PlcWatchTable>
</Document>`;

describe('watch table XML preview', () => {
  it('reads name, rows, formats and keys; counts ignored modify values', () => {
    const p = parseWatchTableXml(WATCH_XML);
    expect(p.error).toBeUndefined();
    expect(p.name).toBe('Start & stopp');
    expect(p.ignoredModify).toBe(1);
    expect(p.rows.map((r) => [r.name, r.format, r.key])).toEqual([
      ['"Start_PB"', 'bool', 'tag:Start_PB'],
      ['"Motor1_DB".State', 'hex', 'db:Motor1_DB.State'],
      ['%MW20', 'dec', 'addr:%MW20'],
      ['"Speed_Percent"', 'real', 'tag:Speed_Percent'],
    ]);
    expect(previewKeys(p)).toHaveLength(4);
  });

  it('rejects other files and empty tables', () => {
    expect(parseWatchTableXml('<Document><SW.Blocks.FB/></Document>').error).toBe('not-watch-table');
    expect(parseWatchTableXml('<SW.WatchAndForceTables.PlcWatchTable><AttributeList><Name>x</Name></AttributeList></SW.WatchAndForceTables.PlcWatchTable>').error).toBe('empty');
    expect(mapDisplayFormat(undefined)).toBe('auto');
    expect(mapDisplayFormat('Binary')).toBe('bin');
    expect(operandToKey('Motor_Run')).toBe('tag:Motor_Run');
    expect(operandToKey('"Arr_DB".a[3].x')).toBe('db:Arr_DB.a.x');
    expect(operandToKey('  ')).toBeUndefined();
  });
});

// ---------------------------------------------------------------- read-only rule

const SRC = fileURLToPath(new URL('.', import.meta.url));
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? (n === 'i18n' ? [] : files(p)) : [p];
  });
}

describe('no control writes a PLC value outside the locked write service', () => {
  /** v0.12: writing single values exists only in src/write/ (write right, password + passkey, four eyes). */
  const WRITE_DIR = join(SRC, 'write');
  const inWriteDir = (f: string) => f.startsWith(WRITE_DIR);

  it('no UI component forces or modifies values; write-value controls only in src/write/', () => {
    const neverAnywhere = [/\bforc(e|ed|ing)\b/i, /modify\s*value/i, /modifyValue/i, /forceValue/i, /tvinga/i, /\bwrite(Node|Tag|Plc)\b/i];
    const onlyInWrite = [/skriv\s*värde/i, /\bwriteValue\b/i, /\bWriteValue\b/];
    const ui = files(SRC).filter((f) => f.endsWith('.tsx'));
    expect(ui.length).toBeGreaterThan(50);
    const hits: string[] = [];
    for (const f of ui) {
      const text = readFileSync(f, 'utf8');
      text.split('\n').forEach((line, i) => {
        if (neverAnywhere.some((re) => re.test(line)) || (!inWriteDir(f) && onlyInWrite.some((re) => re.test(line)))) hits.push(`${f}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(hits).toEqual([]);
  });

  it('only src/write/ calls the write routes, and every write action goes through the step-up dialog', () => {
    const calls = /api\.(requestWrite|decideWrite|setWrite|addWriteAllow|writeChallenge)\(/;
    const callers = files(SRC)
      .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts') && !f.includes(join('api', '')))
      .filter((f) => calls.test(readFileSync(f, 'utf8')));
    expect(callers.length).toBeGreaterThan(0);
    expect(callers.filter((f) => !inWriteDir(f))).toEqual([]);
    const view = readFileSync(join(WRITE_DIR, 'WriteView.tsx'), 'utf8');
    // requests, decisions, switching on and allow-list entries are sent only from inside onProven (with a stepUp)
    for (const m of view.matchAll(/await api\.(requestWrite|decideWrite|setWrite|addWriteAllow)\(([^;]*)\);/g)) expect(m[2]).toMatch(/stepUp/);
    // switching off is the one call without proof (stopping must always be easy)
    expect(view).toMatch(/api\.setWrite\(machineId, \{ enabled: false \}\)/);
  });

  it('the API client has no route that sends a value to the PLC', () => {
    const client = readFileSync(join(SRC, 'api', 'client.ts'), 'utf8');
    expect(client).not.toMatch(/\/live\/(write|set|modify|force)/i);
    expect(client).not.toMatch(/\b(force|modify|write)(Value|Values|Tag)\b/i);
  });
});

// ---------------------------------------------------------------- mock R3

describe('mock R3 API', () => {
  it('pins the certificate, streams values through a fake EventSource and serves trends and events', async () => {
    const store = new Map<string, string>();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    const { mockApi } = await import('./api/mock');
    await mockApi.login({ username: 'admin', password: 'admin' });
    const c = (await mockApi.getOnlineConfig('m1'))!;
    expect(c.status.serverCertificate?.approved).toBe(false);
    expect(c.status.state).not.toBe('connected');
    expect(c.status.missingNodes.length).toBe(1);
    expect(c.status.writableNodes.length).toBe(1);
    expect(c.status.certificateExpiresSoon).toBe(true);
    expect(await mockApi.getOnlineConfig('m2')).toBeNull();
    const ok = await mockApi.approveCertificate('m1', c.status.serverCertificate!.thumbprint);
    expect(ok.status.state).toBe('connected');

    const src = mockApi.openLive('m1', ['tag:Motor1_Run', 'tag:Speed_Actual', 'tag:Pointer_Index', 'db:Drive_DB.Error']);
    const got: LiveValue[][] = [];
    let status = 0;
    src.addEventListener('values', (e) => got.push(JSON.parse(e.data)));
    src.addEventListener('status', () => status++);
    await new Promise((r) => setTimeout(r, 700));
    src.close();
    expect(status).toBeGreaterThan(0);
    expect(got[0]!.every((v) => v.quality === 'Bad_WaitingForInitialData')).toBe(true);
    const latest = new Map(got.flat().map((v) => [v.key, v]));
    expect(typeof latest.get('tag:Motor1_Run')!.value).toBe('boolean');
    expect(latest.get('db:Drive_DB.Error')!.quality).toBe('Bad_NodeIdUnknown');
    expect(latest.get('tag:Pointer_Index')!.ageMs).toBeGreaterThan(3000);

    const to = new Date();
    const from = new Date(to.getTime() - 60 * 60_000);
    const [speed, run] = await mockApi.samples('m1', { keys: ['tag:Speed_Actual', 'tag:Motor1_Run'], from: from.toISOString(), to: to.toISOString(), maxPoints: 200 });
    expect(speed!.points.length).toBeGreaterThan(50);
    expect(speed!.points.length).toBeLessThanOrEqual(201);
    expect(run!.points.some((p) => p.min === 0 && p.max === 1)).toBe(true);
    await expect(mockApi.createTrend('m1', { key: 'db:Drive_DB.Error' })).rejects.toMatchObject({ status: 409, code: 'not-online' });
    await expect(mockApi.createTrend('m1', { key: 'tag:Nope' })).rejects.toMatchObject({ status: 400, code: 'not-mapped' });

    const events = await mockApi.plcEvents('m1', { from: new Date(to.getTime() - 24 * 3600_000).toISOString() });
    expect(events.some((e) => e.kind === 'alarm' && e.id === '3')).toBe(true);
    expect(events.some((e) => e.kind === 'diagnostic')).toBe(true);
    const tree = await mockApi.deviceTree('m1');
    expect(tree.every((d) => d.state !== 'unknown')).toBe(true);

    const w = await mockApi.watchTableFromXref('m1', 'Villkor', 'tag:System_Running');
    expect(w.keys[0]!.key).toBe('tag:System_Running');
    expect(w.keys.map((k) => k.key)).toContain('tag:EStop_OK');
    expect(w.keys.length).toBeLessThanOrEqual(30);

    const revoked = await mockApi.approveCertificate('m1', null);
    expect(revoked.status.serverCertificate?.approved).toBe(false);
    const created = await mockApi.putOnlineConfig('m2', { enabled: true, endpointUrl: 'opc.tcp://10.0.0.5:4840' });
    expect(created.gatewayToken).toMatch(/^gwt_/);
    expect((await mockApi.getOnlineConfig('m2'))!.gatewayToken).toBeUndefined();
  });
});
