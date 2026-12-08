import { describe, expect, it } from 'vitest';
import type { InstalledItem, IoPoint, LoopCheck, LoopPointInput } from '@technician/api-contract';
import { countByStatus, filterItems, groupAdvisories, isObsolete, openAdvisoryItems, sortItems, cvssRating } from './lifecycle/lifecycleUtil';
import { filterIo, groupIo, ioToCsv, ioXrefKey, recheckKeys, selectableKeys, splitSafety } from './io/ioUtil';
import { backoffMs, PointQueue, type PendingPoint, type PointStore } from './io/pointQueue';
import { parseBulkRows } from './machines/bulkParse';

// ---------------------------------------------------------------- lifecycle

const item = (over: Partial<InstalledItem>): InstalledItem => ({
  machineId: 'm1',
  machineName: 'A',
  versionId: 'v1',
  hardwareId: 'h',
  name: 'x',
  type: 'io',
  status: 'active',
  advisories: [],
  ...over,
});

describe('lifecycle helpers', () => {
  const items = [
    item({ hardwareId: 'a', status: 'active', slot: 2 }),
    item({ hardwareId: 'b', status: 'discontinued', machineId: 'm2', machineName: 'B', type: 'cpu' }),
    item({ hardwareId: 'c', status: 'unknown' }),
    item({ hardwareId: 'd', status: 'end-of-support', slot: 1 }),
    item({
      hardwareId: 'e',
      status: 'active',
      slot: 3,
      advisories: [{ id: 'SSA-1', title: 't', match: 'affected', reason: 'r', cvss: 7.5 }],
    }),
    item({ hardwareId: 'f', status: 'phase-out', advisories: [{ id: 'SSA-1', title: 't', match: 'review', reason: 'r', cvss: 7.5 }] }),
  ];

  it('counts every status, including zero ones', () => {
    expect(countByStatus(items)).toEqual({ active: 2, 'phase-out': 1, discontinued: 1, 'end-of-support': 1, unknown: 1 });
    expect(countByStatus([])).toEqual({ active: 0, 'phase-out': 0, discontinued: 0, 'end-of-support': 0, unknown: 0 });
  });

  it('sorts by severity, open advisories first within a status, unknown last', () => {
    expect(sortItems(items).map((i) => i.hardwareId)).toEqual(['d', 'b', 'f', 'e', 'a', 'c']);
  });

  it('filters by status, obsolete group, machine and type', () => {
    expect(filterItems(items, { status: 'obsolete' }).map((i) => i.hardwareId)).toEqual(['b', 'd', 'f']);
    expect(filterItems(items, { machineId: 'm2' }).map((i) => i.hardwareId)).toEqual(['b']);
    expect(filterItems(items, { type: 'cpu', status: 'active' })).toEqual([]);
    expect(filterItems(items, { advisoriesOnly: true }).map((i) => i.hardwareId)).toEqual(['e', 'f']);
    expect(isObsolete('active')).toBe(false);
  });

  it('counts open advisories and groups hits by advisory', () => {
    expect(openAdvisoryItems(items)).toBe(1);
    const reviewed = items.map((i) =>
      i.hardwareId === 'e' ? { ...i, advisories: i.advisories.map((h) => ({ ...h, review: { state: 'mitigated' as const, note: '', byName: 'x', at: '' } })) } : i,
    );
    expect(openAdvisoryItems(reviewed)).toBe(0);
    const g = groupAdvisories(items);
    expect(g).toHaveLength(1);
    expect(g[0]!.hits.map((h) => h.hit.match)).toEqual(['affected', 'review']);
    expect(cvssRating(7.5)).toBe('high');
    expect(cvssRating(undefined)).toBeUndefined();
  });
});

// ---------------------------------------------------------------- I/O list

const pt = (over: Partial<IoPoint>): IoPoint => ({
  key: 'S/0/1/0/0',
  station: 'S',
  rack: 0,
  slot: 1,
  channel: 0,
  direction: 'input',
  signal: 'digital',
  address: '%I0.0',
  safety: false,
  uses: 0,
  ...over,
});

