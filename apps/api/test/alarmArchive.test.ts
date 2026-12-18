/**
 * v0.16 alarm service (alarm tree, active / acknowledged tables, alarm log) and archiver (policies, monitor / scan
 * storage, retrieval with post-processing, rollups and retention), through a simulated gateway.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AlarmLogEntry,
  AlarmTree,
  AlarmTreeNode,
  ArchiveAddResult,
  ArchiveOverview,
  ArchiveSeries,
  GatewayInstructions,
  GatewayStatus,
  GatewaySync,
  LiveSample,
  NodeMapping,
  OnlineConfig,
} from '@technician/api-contract';
import { acknowledge, evaluateReading, initialRuntime, step, type Runtime } from '../src/alarmTree/evaluate.js';
import { shouldStore, type Archiver } from '../src/archiver/archiver.js';
import type { AlarmServer } from '../src/alarmTree/server.js';
import { parseProcess } from '../src/archiver/retrieve.js';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

const BIT = 'db:Plant_Data.Conveyor.Running'; // Bool of the fixture
const LEVEL = 'db:Plant_Data.Limits.Max_Level'; // Real

// ================================================================ pure logic

describe('alarm logic', () => {
  const bit = { kind: 'bool', alarmWhen: true, severity: 'MAJOR' } as const;
  const cfg = (o: Partial<{ latching: boolean; delaySec: number; enabled: boolean }> = {}) => ({ latching: true, delaySec: 0, enabled: true, ...o });
  const run = (rt: Runtime, value: boolean, c = cfg(), now = 0) => step(rt, evaluateReading(bit, { value, quality: 'Good' }, rt.currentStatus), c, now, new Date(now).toISOString());

  it('latching: stays until acknowledged, then clears; acknowledging an active alarm keeps it as _ACK', () => {
    let r = run(initialRuntime(), true);
    expect(r.event).toBe('alarm');
    expect(r.next.state).toBe('MAJOR');
    r = run(r.next, false);
    expect(r.next.state).toBe('MAJOR'); // latched
    expect(r.next.currentSeverity).toBe('OK');
    const a = acknowledge(r.next, 'Tech', 'now');
    expect(a.cleared).toBe(true);
    expect(a.next.state).toBe('OK');

    r = run(initialRuntime(), true);
    const b = acknowledge(r.next, 'Tech', 'now');
    expect(b.next.state).toBe('MAJOR_ACK');
    expect(run(b.next, false).next.state).toBe('OK'); // acknowledged alarms clear with the value
  });

  it('non-latching clears by itself; a worse severity after an acknowledgement is a new alarm', () => {
    let r = run(initialRuntime(), true, cfg({ latching: false }));
    r = run(r.next, false, cfg({ latching: false }));
    expect(r.event).toBe('clear');
    expect(r.next.state).toBe('OK');

    const lim = { kind: 'limits', hi: 80, hihi: 95, hysteresis: 2 } as const;
    const go = (rt: Runtime, v: number) => step(rt, evaluateReading(lim, { value: v, quality: 'Good' }, rt.currentStatus), cfg(), 0, 'x');
    let s = go(initialRuntime(), 85);
    expect(s.next.state).toBe('MINOR');
    expect(s.next.status).toBe('HIGH_ALARM');
    s = { next: acknowledge(s.next, 'T', 'x').next, event: undefined };
    expect(s.next.state).toBe('MINOR_ACK');
    s = go(s.next, 96);
    expect(s.next.state).toBe('MAJOR');
    expect(s.next.status).toBe('HIHI_ALARM');
    // hysteresis: 94 is below hihi but within 2 of it, so HIHI holds
    expect(evaluateReading(lim, { value: 94, quality: 'Good' }, 'HIHI_ALARM').status).toBe('HIHI_ALARM');
    expect(evaluateReading(lim, { value: 92, quality: 'Good' }, 'HIHI_ALARM').status).toBe('HIGH_ALARM');
    expect(evaluateReading(lim, { value: 79, quality: 'Good' }, 'HIGH_ALARM').status).toBe('HIGH_ALARM');
    expect(evaluateReading(lim, { value: 77, quality: 'Good' }, 'HIGH_ALARM').status).toBe('NO_ALARM');
  });

  it('delay: the condition must last; bad quality is INVALID and never latches', () => {
    const c = cfg({ delaySec: 5 });
    let r = run(initialRuntime(), true, c, 0);
    expect(r.next.state).toBe('OK');
    expect(r.next.pendingSince).toBeTruthy();
    r = run(r.next, true, c, 4000);
    expect(r.next.state).toBe('OK');
    r = run(r.next, true, c, 5000);
    expect(r.next.state).toBe('MAJOR');
    // a short pulse within the delay never raises
    let p = run(initialRuntime(), true, c, 0);
    p = run(p.next, false, c, 1000);
    expect(p.next.state).toBe('OK');
    expect(p.next.pendingSince).toBeUndefined();

    let q = step(initialRuntime(), evaluateReading(bit, { value: true, quality: 'Bad_CommunicationError' }), cfg(), 0, 'x');
    expect(q.next.state).toBe('INVALID');
    q = run(q.next, false);
    expect(q.next.state).toBe('OK'); // INVALID does not latch
    expect(evaluateReading(bit, { missing: 'disconnected' }).severity).toBe('UNDEFINED');
  });
});

describe('archive policy and processing', () => {
  it('monitor stores changes beyond the deadband and quality changes; scan one value per period', () => {
    const mon = { method: 'monitor' as const, period_ms: 0, deadband: 0.5 };
    const last = { t: 1000, value: 10, quality: 'Good' };
    expect(shouldStore(mon, undefined, 0, 1, 'Good')).toBe(true);
    expect(shouldStore(mon, last, 2000, 10.4, 'Good')).toBe(false);
    expect(shouldStore(mon, last, 2000, 10.6, 'Good')).toBe(true);
    expect(shouldStore(mon, last, 2000, 10, 'Bad')).toBe(true);
    expect(shouldStore(mon, last, 500, 99, 'Good')).toBe(false); // older than the last stored
    const scan = { method: 'scan' as const, period_ms: 10_000, deadband: 0 };
    expect(shouldStore(scan, last, 9000, 50, 'Good')).toBe(false);
    expect(shouldStore(scan, last, 11_000, 10, 'Good')).toBe(true);
  });

  it('parses the post-processors', () => {
    expect(parseProcess(undefined)).toEqual({ op: 'optimized', n: 1000 });
    expect(parseProcess('mean_600')).toEqual({ op: 'mean', seconds: 600 });
    expect(parseProcess('raw')).toEqual({ op: 'raw' });
    expect(() => parseProcess('median_5')).toThrow();
    expect(() => parseProcess('mean_0')).toThrow();
  });
});

// ================================================================ through the API

describe('alarm tree and archiver (API)', () => {
  let c: Ctx;
  let cfg: OnlineConfig;
  let seq = 0;
  let map: Map<string, NodeMapping>;

  const status = (): GatewayStatus => ({ state: 'connected', missingNodes: [], writableNodes: [], subscribedItems: 2, backlog: 0 }) as GatewayStatus;
  const sample = (key: string, value: LiveSample['value'], at = new Date(), quality = 'Good'): LiveSample => ({ seq: ++seq, key, value, quality, sourceTime: at.toISOString(), serverTime: at.toISOString() });
  async function sync(samples: LiveSample[] = [], body: Partial<GatewaySync> = {}): Promise<GatewayInstructions> {
    const r = await c.app.inject({
      method: 'POST',
      url: '/api/gateway/sync',
      headers: { authorization: `Bearer ${cfg.gatewayToken}` },
      payload: { gatewayId: cfg.gatewayId, gatewayVersion: 'test', status: status(), fromSeq: samples[0]?.seq ?? seq + 1, samples, events: [], ...body },
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json();
  }
  const get = async <T>(url: string, cookie = c.tech): Promise<T> => {
    const r = await c.app.inject({ url, headers: { cookie } });
    expect(r.statusCode, r.body).toBe(200);
    return r.json() as T;
  };
  const post = (url: string, payload: unknown, cookie = c.admin, method: 'POST' | 'PUT' = 'POST') => c.app.inject({ method, url, headers: { cookie }, payload: payload as object });
  const tree = () => get<AlarmTree>(`/api/machines/${c.machineId}/alarm-tree`);
  const services = () => (c.app as unknown as { technicianServices: { alarmServer: AlarmServer; archiver: Archiver } }).technicianServices;
  const node = (t: AlarmTree, id: string) => t.nodes.find((n) => n.id === id)!;

  beforeAll(async () => {
    c = await setup('tech-alarmtree-');
    const put = await post(`/api/machines/${c.machineId}/online`, { enabled: true, endpointUrl: 'opc.tcp://127.0.0.1:4840' }, c.admin, 'PUT');
    expect(put.statusCode, put.body).toBe(200);
    cfg = put.json();
    map = new Map((await get<NodeMapping[]>(`/api/machines/${c.machineId}/online/nodes`, c.admin)).map((m) => [m.key, m]));
    expect(map.has(BIT) && map.has(LEVEL)).toBe(true);
  });
  afterAll(() => teardown(c));

  let area: AlarmTreeNode;
  let bitPoint: AlarmTreeNode;
  let levelPoint: AlarmTreeNode;

  it('admins build the tree; others may not; points must be PLC nodes', async () => {
    const a = await post(`/api/machines/${c.machineId}/alarm-tree/nodes`, { kind: 'area', name: 'Conveyor' });
    expect(a.statusCode, a.body).toBe(201);
    area = a.json();
    const denied = await post(`/api/machines/${c.machineId}/alarm-tree/nodes`, { kind: 'area', name: 'X' }, c.tech);
    expect(denied.statusCode).toBe(403);
    const bad = await post(`/api/machines/${c.machineId}/alarm-tree/nodes`, { kind: 'point', name: 'Nope', parentId: area.id, point: { key: 'tag:DoesNotExist', condition: { kind: 'bool' } } });
    expect(bad.statusCode).toBe(400);
    const p = await post(`/api/machines/${c.machineId}/alarm-tree/nodes`, {
      kind: 'point',
      name: 'Conveyor running',
      parentId: area.id,
      guidance: 'Check the belt',
      point: { key: BIT, condition: { kind: 'bool', alarmWhen: true, severity: 'MAJOR' }, latching: true },
    });
    expect(p.statusCode, p.body).toBe(201);
    bitPoint = p.json();
    expect(bitPoint.path).toBe('Conveyor / Conveyor running');
    const l = await post(`/api/machines/${c.machineId}/alarm-tree/nodes`, {
      kind: 'point',
      name: 'Max level',
      parentId: area.id,
      point: { key: LEVEL, condition: { kind: 'limits', hi: 80, hihi: 95 }, latching: false },
    });
    expect(l.statusCode, l.body).toBe(201);
    levelPoint = l.json();
    const cyc = await post(`/api/machines/${c.machineId}/alarm-tree/nodes/${area.id}`, { kind: 'area', name: 'Conveyor', parentId: area.id }, c.admin, 'PUT');
    expect(cyc.statusCode).toBe(400);
  });

  it('alarm points are monitored by the gateway right after the checksums', async () => {
    const instr = await sync();
    const keys = instr.nodes.map((n) => n.key);
    expect(keys).toContain(BIT);
    expect(keys).toContain(LEVEL);
  });

  it('raises, propagates to the area, acknowledges, latches and clears; everything is in the log', async () => {
    await sync([sample(BIT, true), sample(LEVEL, 85)]);
    let t = await tree();
    expect(node(t, bitPoint.id).state).toBe('MAJOR');
    expect(node(t, levelPoint.id).state).toBe('MINOR');
    expect(node(t, levelPoint.id).live?.status).toBe('HIGH_ALARM');
    expect(node(t, area.id).state).toBe('MAJOR');
    expect(node(t, area.id).counts).toMatchObject({ points: 2, active: 2 });
    expect(t.summary.active).toBe(2);

    // acknowledge the whole area: both become _ACK (still in alarm)
    const ack = await post(`/api/machines/${c.machineId}/alarm-tree/ack`, { nodeIds: [area.id], comment: 'seen' }, c.tech);
    expect(ack.statusCode, ack.body).toBe(200);
    t = ack.json();
    expect(node(t, bitPoint.id).state).toBe('MAJOR_ACK');
    expect(node(t, bitPoint.id).live?.ackBy).toBe('Tech One');
    expect(t.summary).toMatchObject({ active: 0, acknowledged: 2 });

    // un-acknowledge one, then the value returns to normal: latching point stays, non-latching clears
    t = (await post(`/api/machines/${c.machineId}/alarm-tree/unack`, { nodeIds: [bitPoint.id] }, c.tech)).json();
    expect(node(t, bitPoint.id).state).toBe('MAJOR');
    await sync([sample(BIT, false), sample(LEVEL, 50)]);
    t = await tree();
    expect(node(t, bitPoint.id).state).toBe('MAJOR');
    expect(node(t, bitPoint.id).live?.currentSeverity).toBe('OK');
    expect(node(t, levelPoint.id).state).toBe('OK'); // was acknowledged
    t = (await post(`/api/machines/${c.machineId}/alarm-tree/ack`, { nodeIds: [bitPoint.id] }, c.tech)).json();
    expect(node(t, bitPoint.id).state).toBe('OK');

    const log = await get<AlarmLogEntry[]>(`/api/machines/${c.machineId}/alarm-tree/log`);
    const kinds = log.map((e) => `${e.kind}:${e.path.split(' / ').pop()}`);
    expect(kinds).toEqual(expect.arrayContaining(['alarm:Conveyor running', 'alarm:Max level', 'ack:Conveyor running', 'unack:Conveyor running', 'clear:Max level']));
    const csv = await c.app.inject({ url: `/api/machines/${c.machineId}/alarm-tree/log.csv`, headers: { cookie: c.tech } });
    expect(csv.statusCode).toBe(200);
    expect(csv.body.split('\r\n')[0]).toBe('time,path,key,event,state,status,value,user,comment');
  });

  it('a short pulse within one sync still raises the alarm', async () => {
    const t0 = Date.now();
    await sync([sample(BIT, true, new Date(t0)), sample(BIT, false, new Date(t0 + 100))]);
    const t = await tree();
    expect(node(t, bitPoint.id).state).toBe('MAJOR');
    expect(node(t, bitPoint.id).live?.currentSeverity).toBe('OK');
    await post(`/api/machines/${c.machineId}/alarm-tree/ack`, { nodeIds: [bitPoint.id] }, c.tech);
  });

  it('shelving needs an end time within 7 days for technicians; shelved points never alarm', async () => {
    const forever = await post(`/api/machines/${c.machineId}/alarm-tree/enable`, { nodeIds: [bitPoint.id], enabled: false }, c.tech);
    expect(forever.statusCode).toBe(403);
    const tooLong = await post(`/api/machines/${c.machineId}/alarm-tree/enable`, { nodeIds: [bitPoint.id], enabled: false, until: new Date(Date.now() + 8 * 86_400_000).toISOString() }, c.tech);
    expect(tooLong.statusCode).toBe(400);
    const until = new Date(Date.now() + 3600_000).toISOString();
    const shelve = await post(`/api/machines/${c.machineId}/alarm-tree/enable`, { nodeIds: [bitPoint.id], enabled: false, until }, c.tech);
    expect(shelve.statusCode, shelve.body).toBe(200);
    await sync([sample(BIT, true)]);
    let t = await tree();
    expect(node(t, bitPoint.id).state).toBe('OK');
    expect(node(t, bitPoint.id).point?.disabledUntil).toBe(until);
    expect(t.summary.disabled).toBe(1);
    t = (await post(`/api/machines/${c.machineId}/alarm-tree/enable`, { nodeIds: [bitPoint.id], enabled: true }, c.tech)).json();
    await sync([sample(BIT, true)]);
    t = await tree();
    expect(node(t, bitPoint.id).state).toBe('MAJOR');
  });

  it('a lost gateway makes points UNDEFINED; they clear when it is back', async () => {
    await c.db.query("UPDATE online_configs SET last_seen = now() - interval '1 hour' WHERE machine_id = $1", [c.machineId]);
    await services().alarmServer.evaluate(c.machineId); // what the 2 s sweep does
    let t = await tree();
    expect(node(t, levelPoint.id).state).toBe('UNDEFINED');
    expect(node(t, levelPoint.id).live?.status).toBe('Disconnected');
    await sync([sample(LEVEL, 10)]);
    t = await tree();
    expect(node(t, levelPoint.id).state).toBe('OK');
  });

  it('imports program alarms into an area and skips duplicates', async () => {
    const r = await post(`/api/machines/${c.machineId}/alarm-tree/import`, {});
    expect(r.statusCode, r.body).toBe(200);
    const first = r.json() as { areaId: string; added: number; skipped: number };
    const again = (await post(`/api/machines/${c.machineId}/alarm-tree/import`, {})).json() as typeof first;
    expect(again.areaId).toBe(first.areaId);
    expect(again.added).toBe(0);
    expect(again.skipped).toBe(first.added + first.skipped);
  });

  it('deleting an area removes its subtree and keeps the log', async () => {
    const del = await c.app.inject({ method: 'DELETE', url: `/api/machines/${c.machineId}/alarm-tree/nodes/${area.id}`, headers: { cookie: c.admin } });
    expect(del.statusCode).toBe(204);
    const t = await tree();
    expect(t.nodes.find((n) => n.id === bitPoint.id)).toBeUndefined();
    const log = await get<AlarmLogEntry[]>(`/api/machines/${c.machineId}/alarm-tree/log`);
    expect(log.some((e) => e.path === 'Conveyor / Conveyor running')).toBe(true);
  });

  // ---------------------------------------------------------------- archiver

  it('adds archived values in bulk (admin) and reports skipped keys', async () => {
    const denied = await post(`/api/machines/${c.machineId}/archive/pvs`, { keys: [LEVEL] }, c.tech);
    expect(denied.statusCode).toBe(403);
    const r = await post(`/api/machines/${c.machineId}/archive/pvs`, { keys: [LEVEL, BIT, 'tag:Nope'], method: 'monitor', deadband: 0.5, rawDays: 30 });
    expect(r.statusCode, r.body).toBe(201);
    const res = r.json() as ArchiveAddResult;
    expect(res.added.map((p) => p.key).sort()).toEqual([BIT, LEVEL].sort());
    expect(res.skipped).toEqual([{ key: 'tag:Nope', reason: 'not-mapped' }]);
    const again = (await post(`/api/machines/${c.machineId}/archive/pvs`, { keys: [LEVEL] })).json() as ArchiveAddResult;
    expect(again.skipped[0]?.reason).toBe('already-archived');
    const instr = await sync();
    expect(instr.nodes.map((n) => n.key)).toContain(LEVEL);
  });

  it('stores changes beyond the deadband and retrieves raw, binned and optimized data', async () => {
    const base = Date.now() - 600_000;
    const vals = [10, 10.2, 11, 11.1, 12, 20];
    await sync(vals.map((v, i) => sample(LEVEL, v, new Date(base + i * 60_000))));
    const from = new Date(base - 60_000).toISOString();
    const to = new Date().toISOString();
    const [raw] = await get<ArchiveSeries[]>(`/api/machines/${c.machineId}/archive/data?keys=${encodeURIComponent(LEVEL)}&from=${from}&to=${to}&process=raw`);
    const inWindow = raw!.points.filter((p) => Date.parse(p.t) >= base);
    // 10.2 and 11.1 are within the 0.5 deadband of the value stored before them
    expect(inWindow.map((p) => p.v)).toEqual([10, 11, 12, 20]);
    const [mean] = await get<ArchiveSeries[]>(`/api/machines/${c.machineId}/archive/data?keys=${encodeURIComponent(LEVEL)}&from=${new Date(base).toISOString()}&to=${to}&process=mean_3600`);
    expect(mean!.points.filter((p) => p.n).length).toBeGreaterThanOrEqual(1);
    const [opt] = await get<ArchiveSeries[]>(`/api/machines/${c.machineId}/archive/data?keys=${encodeURIComponent(LEVEL)}&from=${from}&to=${to}`);
    expect(opt!.process).toBe('optimized_1000');
    const bad = await c.app.inject({ url: `/api/machines/${c.machineId}/archive/data?keys=${encodeURIComponent(LEVEL)}&process=median_5`, headers: { cookie: c.tech } });
    expect(bad.statusCode).toBe(400);
    const csv = await c.app.inject({ url: `/api/machines/${c.machineId}/archive/data.csv?keys=${encodeURIComponent(LEVEL)}&from=${from}&to=${to}`, headers: { cookie: c.tech } });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('time,key,label,value,min,max,count,quality,source');

    const o = await get<ArchiveOverview>(`/api/machines/${c.machineId}/archive/pvs`);
    const lv = o.pvs.find((p) => p.key === LEVEL)!;
    expect(lv.status.state).toBe('archiving');
    expect(lv.status.storedRaw).toBeGreaterThanOrEqual(4);
    expect(o.budget?.archived).toBe(2);
  });

  it('rolls up hourly, fills expired raw ranges from rollups and applies retention', async () => {
    const old = Date.now() - 40 * 86_400_000; // older than rawDays 30
    // the value already has a recent rollup: late samples far older than it must still be rolled up before deletion
    await c.db.query(
      `INSERT INTO archive_rollups (machine_id, key, bucket, n, mn, mx, mean, first, last)
       VALUES ($1,$2,date_trunc('hour', now()) - interval '1 hour',1,1,1,1,'1'::jsonb,'1'::jsonb) ON CONFLICT DO NOTHING`,
      [c.machineId, LEVEL],
    );
    await c.db.query(
      `INSERT INTO archive_samples (machine_id, key, t, value, quality) VALUES ($1,$2,$3,'5'::jsonb,'Good'), ($1,$2,$4,'7'::jsonb,'Good')`,
      [c.machineId, LEVEL, new Date(old).toISOString(), new Date(old + 60_000).toISOString()],
    );
    const m = await services().archiver.maintain();
    expect(m.rolled).toBeGreaterThan(0);
    expect(m.deletedRaw).toBe(2);
    const [s] = await get<ArchiveSeries[]>(
      `/api/machines/${c.machineId}/archive/data?keys=${encodeURIComponent(LEVEL)}&from=${new Date(old - 3600_000).toISOString()}&to=${new Date().toISOString()}&process=raw`,
    );
    const roll = s!.points.find((p) => p.source === 'rollup');
    expect(roll).toMatchObject({ v: 6, min: 5, max: 7, n: 2 });
  });

  it('pauses, resumes and deletes (data kept unless asked)', async () => {
    const o = await get<ArchiveOverview>(`/api/machines/${c.machineId}/archive/pvs`);
    const lv = o.pvs.find((p) => p.key === LEVEL)!;
    const p = await post(`/api/machines/${c.machineId}/archive/pvs/${lv.id}/pause`, {});
    expect(p.json().status.state).toBe('paused');
    const n0 = lv.status.storedRaw;
    await sync([sample(LEVEL, 99)]);
    expect((await get<ArchiveOverview>(`/api/machines/${c.machineId}/archive/pvs`)).pvs.find((x) => x.key === LEVEL)!.status.storedRaw).toBe(n0);
    await post(`/api/machines/${c.machineId}/archive/pvs/${lv.id}/resume`, {});
    const del = await c.app.inject({ method: 'DELETE', url: `/api/machines/${c.machineId}/archive/pvs/${lv.id}?deleteData=1`, headers: { cookie: c.admin } });
    expect(del.statusCode).toBe(204);
    const { rows } = await c.db.query<{ n: string }>('SELECT count(*) AS n FROM archive_samples WHERE machine_id = $1 AND key = $2', [c.machineId, LEVEL]);
    expect(Number(rows[0]!.n)).toBe(0);
  });
});
