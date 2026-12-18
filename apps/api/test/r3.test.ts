import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { zipSync } from 'fflate';
import type {
  AuditEvent,
  DeviceNode,
  GatewayInstructions,
  GatewayStatus,
  GatewaySync,
  LiveSample,
  LiveValue,
  NodeMapping,
  OnlineConfig,
  PlcEvent,
  SampleSeries,
  TrendDef,
  WatchTable,
} from '@technician/api-contract';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { applyRetention } from '../src/online/service.js';
import { startPlcSim, type PlcSim } from '../../plcsim/src/server.js';
import { Gateway } from '../../gateway/src/gateway.js';

const FIXTURES = path.resolve(__dirname, '../../../fixtures');
const PKI = path.join(os.tmpdir(), 'technician-test-pki-api');
const N = (s: string) => `ns=3;s=${s}`;

function zipFolder(dir: string): Buffer {
  const out: Record<string, Uint8Array> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out[path.relative(dir, full).split(path.sep).join('/')] = new Uint8Array(fs.readFileSync(full));
    }
  };
  walk(dir);
  return Buffer.from(zipSync(out));
}

function multipart(parts: { name: string; filename: string; data: Buffer | string; type?: string }[]) {
  const boundary = '----technician' + Math.random().toString(16).slice(2);
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"; filename="${p.filename}"\r\nContent-Type: ${p.type ?? 'application/octet-stream'}\r\n\r\n`));
    chunks.push(Buffer.isBuffer(p.data) ? p.data : Buffer.from(p.data));
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(fn: () => T | undefined | false | null | Promise<T | undefined | false | null>, timeoutMs = 10_000, label = 'condition'): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await sleep(50);
  }
}

/** Minimal SSE client over fetch. */
async function openStream(url: string, cookie: string) {
  const ac = new AbortController();
  const res = await fetch(url, { headers: { cookie }, signal: ac.signal });
  const events: { event: string; data: unknown }[] = [];
  if (res.ok && res.body) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i);
            buf = buf.slice(i + 2);
            let event = 'message';
            let data = '';
            for (const line of chunk.split('\n')) {
              if (line.startsWith('event: ')) event = line.slice(7);
              else if (line.startsWith('data: ')) data += line.slice(6);
            }
            if (data) events.push({ event, data: JSON.parse(data) });
          }
        }
      } catch {
        /* aborted */
      }
    })();
  }
  const values = () => events.filter((e) => e.event === 'values').flatMap((e) => e.data as LiveValue[]);
  return { res, events, values, close: () => ac.abort() };
}

interface Ctx {
  dataDir: string;
  db: Db;
  app: FastifyInstance;
  base: string;
  admin: string;
  tech: string;
  machineId: string;
}

async function setup(prefix: string): Promise<Ctx> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const config: Config = { ...loadConfig({}), dataDir };
  const db = await openDb({ dataDir, inMemory: true });
  await createUser(db, { username: 'admin', displayName: 'Admin', role: 'admin', password: 'admin-pass-123' });
  await createUser(db, { username: 'tech', displayName: 'Tech One', role: 'technician', password: 'tech-pass-123' });
  const app = await buildApp(config, db, { logger: false });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const login = async (username: string, password: string) => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    expect(r.statusCode, r.body).toBe(200);
    return `tsid=${r.cookies.find((x) => x.name === 'tsid')!.value}`;
  };
  const admin = await login('admin', 'admin-pass-123');
  const tech = await login('tech', 'tech-pass-123');
  const m = await app.inject({ method: 'POST', url: '/api/machines', headers: { cookie: admin }, payload: { name: 'Pump line S7-1500' } });
  const machineId = m.json().id as string;
  const form = multipart([{ name: 'files', filename: 'export.zip', data: zipFolder(path.join(FIXTURES, 'tia/conveyor-pump-line')), type: 'application/zip' }]);
  const v = await app.inject({ method: 'POST', url: `/api/machines/${machineId}/versions`, headers: { cookie: admin, ...form.headers }, payload: form.payload });
  expect(v.statusCode, v.body).toBe(201);
  return { dataDir, db, app, base, admin, tech, machineId };
}

async function teardown(c: Ctx | undefined) {
  if (!c) return;
  await c.app.close();
  await c.db.close();
  fs.rmSync(c.dataDir, { recursive: true, force: true });
}