describe('I/O helpers', () => {
  const points = [
    pt({ key: 'S/0/2/0/1', slot: 2, channel: 1, address: '%Q4.1', direction: 'output', symbol: 'Lamp' }),
    pt({ key: 'S/0/1/0/1', channel: 1, address: '%I0.1', symbol: 'Stop_PB', comment: 'Stop button' }),
    pt({ key: 'addr:%I30.0', station: undefined, rack: undefined, slot: undefined, channel: 0, address: '%I30.0', noModule: true, symbol: 'Spare' }),
    pt({ key: 'S/0/1/0/0', channel: 0, address: '%I0.0' }),
    pt({ key: 'F/0/1/0/0', station: 'F', address: '%I10.0', safety: true, symbol: 'Guard' }),
  ];

  it('groups by station/rack/slot in order with no-module last', () => {
    const g = groupIo(points);
    expect(g.map((x) => x.id)).toEqual(['F/0/1', 'S/0/1', 'S/0/2', 'no-module']);
    expect(g[1]!.points.map((p) => p.channel)).toEqual([0, 1]);
    expect(g[3]!.noModule).toBe(true);
  });

  it('splits safety points out', () => {
    const { normal, safety } = splitSafety(points);
    expect(safety.map((p) => p.symbol)).toEqual(['Guard']);
    expect(normal).toHaveLength(4);
    expect(selectableKeys(points)).not.toContain('F/0/1/0/0');
  });

  it('searches address without % and case, symbol and comment', () => {
    expect(filterIo(points, { q: 'i0.1' }).map((p) => p.key)).toEqual(['S/0/1/0/1']);
    expect(filterIo(points, { q: '%q4' }).map((p) => p.symbol)).toEqual(['Lamp']);
    expect(filterIo(points, { q: 'button' })).toHaveLength(1);
    expect(filterIo(points, { direction: 'output' })).toHaveLength(1);
    expect(filterIo(points, { spareOnly: true }).map((p) => p.key)).toEqual(['S/0/1/0/0']);
  });

  it('builds xref keys and CSV', () => {
    expect(ioXrefKey({ symbol: 'Lamp', address: '%Q4.1' })).toBe('tag:Lamp');
    expect(ioXrefKey({ address: '%I0.0' })).toBe('addr:%I0.0');
    const csv = ioToCsv([pt({ comment: 'a;b' })], ['h1', 'h2']);
    expect(csv.startsWith('﻿h1;h2\r\n')).toBe(true);
    expect(csv).toContain('"a;b"');
  });

  it('pre-selects nok and open points for a recheck, skipping safety and vanished points', () => {
    const prev: Pick<LoopCheck, 'pointKeys' | 'results'> = {
      pointKeys: ['S/0/1/0/0', 'S/0/1/0/1', 'S/0/2/0/1', 'gone', 'F/0/1/0/0'],
      results: [
        { key: 'S/0/1/0/0', result: 'nok', photos: [], checkedByName: 'a', witnessName: 'b', at: '2026-01-01T00:00:00Z', address: '%I0.0' },
        { key: 'S/0/1/0/0', result: 'ok', photos: [], checkedByName: 'a', witnessName: 'b', at: '2026-01-02T00:00:00Z', address: '%I0.0' },
        { key: 'S/0/1/0/1', result: 'nok', photos: [], checkedByName: 'a', witnessName: 'b', at: '2026-01-01T00:00:00Z', address: '%I0.1' },
      ],
    };
    expect(recheckKeys(prev, points)).toEqual(['S/0/1/0/1', 'S/0/2/0/1']);
  });
});

// ---------------------------------------------------------------- point queue

function memStore(initial: PendingPoint[] = []): PointStore & { data: PendingPoint[] } {
  const s = {
    data: initial,
    load: () => s.data,
    save: (all: PendingPoint[]) => {
      s.data = all;
    },
  };
  return s;
}
const input = (result: LoopPointInput['result'] = 'ok'): LoopPointInput => ({ result, checkedByName: 'A', witnessName: 'B' });
const check = { id: 'c1' } as LoopCheck;