describe('R3 API: online connection, gateway sync, live values, watch tables, trends', () => {
  let c: Ctx;
  let cfg: OnlineConfig;
  let token = '';
  let seq = 0;
  const status = (s: Partial<GatewayStatus> = {}): GatewayStatus => ({ state: 'connected', missingNodes: [], writableNodes: [], subscribedItems: 0, backlog: 0, ...s });
  const sample = (key: string, value: LiveSample['value'], at = new Date(), quality = 'Good'): LiveSample => ({
    seq: ++seq,
    key,
    value,
    quality,
    sourceTime: at.toISOString(),
    serverTime: at.toISOString(),
  });

  async function sync(body: Partial<GatewaySync> = {}, opts: { token?: string; headers?: Record<string, string> } = {}) {
    const all = [...(body.samples ?? []), ...(body.events ?? [])];
    return fetch(`${c.base}/api/gateway/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.token ?? token}`, ...opts.headers },
      body: JSON.stringify({ gatewayId: cfg.gatewayId, gatewayVersion: 'test', status: status(), fromSeq: all.length ? Math.min(...all.map((r) => r.seq)) : seq + 1, samples: [], events: [], ...body }),
    });
  }
  async function syncOk(body: Partial<GatewaySync> = {}): Promise<GatewayInstructions> {
    const r = await sync(body);
    expect(r.status).toBe(200);
    return (await r.json()) as GatewayInstructions;
  }
  const get = async <T>(url: string, cookie = c.tech): Promise<T> => {
    const r = await c.app.inject({ method: 'GET', url, headers: { cookie } });
    expect(r.statusCode, `${url}: ${r.body}`).toBe(200);
    return r.json() as T;
  };

  beforeAll(async () => {
    c = await setup('technician-r3-');
  });
  afterAll(async () => teardown(c));

  it('creates the connection (admin only) and returns the gateway token once', async () => {
    const url = `/api/machines/${c.machineId}/online`;
    expect((await c.app.inject({ method: 'GET', url, headers: { cookie: c.tech } })).statusCode).toBe(404);
    const body = { enabled: true, endpointUrl: 'opc.tcp://127.0.0.1:4999', username: 'technician-ro', samplingMs: 200 };
    expect((await c.app.inject({ method: 'PUT', url, headers: { cookie: c.tech }, payload: body })).statusCode).toBe(403);
    expect((await c.app.inject({ method: 'PUT', url, headers: { cookie: c.admin }, payload: { ...body, endpointUrl: 'http://x' } })).statusCode).toBe(400);
    expect((await c.app.inject({ method: 'PUT', url, headers: { cookie: c.admin }, payload: { ...body, retentionDays: 3 } })).statusCode).toBe(400);
    const r = await c.app.inject({ method: 'PUT', url, headers: { cookie: c.admin }, payload: body });
    expect(r.statusCode, r.body).toBe(200);
    cfg = r.json();
    token = cfg.gatewayToken!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cfg).toMatchObject({ enabled: true, securityMode: 'SignAndEncrypt', samplingMs: 200, maxItems: 200, retentionDays: 7 });
    expect(cfg.gatewayId).toMatch(/^gw-/);
    expect(cfg.versionId).toBeTruthy();
    expect(cfg.status.state).toBe('waiting-for-gateway');

    const later = await get<OnlineConfig>(url);
    expect(later.gatewayToken).toBeUndefined();
    const again = await c.app.inject({ method: 'PUT', url, headers: { cookie: c.admin }, payload: { ...body, maxItems: 50 } });
    expect(again.json().gatewayToken).toBeUndefined();
    expect(again.json().maxItems).toBe(50);
    await c.app.inject({ method: 'PUT', url, headers: { cookie: c.admin }, payload: { ...body, maxItems: 200 } });

    // only a SHA-256 of the token is stored
    const { rows } = await c.db.query<{ token_hash: string }>('SELECT token_hash FROM online_configs');
    expect(rows[0]!.token_hash).toBe(createHash('sha256').update(token).digest('hex'));
    const dump = JSON.stringify((await c.db.query('SELECT * FROM online_configs')).rows);
    expect(dump).not.toContain(token);
  });

  it('accepts only the gateway token on the sync route', async () => {
    expect((await sync({}, { token: 'wrong-token' })).status).toBe(401);
    expect((await sync({}, { headers: { authorization: '' } })).status).toBe(401);
    // a valid admin session is not enough, and a session cookie next to the token is refused
    expect((await fetch(`${c.base}/api/gateway/sync`, { method: 'POST', headers: { cookie: c.admin, 'content-type': 'application/json' }, body: JSON.stringify({ gatewayId: cfg.gatewayId }) })).status).toBe(401);
    expect((await sync({}, { headers: { cookie: c.admin } })).status).toBe(401);
    const unknown = await fetch(`${c.base}/api/gateway/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ gatewayId: 'gw-other', status: status(), samples: [], events: [] }),
    });
    expect(unknown.status).toBe(401);
    const instr = await syncOk();
    // v0.6: the fixture contains "Technician_Checksum", whose two checksum nodes are always monitored (no other interest yet).
    expect(instr).toMatchObject({ ackSeq: 0, endpointUrl: 'opc.tcp://127.0.0.1:4999', username: 'technician-ro', samplingMs: 200, enabled: true });
    expect(instr.nodes.map((n) => n.key)).toEqual(['db:Technician_Checksum.Standard', 'db:Technician_Checksum.Safety']);
    expect(instr.approvedThumbprint).toBeUndefined();
  });

  it('stores samples idempotently and acknowledges by sequence number', async () => {
    const t0 = new Date(Date.now() - 60_000);
    const batch = [sample('tag:Level_Raw', 100, t0), sample('tag:Level_Raw', 110, new Date(t0.getTime() + 1000)), sample('tag:Level_Raw', 120, new Date(t0.getTime() + 2000))];
    expect((await syncOk({ samples: batch })).ackSeq).toBe(seq);
    // the ack got lost: the gateway sends the same rows again plus a new one
    const more = sample('tag:Level_Raw', 130, new Date(t0.getTime() + 3000));
    expect((await syncOk({ samples: [...batch, more] })).ackSeq).toBe(more.seq);
    expect((await syncOk()).ackSeq).toBe(more.seq);
    const { rows } = await c.db.query<{ n: string }>("SELECT count(*) AS n FROM samples WHERE key = 'tag:Level_Raw'");
    expect(Number(rows[0]!.n)).toBe(4);
    const cfgNow = await get<OnlineConfig>(`/api/machines/${c.machineId}/online`);
    expect(cfgNow.status.state).toBe('connected');
    expect(cfgNow.status.lastSeenAt).toBeTruthy();
  });

  it('subscribes the keys of an open live view, streams values and drops the keys after close', async () => {
    const s = await openStream(`${c.base}/api/machines/${c.machineId}/live?keys=tag:Motor_Run,tag:Level_Raw,tag:No_Such_Tag`, c.tech);
    expect(s.res.status).toBe(200);
    expect(s.res.headers.get('content-type')).toContain('text/event-stream');
    await waitFor(() => s.values().length >= 3 && s.events.some((e) => e.event === 'status'), 5000, 'first frame');
    const first = s.values();
    expect(first.find((v) => v.key === 'tag:No_Such_Tag')!.quality).toBe('Bad_NotMapped');
    expect(first.find((v) => v.key === 'tag:Level_Raw')).toMatchObject({ value: 130, quality: 'Good' });
    expect(first.find((v) => v.key === 'tag:Motor_Run')!.quality).toBe('Bad_WaitingForInitialData');

    const instr = await syncOk();
    expect(instr.nodes).toEqual(expect.arrayContaining([
      { nodeId: N('"Motor_Run"'), key: 'tag:Motor_Run' },
      { nodeId: N('"Level_Raw"'), key: 'tag:Level_Raw' },
    ]));
    expect(instr.nodes.some((n) => n.key === 'tag:No_Such_Tag')).toBe(false);

    await syncOk({ samples: [sample('tag:Motor_Run', true)] });
    const v = await waitFor(() => s.values().find((x) => x.key === 'tag:Motor_Run' && x.value === true), 3000, 'pushed value');
    expect(v.quality).toBe('Good');
    expect(v.ageMs).toBeGreaterThanOrEqual(0);
    expect(v.ageMs).toBeLessThan(5000);
    // unchanged value: not sent again
    const n = s.values().length;
    await syncOk({ samples: [sample('tag:Level_Raw', 130)] });
    await sleep(400);
    expect(s.values().length).toBe(n);

    s.close();
    await waitFor(async () => !(await syncOk()).nodes.some((x) => x.key === 'tag:Motor_Run'), 5000, 'interest released');
  });

  it('answers a snapshot with last known values', async () => {
    const snap = await get<LiveValue[]>(`/api/machines/${c.machineId}/live/snapshot?keys=tag:Motor_Run,tag:No_Such_Tag`);
    expect(snap[0]).toMatchObject({ key: 'tag:Motor_Run', value: true, quality: 'Good' });
    expect(snap[1]).toMatchObject({ key: 'tag:No_Such_Tag', value: null, quality: 'Bad_NotMapped' });
  });

  it('flows the certificate approval into the instructions', async () => {
    const tp = 'ab'.repeat(20);
    const cert = { thumbprint: tp, subject: 'CN=PLC_1', notAfter: '2030-01-01T00:00:00.000Z', approved: false };
    await syncOk({ status: status({ state: 'connecting', serverCertificate: cert, error: 'Server certificate awaiting approval by an admin' }) });
    let st = (await get<OnlineConfig>(`/api/machines/${c.machineId}/online`)).status;
    expect(st.serverCertificate).toMatchObject({ thumbprint: tp, approved: false });
    const url = `/api/machines/${c.machineId}/online/certificate`;
    expect((await c.app.inject({ method: 'PUT', url, headers: { cookie: c.tech }, payload: { thumbprint: tp } })).statusCode).toBe(403);
    expect((await c.app.inject({ method: 'PUT', url, headers: { cookie: c.admin }, payload: { thumbprint: 'xyz' } })).statusCode).toBe(400);
    const r = await c.app.inject({ method: 'PUT', url, headers: { cookie: c.admin }, payload: { thumbprint: tp.toUpperCase().match(/../g)!.join(':') } });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().status.serverCertificate.approved).toBe(true);
    const instr = await syncOk({ status: status({ serverCertificate: { ...cert, approved: true } }) });
    expect(instr.approvedThumbprint).toBe(tp);
    st = (await get<OnlineConfig>(`/api/machines/${c.machineId}/online`)).status;
    expect(st.serverCertificate!.approved).toBe(true);
  });

  it('lists the node mapping with the online check', async () => {
    await syncOk({ status: status({ missingNodes: [N('"Pump_Run"')] }) });
    const nodes = await get<NodeMapping[]>(`/api/machines/${c.machineId}/online/nodes`);
    expect(nodes.find((n) => n.key === 'tag:Motor_Run')).toMatchObject({ nodeId: N('"Motor_Run"'), datatype: 'Bool' });
    expect(nodes.find((n) => n.key === 'db:Plant_Data.Conveyor.Running')!.nodeId).toBe(N('"Plant_Data"."Conveyor"."Running"'));
    expect(nodes.find((n) => n.key === 'tag:Pump_Run')!.online).toBe(false);
  });

  it('defines trends (mapped and online keys only) and downsamples with min/max', async () => {
    const url = `/api/machines/${c.machineId}/trends`;
    expect((await c.app.inject({ method: 'POST', url, headers: { cookie: c.tech }, payload: { key: 'tag:No_Such_Tag' } })).statusCode).toBe(400);
    expect((await c.app.inject({ method: 'POST', url, headers: { cookie: c.tech }, payload: { key: 'tag:Pump_Run' } })).statusCode).toBe(409);
    const r = await c.app.inject({ method: 'POST', url, headers: { cookie: c.tech }, payload: { key: 'tag:Start_PB' } });
    expect(r.statusCode, r.body).toBe(201);
    const trend = r.json() as TrendDef;
    expect(trend).toMatchObject({ key: 'tag:Start_PB', samplingMs: 200, createdByName: 'Tech One' });
    expect(await get<TrendDef[]>(url)).toHaveLength(1);
    const instr = await syncOk();
    expect(instr.nodes).toContainEqual({ nodeId: N('"Start_PB"'), key: 'tag:Start_PB' });

    // 3000 samples 10 ms apart with a single-sample pulse in the middle
    const t0 = Date.now() - 120_000;
    const rows = Array.from({ length: 3000 }, (_, i) => sample('tag:Start_PB', i === 1500, new Date(t0 + i * 10)));
    await syncOk({ samples: rows });
    const from = new Date(t0 - 1).toISOString();
    const to = new Date(t0 + 30_000).toISOString();
    const [series] = await get<SampleSeries[]>(`/api/machines/${c.machineId}/samples?keys=tag:Start_PB&from=${from}&to=${to}&maxPoints=100`);
    expect(series!.label).toContain('Start_PB');
    expect(series!.points.length).toBeLessThanOrEqual(100);
    expect(series!.points.length).toBeGreaterThan(10);
    expect(series!.points.filter((p) => p.max === 1)).toHaveLength(1);
    expect(series!.points.every((p) => typeof p.v === 'boolean')).toBe(true);
    const [raw] = await get<SampleSeries[]>(`/api/machines/${c.machineId}/samples?keys=tag:Start_PB&from=${from}&to=${to}&maxPoints=5000`);
    expect(raw!.points).toHaveLength(3000);
    expect(raw!.points.filter((p) => p.v === true)).toHaveLength(1);

    const csv = await c.app.inject({ method: 'GET', url: `/api/machines/${c.machineId}/samples.csv?keys=tag:Start_PB&from=${from}&to=${to}`, headers: { cookie: c.tech } });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    const lines = csv.body.trim().split('\r\n');
    expect(lines[0]).toBe('time,key,label,value,quality,gateway_time');
    expect(lines).toHaveLength(3001);

    const del = await c.app.inject({ method: 'DELETE', url: `/api/trends/${trend.id}`, headers: { cookie: c.tech } });
    expect(del.statusCode).toBe(204);
  });

  it('builds watch tables by hand, from the cross-reference and from a TIA export', async () => {
    const url = `/api/machines/${c.machineId}/watch-tables`;
    const r = await c.app.inject({ method: 'POST', url: `${url}/from-xref`, headers: { cookie: c.tech }, payload: { name: 'Why no motor', key: 'tag:Motor_Run' } });
    expect(r.statusCode, r.body).toBe(201);
    const t = r.json() as WatchTable;
    expect(t.keys[0]!.key).toBe('tag:Motor_Run');
    expect(t.keys.map((k) => k.key)).toContain('tag:Start_PB');
    expect(t.keys.length).toBeLessThanOrEqual(30);
    expect(t.createdByName).toBe('Tech One');

    const own = await c.app.inject({ method: 'POST', url, headers: { cookie: c.tech }, payload: { name: 'Tank', keys: ['tag:Level_Raw', { key: 'db:Plant_Data.Level', format: 'dec' }] } });
    expect(own.statusCode, own.body).toBe(201);
    const tank = own.json() as WatchTable;
    expect(tank.keys[1]).toMatchObject({ key: 'db:Plant_Data.Level', label: '"Plant_Data".Level', format: 'dec' });
    const put = await c.app.inject({ method: 'PUT', url: `/api/watch-tables/${tank.id}`, headers: { cookie: c.tech }, payload: { name: 'Tank level', keys: ['tag:Level_Raw'] } });
    expect(put.json()).toMatchObject({ name: 'Tank level', keys: [{ key: 'tag:Level_Raw' }] });
    expect((await c.app.inject({ method: 'PUT', url: `/api/watch-tables/${tank.id}`, headers: { cookie: c.tech }, payload: { keys: [{ key: 'x', format: 'oct' }] } })).statusCode).toBe(400);

    const xml = `<?xml version="1.0" encoding="utf-8"?>
<Document>
  <SW.WatchAndForceTables.PlcWatchTable ID="0">
    <AttributeList><Name>Conveyor check</Name></AttributeList>
    <ObjectList>
      <SW.WatchAndForceTables.PlcWatchTableEntry ID="1" CompositionName="Entries">
        <AttributeList><DisplayFormat>Bool</DisplayFormat><Name>"Motor_Run"</Name></AttributeList>
      </SW.WatchAndForceTables.PlcWatchTableEntry>
      <SW.WatchAndForceTables.PlcWatchTableEntry ID="2" CompositionName="Entries">
        <AttributeList><DisplayFormat>DEC+/-</DisplayFormat><Name>"Plant_Data".Conveyor.Speed</Name></AttributeList>
      </SW.WatchAndForceTables.PlcWatchTableEntry>
      <SW.WatchAndForceTables.PlcWatchTableEntry ID="3" CompositionName="Entries">
        <AttributeList><Address>%I0.0</Address><DisplayFormat>Bool</DisplayFormat><Name></Name></AttributeList>
      </SW.WatchAndForceTables.PlcWatchTableEntry>
    </ObjectList>
  </SW.WatchAndForceTables.PlcWatchTable>
</Document>`;
    const form = multipart([{ name: 'file', filename: 'Conveyor check.xml', data: xml, type: 'text/xml' }]);
    const imp = await c.app.inject({ method: 'POST', url, headers: { cookie: c.tech, ...form.headers }, payload: form.payload });
    expect(imp.statusCode, imp.body).toBe(201);
    const imported = imp.json() as WatchTable;
    expect(imported.name).toBe('Conveyor check');
    expect(imported.keys.map((k) => k.key).slice(0, 2)).toEqual(['tag:Motor_Run', 'db:Plant_Data.Conveyor.Speed']);
    expect(imported.keys[0]!.format).toBe('bool');
    expect(imported.keys[1]!.format).toBe('dec');
    expect(imported.keys).toHaveLength(3);
    expect(imported.keys[2]!.key).toMatch(/^(tag:|addr:)/);

    expect(await get<WatchTable[]>(url)).toHaveLength(3);
    expect((await c.app.inject({ method: 'DELETE', url: `/api/watch-tables/${tank.id}`, headers: { cookie: c.tech } })).statusCode).toBe(204);
    expect(await get<WatchTable[]>(url)).toHaveLength(2);
  });

  it('stores PLC events and shows active diagnostics in the device tree', async () => {
    const now = Date.now();
    const ev = (e: Omit<PlcEvent, 'seq' | 'serverTime'>): PlcEvent => ({ ...e, seq: ++seq, serverTime: e.sourceTime });
    await syncOk({
      events: [
        ev({ kind: 'alarm', id: 'ALM-1001', text: 'Conveyor motor fault', severity: 800, state: 'raised', sourceTime: new Date(now - 5000).toISOString() }),
        ev({ kind: 'diagnostic', id: 'DIAG-DI8-WB', text: 'DI 8x24VDC ST_1: wire break channel 3', severity: 600, sourceTime: new Date(now - 4000).toISOString() }),
      ],
    });
    const events = await get<PlcEvent[]>(`/api/machines/${c.machineId}/online/events`);
    expect(events.map((e) => e.id)).toEqual(['DIAG-DI8-WB', 'ALM-1001']);
    expect(await get<PlcEvent[]>(`/api/machines/${c.machineId}/online/events?kind=alarm`)).toHaveLength(1);
    let tree = await get<DeviceNode[]>(`/api/machines/${c.machineId}/online/device-tree`);
    const di = tree.find((n) => n.name === 'DI 8x24VDC ST_1')!;
    expect(di.state).toBe('fault');
    expect(di.faults[0]!.id).toBe('DIAG-DI8-WB');
    expect(tree.find((n) => n.name === 'DQ 32x24VDC/0.5A ST_1')?.state).toBe('ok');

    await syncOk({ events: [ev({ kind: 'diagnostic', id: 'DIAG-DI8-WB', text: 'DI 8x24VDC ST_1: wire break channel 3 (cleared)', sourceTime: new Date(now - 1000).toISOString() })] });
    tree = await get<DeviceNode[]>(`/api/machines/${c.machineId}/online/device-tree`);
    expect(tree.find((n) => n.name === 'DI 8x24VDC ST_1')!.state).toBe('ok');
  });

  it('deletes samples older than the retention', async () => {
    const old = sample('tag:Level_Raw', 1, new Date(Date.now() - 8 * 24 * 3600_000));
    await syncOk({ samples: [old] });
    const count = async () => Number((await c.db.query<{ n: string }>("SELECT count(*) AS n FROM samples WHERE key = 'tag:Level_Raw'")).rows[0]!.n);
    const before = await count();
    expect(await applyRetention(c.db)).toBe(1);
    expect(await count()).toBe(before - 1);
  });

  it('audit-logs every change', async () => {
    const r = await c.app.inject({ method: 'POST', url: `/api/machines/${c.machineId}/online/rotate-token`, headers: { cookie: c.admin } });
    const fresh = r.json().gatewayToken as string;
    expect(fresh).not.toBe(token);
    expect((await sync()).status).toBe(401);
    token = fresh;
    expect((await sync()).status).toBe(200);

    const events = await get<AuditEvent[]>('/api/audit?limit=200', c.admin);
    const actions = new Set(events.map((e) => e.action));
    for (const a of ['online.create', 'online.update', 'online.certificate-approve', 'online.rotate-token', 'trend.create', 'trend.delete', 'watch-table.create', 'watch-table.update', 'watch-table.delete', 'watch-table.import']) {
      expect(actions, a).toContain(a);
    }
    expect(JSON.stringify(events)).not.toContain(token);

    const del = await c.app.inject({ method: 'DELETE', url: `/api/machines/${c.machineId}/online`, headers: { cookie: c.admin } });
    expect(del.statusCode).toBe(204);
    expect((await sync()).status).toBe(401);
    const kept = await c.db.query<{ n: string }>('SELECT count(*) AS n FROM samples');
    expect(Number(kept.rows[0]!.n)).toBeGreaterThan(0);
    expect((await get<AuditEvent[]>('/api/audit?limit=5', c.admin)).some((e) => e.action === 'online.delete')).toBe(true);
  });
});

describe('R3: the API never talks OPC UA', () => {
  it('has no node-opcua import anywhere in apps/api/src', () => {
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full);
        else if (fs.readFileSync(full, 'utf8').includes('node-opcua')) hits.push(full);
      }
    };
    walk(path.resolve(__dirname, '../src'));
    expect(hits).toEqual([]);
  });
});

describe('R3 end to end: plcsim -> gateway -> API -> live stream', () => {
  let c: Ctx | undefined;
  let sim: PlcSim | undefined;
  let gw: Gateway | undefined;

  beforeAll(async () => {
    c = await setup('technician-r3e2e-');
    sim = await startPlcSim({ port: await freePort(), pkiDir: path.join(PKI, 'server'), password: 'pw-test', tickMs: 20 });
  });
  afterAll(async () => {
    await gw?.stop();
    await sim?.stop();
    await teardown(c);
  });

  it('streams Good values from the simulator after the certificate is approved', async () => {
    const ctx = c!;
    const put = await ctx.app.inject({
      method: 'PUT',
      url: `/api/machines/${ctx.machineId}/online`,
      headers: { cookie: ctx.admin },
      payload: { enabled: true, endpointUrl: sim!.endpointUrl, username: 'technician-ro', samplingMs: 100 },
    });
    expect(put.statusCode, put.body).toBe(200);
    const cfg = put.json() as OnlineConfig;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'technician-r3gw-'));
    gw = new Gateway(
      {
        apiUrl: ctx.base,
        gatewayId: cfg.gatewayId,
        gatewayToken: cfg.gatewayToken!,
        opcuaPassword: 'pw-test',
        dataDir,
        port: 0,
        localStopFile: path.join(dataDir, 'STOP'),
        pkiDir: path.join(PKI, 'gateway'),
        syncIntervalMs: 200,
        maxBackoffMs: 400,
      },
      () => undefined,
    );
    gw.start();
    const onlineUrl = `/api/machines/${ctx.machineId}/online`;
    const cert = await waitFor(async () => {
      const r = await ctx.app.inject({ method: 'GET', url: onlineUrl, headers: { cookie: ctx.admin } });
      return (r.json() as OnlineConfig).status.serverCertificate;
    }, 20_000, 'certificate reported by the gateway');
    expect(cert.thumbprint).toBe(sim!.thumbprint);
    expect(cert.approved).toBe(false);
    const ok = await ctx.app.inject({ method: 'PUT', url: `${onlineUrl}/certificate`, headers: { cookie: ctx.admin }, payload: { thumbprint: cert.thumbprint } });
    expect(ok.statusCode, ok.body).toBe(200);

    const s = await openStream(`${ctx.base}/api/machines/${ctx.machineId}/live?keys=tag:Motor_Run,tag:Level_Raw`, ctx.tech);
    try {
      const good = (key: string) => s.values().find((v) => v.key === key && v.quality === 'Good');
      await waitFor(() => good('tag:Motor_Run') && good('tag:Level_Raw'), 20_000, 'Good values from the simulator');
      expect(typeof good('tag:Motor_Run')!.value).toBe('boolean');
      expect(typeof good('tag:Level_Raw')!.value).toBe('number');
      const st = (await ctx.app.inject({ method: 'GET', url: onlineUrl, headers: { cookie: ctx.admin } })).json() as OnlineConfig;
      expect(st.status.state).toBe('connected');
      expect(st.status.serverCertificate!.approved).toBe(true);
    } finally {
      s.close();
    }
  }, 30_000);
});