describe('PointQueue', () => {
  it('sends in order, removes sent items and persists', async () => {
    const store = memStore();
    const sent: string[] = [];
    const q = new PointQueue(store, async (_c, key) => {
      sent.push(key);
      return check;
    });
    q.enqueue('c1', 'k1', 'u1', input());
    q.enqueue('c1', 'k2', 'u1', input('nok'));
    expect(store.data).toHaveLength(2);
    const r = await q.flush('u1');
    expect(sent).toEqual(['k1', 'k2']);
    expect(r.sent).toBe(2);
    expect(r.checks.get('c1')).toBe(check);
    expect(q.pending()).toEqual([]);
    expect(store.data).toEqual([]);
  });

  it('replaces a pending result for the same point', () => {
    const q = new PointQueue(memStore(), async () => check);
    q.enqueue('c1', 'k1', 'u1', input('ok'));
    q.enqueue('c1', 'k1', 'u1', input('nok'));
    expect(q.pending()).toHaveLength(1);
    expect(q.get('c1', 'k1')!.input.result).toBe('nok');
  });

  it('backs off when offline and stops the run, then retries when due', async () => {
    let now = 1_000_000;
    let online = false;
    const calls: string[] = [];
    const q = new PointQueue(
      memStore(),
      async (_c, key) => {
        calls.push(key);
        if (!online) throw Object.assign(new Error('Network error'), { status: 0 });
        return check;
      },
      () => now,
    );
    q.enqueue('c1', 'k1', 'u1', input());
    q.enqueue('c1', 'k2', 'u1', input());
    const r1 = await q.flush('u1');
    expect(r1).toMatchObject({ sent: 0, failed: 1 });
    expect(calls).toEqual(['k1']);
    expect(q.get('c1', 'k1')!.attempts).toBe(1);
    expect(q.get('c1', 'k1')!.nextAttemptAt).toBe(now + backoffMs(1));
    // k2 was not tried and is still due; k1 waits.
    online = true;
    await q.flush('u1');
    expect(calls).toEqual(['k1', 'k2']);
    now += backoffMs(1);
    await q.flush('u1');
    expect(calls).toEqual(['k1', 'k2', 'k1']);
    expect(q.pending()).toEqual([]);
  });

  it('marks 4xx as rejected, keeps it, and only sends own items', async () => {
    const q = new PointQueue(memStore(), async (_c, key) => {
      if (key === 'bad') throw Object.assign(new Error('completed'), { status: 409 });
      return check;
    });
    q.enqueue('c1', 'bad', 'u1', input());
    q.enqueue('c1', 'other', 'u2', input());
    await q.flush('u1');
    expect(q.get('c1', 'bad')!.rejected).toBe(true);
    expect(q.get('c1', 'other')).toBeDefined();
    expect(q.nextDue('u1')).toBeUndefined();
    q.retryAll();
    expect(q.get('c1', 'bad')!.rejected).toBe(false);
  });

  it('caps backoff', () => {
    expect(backoffMs(1)).toBe(2000);
    expect(backoffMs(20)).toBe(60_000);
  });
});

// ---------------------------------------------------------------- bulk rows

describe('parseBulkRows', () => {
  it('accepts semicolon, tab and comma rows and trims cells', () => {
    const r = parseBulkRows(' Linje A ; SN-1 ; Fabrik ; L1 \nLinje B\tSN-2\tFabrik\nLinje C, SN-3\n\n');
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([
      { name: 'Linje A', serial: 'SN-1', site: 'Fabrik', line: 'L1' },
      { name: 'Linje B', serial: 'SN-2', site: 'Fabrik' },
      { name: 'Linje C', serial: 'SN-3' },
    ]);
  });

  it('skips an optional header row', () => {
    expect(parseBulkRows('namn;serienummer;plats;linje\nM1;S1').rows).toEqual([{ name: 'M1', serial: 'S1' }]);
    expect(parseBulkRows('name,serial\nM1,S1').rows).toEqual([{ name: 'M1', serial: 'S1' }]);
  });

  it('rejects rows without serial or name and duplicate serials', () => {
    const r = parseBulkRows('M1;S1\nM2;\nM3\n;S4\nM5;s1\n"M6";"S6"');
    expect(r.rows).toEqual([
      { name: 'M1', serial: 'S1' },
      { name: 'M6', serial: 'S6' },
    ]);
    expect(r.errors.map((e) => [e.line, e.reason])).toEqual([
      [2, 'no-serial'],
      [3, 'no-serial'],
      [4, 'no-name'],
      [5, 'duplicate-serial'],
    ]);
  });
});

describe('mock I/O list', () => {
  it('builds about 40 points with 2 safety points and 1 without a module', async () => {
    const { buildIo } = await import('./api/mock/r1');
    const { buildProgram } = await import('./api/mock/program');
    const io = buildIo(buildProgram(2));
    expect(io.length).toBeGreaterThanOrEqual(38);
    expect(io.length).toBeLessThanOrEqual(45);
    expect(io.filter((p) => p.safety)).toHaveLength(2);
    expect(io.filter((p) => p.noModule).map((p) => p.key)).toEqual(['addr:%I30.0']);
    expect(new Set(io.map((p) => p.key)).size).toBe(io.length);
  });
});

describe('mock R1 API', () => {
  it('serves lifecycle, loop checks and compliance for the demo data', async () => {
    const store = new Map<string, string>();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    const { mockApi } = await import('./api/mock');
    await mockApi.login({ username: 'admin', password: 'admin' });
    const base = await mockApi.lifecycle();
    expect(base.counts.discontinued).toBeGreaterThan(0);
    expect(base.counts.active).toBeGreaterThan(0);
    expect(base.items.some((i) => i.record && !i.record.confirmed)).toBe(true);
    const hits = base.items.flatMap((i) => i.advisories);
    expect(hits.map((h) => h.match).sort()).toEqual(['affected', 'possibly-affected']);
    expect(base.openAdvisories).toBe(2);
    await mockApi.reviewAdvisory('m1', 'SSA-000000-DEMO', { state: 'mitigated', note: 'Segmented network' });
    expect((await mockApi.lifecycle()).openAdvisories).toBe(1);

    const checks = await mockApi.listLoopChecks('m1');
    expect(checks.map((c) => c.status)).toEqual(['in-progress', 'completed']);
    const done = checks[1]!;
    expect(done.protocolDocumentId).toBeDefined();
    expect(done.logbookEntryId).toBeDefined();
    expect(done.counts.nok).toBe(2);
    expect(done.counts.open).toBe(1);
    await expect(mockApi.saveLoopPoint(done.id, done.pointKeys[0]!, { result: 'ok', checkedByName: 'a', witnessName: 'b' })).rejects.toMatchObject({ status: 409 });
    const re = await mockApi.createLoopCheck('m1', { versionId: 'm1-v2', title: 'x', recheckOf: done.id });
    expect(re.pointKeys).toHaveLength(3);
    const after = await mockApi.saveLoopPoint(re.id, re.pointKeys[0]!, { result: 'na', checkedByName: '', witnessName: '' });
    expect(after.counts.na).toBe(1);
    expect(await mockApi.loopPointHistory(re.id, re.pointKeys[0]!)).toHaveLength(1);

    expect((await mockApi.getCompliance('m1')).manufacturer).toBe('Demo Maskinbyggare AB');
    const pub = await mockApi.publicMachine('k7f3q9');
    expect(pub?.hasSbom).toBe(true);
    expect('publicSbom' in (pub?.compliance ?? {})).toBe(false);
    expect(pub?.documents[0]?.sha256).toHaveLength(64);
    const created = await mockApi.bulkCreateMachines([{ name: 'A', serial: 'SN-9001' }], 'm1');
    expect((await mockApi.getCompliance(created[0]!.id)).ceMarked).toBe(true);
    await expect(mockApi.bulkCreateMachines([{ name: 'B', serial: 'SN-9001' }])).rejects.toMatchObject({ status: 409 });
  });
});
