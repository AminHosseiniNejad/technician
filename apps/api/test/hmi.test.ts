import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { zipSync } from 'fflate';
import type { HmiDeviceSummary, HmiScreenView, HmiUsage, LiveValue, OnlineConfig } from '@technician/api-contract';
import type { HmiDevice, HmiItem, ProgramModel } from '@technician/program-model';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { startPlcSim, type PlcSim } from '../../plcsim/src/server.js';
import { Gateway } from '../../gateway/src/gateway.js';

const FIXTURES = path.resolve(__dirname, '../../../fixtures');
const DEMO = path.join(FIXTURES, 'tia/conveyor-pump-line');
const HMI_FIXTURE = path.join(DEMO, 'HMI_1');
const PKI = path.join(os.tmpdir(), 'technician-test-pki-hmi');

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

// ---------------------------------------------------------------- synthetic HMI (independent of the parser)

const item = (id: string, kind: HmiItem['kind'], tags: HmiItem['tags'], extra: Partial<HmiItem> = {}): HmiItem => ({
  id,
  kind,
  type: `Hmi.Screen.${kind}`,
  name: id,
  left: 10,
  top: 10,
  width: 100,
  height: 30,
  tags,
  ...extra,
});

const SYNTH: HmiDevice = {
  name: 'HMI_T',
  deviceType: 'TP700 Comfort',
  orderNumber: '6AV2 124-0GC01-0AX0',
  width: 800,
  height: 480,
  startScreen: 'Main',
  connections: [{ name: 'HMI_Connection_1', plcName: 'PLC_1' }],
  tags: [
    { name: 'Motor_Run', connection: 'HMI_Connection_1', plcTag: 'Motor_Run', plcKey: 'tag:Motor_Run', dataType: 'Bool' },
    { name: 'Level', connection: 'HMI_Connection_1', plcTag: 'Level_Raw', plcKey: 'tag:Level_Raw', dataType: 'Int', comment: 'raw level' },
    { name: 'Conv_Running', connection: 'HMI_Connection_1', plcTag: '"Plant_Data".Conveyor.Running', plcKey: 'db:Plant_Data.Conveyor.Running', dataType: 'Bool' },
    { name: 'Ghost', connection: 'HMI_Connection_1', plcTag: 'No_Such_Tag', dataType: 'Bool' },
    { name: 'Internal_Page', dataType: 'Int' },
  ],
  screens: [
    {
      name: 'Template_1',
      folder: '@Templates',
      width: 800,
      height: 480,
      items: [item('Txt_Header', 'text', [], { text: 'Line 1' }), item('Hdr_Run', 'circle', [{ tag: 'Conv_Running', role: 'appearance' }])],
    },
    {
      name: 'Main',
      number: 1,
      width: 800,
      height: 480,
      template: 'Template_1',
      items: [
        item('IO_Level', 'io-field', [{ tag: 'Level', role: 'value' }], { mode: 'output', format: 's999' }),
        item('Btn_Start', 'button', [
          { tag: 'Motor_Run', role: 'event', event: 'Press', action: 'SetBit' },
          { tag: 'Motor_Run', role: 'event', event: 'Release', action: 'ResetBit' },
        ], { text: 'Start' }),
        item('Lamp_Run', 'circle', [{ tag: 'Motor_Run', role: 'appearance' }]),
        item('Ghost_Field', 'io-field', [{ tag: 'Ghost', role: 'value' }, { tag: 'Internal_Page', role: 'visibility' }]),
      ],
    },
    {
      name: 'Pump / Detail',
      folder: 'Pumps',
      width: 800,
      height: 480,
      items: [item('Motor_State', 'symbolic-io', [{ tag: 'Motor_Run', role: 'value' }])],
    },
  ],
};

// ---------------------------------------------------------------- setup

interface Ctx {
  dataDir: string;
  db: Db;
  app: FastifyInstance;
  base: string;
  admin: string;
  tech: string;
  machineId: string;
  versionId: string;
}

async function setup(prefix: string, opts: { synthetic?: boolean; listen?: boolean } = {}): Promise<Ctx> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const config: Config = { ...loadConfig({}), dataDir };
  const db = await openDb({ dataDir, inMemory: true });
  await createUser(db, { username: 'admin', displayName: 'Admin', role: 'admin', password: 'admin-pass-123' });
  await createUser(db, { username: 'tech', displayName: 'Tech One', role: 'technician', password: 'tech-pass-123' });
  const app = await buildApp(config, db, { logger: false });
  let base = '';
  if (opts.listen) {
    await app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  }
  const login = async (username: string, password: string) => {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    expect(r.statusCode, r.body).toBe(200);
    return `tsid=${r.cookies.find((x) => x.name === 'tsid')!.value}`;
  };
  const admin = await login('admin', 'admin-pass-123');
  const tech = await login('tech', 'tech-pass-123');
  const m = await app.inject({ method: 'POST', url: '/api/machines', headers: { cookie: admin }, payload: { name: 'Pump line S7-1500' } });
  const machineId = m.json().id as string;
  const form = multipart([{ name: 'files', filename: 'export.zip', data: zipFolder(DEMO), type: 'application/zip' }]);
  const v = await app.inject({ method: 'POST', url: `/api/machines/${machineId}/versions`, headers: { cookie: admin, ...form.headers }, payload: form.payload });
  expect(v.statusCode, v.body).toBe(201);
  const versionId = v.json().id as string;
  if (opts.synthetic) {
    // Replace whatever the parser produced with the synthetic device (before the version is first read and cached).
    const row = (await db.query<{ model: ProgramModel | string }>('SELECT model FROM program_versions WHERE id = $1', [versionId])).rows[0]!;
    const model = typeof row.model === 'string' ? (JSON.parse(row.model) as ProgramModel) : row.model;
    model.hmi = [SYNTH];
    await db.query('UPDATE program_versions SET model = $1::jsonb WHERE id = $2', [JSON.stringify(model), versionId]);
  }
  return { dataDir, db, app, base, admin, tech, machineId, versionId };
}

async function teardown(c: Ctx | undefined) {
  if (!c) return;
  await c.app.close();
  await c.db.close();
  fs.rmSync(c.dataDir, { recursive: true, force: true });
}

const screenUrl = (vid: string, device: string, screen: string) => `/api/versions/${vid}/hmi/${encodeURIComponent(device)}/screens/${encodeURIComponent(screen)}`;

// ---------------------------------------------------------------- tests

describe('v0.7 HMI API (synthetic device)', () => {
  let c: Ctx;
  const get = async <T>(url: string, cookie = c.tech): Promise<T> => {
    const r = await c.app.inject({ method: 'GET', url, headers: { cookie } });
    expect(r.statusCode, `${url}: ${r.body}`).toBe(200);
    return r.json() as T;
  };

  beforeAll(async () => {
    c = await setup('technician-hmi-', { synthetic: true });
  });
  afterAll(async () => teardown(c));

  it('requires a session on every HMI route', async () => {
    for (const url of [`/api/versions/${c.versionId}/hmi`, screenUrl(c.versionId, 'HMI_T', 'Main'), `/api/versions/${c.versionId}/hmi/usage?key=tag:Motor_Run`]) {
      expect((await c.app.inject({ method: 'GET', url })).statusCode, url).toBe(401);
    }
  });

  it('summarises devices with screen item counts and unresolved PLC tags', async () => {
    const list = await get<HmiDeviceSummary[]>(`/api/versions/${c.versionId}/hmi`);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'HMI_T', deviceType: 'TP700 Comfort', width: 800, height: 480, startScreen: 'Main', tagCount: 5, unresolvedTagCount: 1 });
    expect(list[0]!.screens).toEqual([
      { name: 'Template_1', folder: '@Templates', itemCount: 2 },
      { name: 'Main', number: 1, itemCount: 4 },
      { name: 'Pump / Detail', folder: 'Pumps', itemCount: 1 },
    ]);
    // a technician sees it as well as an admin
    expect(await get<HmiDeviceSummary[]>(`/api/versions/${c.versionId}/hmi`, c.admin)).toEqual(list);
  });

  it('returns a screen with its template, used tags and sorted live keys', async () => {
    const v = await get<HmiScreenView>(screenUrl(c.versionId, 'HMI_T', 'Main'));
    expect(v.device).toEqual({ name: 'HMI_T', deviceType: 'TP700 Comfort', width: 800, height: 480 });
    expect(v.screen.name).toBe('Main');
    expect(v.screen.items.map((i) => i.id)).toEqual(['IO_Level', 'Btn_Start', 'Lamp_Run', 'Ghost_Field']);
    expect(v.template?.name).toBe('Template_1');
    expect(Object.keys(v.tags).sort()).toEqual(['Conv_Running', 'Ghost', 'Internal_Page', 'Level', 'Motor_Run']);
    expect(v.tags.Level).toEqual({ name: 'Level', dataType: 'Int', connection: 'HMI_Connection_1', plcTag: 'Level_Raw', plcKey: 'tag:Level_Raw', comment: 'raw level' });
    expect(v.tags.Ghost!.plcKey).toBeUndefined();
    expect(v.liveKeys).toEqual(['db:Plant_Data.Conveyor.Running', 'tag:Level_Raw', 'tag:Motor_Run']);

    // URL-encoded names; a screen without template
    const p = await get<HmiScreenView>(screenUrl(c.versionId, 'HMI_T', 'Pump / Detail'));
    expect(p.template).toBeUndefined();
    expect(p.liveKeys).toEqual(['tag:Motor_Run']);
    expect(Object.keys(p.tags)).toEqual(['Motor_Run']);
  });

  it('answers 404 for unknown devices, screens and versions', async () => {
    for (const url of [
      screenUrl(c.versionId, 'HMI_X', 'Main'),
      screenUrl(c.versionId, 'HMI_T', 'Nope'),
      screenUrl('00000000-0000-0000-0000-000000000000', 'HMI_T', 'Main'),
      '/api/versions/00000000-0000-0000-0000-000000000000/hmi',
    ]) {
      expect((await c.app.inject({ method: 'GET', url, headers: { cookie: c.tech } })).statusCode, url).toBe(404);
    }
  });

  it('finds every HMI use of a PLC operand (value, appearance and event roles, templates too)', async () => {
    const motor = await get<HmiUsage[]>(`/api/versions/${c.versionId}/hmi/usage?key=${encodeURIComponent('tag:Motor_Run')}`);
    expect(motor).toEqual([
      { device: 'HMI_T', screen: 'Main', itemId: 'Btn_Start', itemName: 'Btn_Start', itemKind: 'button', hmiTag: 'Motor_Run', role: 'event', event: 'Press', action: 'SetBit' },
      { device: 'HMI_T', screen: 'Main', itemId: 'Btn_Start', itemName: 'Btn_Start', itemKind: 'button', hmiTag: 'Motor_Run', role: 'event', event: 'Release', action: 'ResetBit' },
      { device: 'HMI_T', screen: 'Main', itemId: 'Lamp_Run', itemName: 'Lamp_Run', itemKind: 'circle', hmiTag: 'Motor_Run', role: 'appearance' },
      { device: 'HMI_T', screen: 'Pump / Detail', itemId: 'Motor_State', itemName: 'Motor_State', itemKind: 'symbolic-io', hmiTag: 'Motor_Run', role: 'value' },
    ]);
    const level = await get<HmiUsage[]>(`/api/versions/${c.versionId}/hmi/usage?key=tag:Level_Raw`);
    expect(level).toEqual([{ device: 'HMI_T', screen: 'Main', itemId: 'IO_Level', itemName: 'IO_Level', itemKind: 'io-field', hmiTag: 'Level', role: 'value' }]);
    const conv = await get<HmiUsage[]>(`/api/versions/${c.versionId}/hmi/usage?key=db:Plant_Data.Conveyor.Running`);
    expect(conv.map((u) => [u.screen, u.itemId, u.role])).toEqual([['Template_1', 'Hdr_Run', 'appearance']]);
    expect(await get<HmiUsage[]>(`/api/versions/${c.versionId}/hmi/usage?key=tag:Pump_Run`)).toEqual([]);
  });

  it('validates the usage key', async () => {
    for (const q of ['', '?key=', '?key=Motor_Run', `?key=tag:${'x'.repeat(600)}`]) {
      expect((await c.app.inject({ method: 'GET', url: `/api/versions/${c.versionId}/hmi/usage${q}`, headers: { cookie: c.tech } })).statusCode, q).toBe(400);
    }
  });

  it('is read-only: no registered route under /hmi accepts a mutating method', async () => {
    const tree = c.app.printRoutes({ commonPrefix: false });
    const hmiLines = tree.split('\n').filter((l) => l.includes('hmi'));
    expect(hmiLines.length).toBeGreaterThan(0);
    for (const l of hmiLines) {
      const methods = /\(([^)]*)\)/.exec(l)?.[1]?.split(',').map((m) => m.trim()) ?? [];
      expect(methods.length, l).toBeGreaterThan(0);
      for (const m of methods) expect(['GET', 'HEAD'], l).toContain(m);
    }
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      for (const url of [`/api/versions/${c.versionId}/hmi`, screenUrl(c.versionId, 'HMI_T', 'Main'), `/api/versions/${c.versionId}/hmi/usage?key=tag:Motor_Run`]) {
        expect(c.app.hasRoute({ method, url: url.split('?')[0]!.replace(c.versionId, ':vid').replace('HMI_T', ':device').replace('/Main', '/:screen') }), `${method} ${url}`).toBe(false);
        expect((await c.app.inject({ method, url, headers: { cookie: c.admin }, payload: {} })).statusCode, `${method} ${url}`).toBe(404);
      }
    }
  });

  it('never exposes the HMI on public pages', async () => {
    const m = await get<{ publicSlug?: string; public_slug?: string }>(`/api/machines/${c.machineId}`, c.admin);
    const slug = m.publicSlug ?? m.public_slug;
    expect(slug).toBeTruthy();
    const r = await c.app.inject({ method: 'GET', url: `/api/public/m/${slug}` });
    expect(r.body).not.toContain('HMI_T');
    expect(r.body).not.toContain('Btn_Start');
    expect((await c.app.inject({ method: 'GET', url: `/api/public/m/${slug}/hmi` })).statusCode).toBe(404);
  });
});

describe('v0.7 HMI API: a version without HMI', () => {
  let c: Ctx;
  beforeAll(async () => {
    c = await setup('technician-hmi-none-');
    const row = (await c.db.query<{ model: ProgramModel | string }>('SELECT model FROM program_versions WHERE id = $1', [c.versionId])).rows[0]!;
    const model = typeof row.model === 'string' ? (JSON.parse(row.model) as ProgramModel) : row.model;
    delete model.hmi; // a version stored before v0.7
    await c.db.query('UPDATE program_versions SET model = $1::jsonb WHERE id = $2', [JSON.stringify(model), c.versionId]);
  });
  afterAll(async () => teardown(c));

  it('lists no devices, 404s screens and finds no usage', async () => {
    const h = { cookie: c.tech };
    const list = await c.app.inject({ method: 'GET', url: `/api/versions/${c.versionId}/hmi`, headers: h });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual([]);
    expect((await c.app.inject({ method: 'GET', url: screenUrl(c.versionId, 'HMI_1', 'Root screen'), headers: h })).statusCode).toBe(404);
    const u = await c.app.inject({ method: 'GET', url: `/api/versions/${c.versionId}/hmi/usage?key=tag:Motor_Run`, headers: h });
    expect(u.json()).toEqual([]);
  });
});

// ---------------------------------------------------------------- the real fixture (HMI_1, from the parser)

const hasFixture = fs.existsSync(HMI_FIXTURE);

describe.skipIf(!hasFixture)('v0.7 HMI API: fixture conveyor-pump-line/HMI_1', () => {
  let c: Ctx;
  const get = async <T>(url: string): Promise<T> => {
    const r = await c.app.inject({ method: 'GET', url, headers: { cookie: c.tech } });
    expect(r.statusCode, `${url}: ${r.body}`).toBe(200);
    return r.json() as T;
  };
  beforeAll(async () => {
    c = await setup('technician-hmi-fx-');
  });
  afterAll(async () => teardown(c));

  it('parses the uploaded HMI and serves its screens with resolved live keys', async () => {
    const list = await get<HmiDeviceSummary[]>(`/api/versions/${c.versionId}/hmi`);
    const dev = list.find((d) => d.name === 'HMI_1');
    expect(dev, JSON.stringify(list)).toBeTruthy();
    expect(dev!.screens.length).toBeGreaterThan(0);
    expect(dev!.tagCount).toBeGreaterThan(0);
    expect(dev!.unresolvedTagCount).toBeLessThan(dev!.tagCount);
    const allKeys = new Set<string>();
    for (const s of dev!.screens) {
      const v = await get<HmiScreenView>(screenUrl(c.versionId, dev!.name, s.name));
      expect(v.screen.items.length).toBe(s.itemCount);
      expect(v.liveKeys).toEqual([...new Set(v.liveKeys)].sort());
      if (v.screen.template) expect(v.template?.name).toBe(v.screen.template);
      for (const k of v.liveKeys) {
        allKeys.add(k);
        expect(Object.values(v.tags).some((t) => t.plcKey === k)).toBe(true);
      }
    }
    expect(allKeys.size).toBeGreaterThan(0);
    // every resolved key is a PLC operand of the same version and appears in the usage list
    const nodes = new Set((await get<{ name: string }[]>(`/api/versions/${c.versionId}/tags`)).map((t) => `tag:${t.name}`));
    for (const k of allKeys) {
      if (k.startsWith('tag:')) expect(nodes.has(k), k).toBe(true);
      const usage = await get<HmiUsage[]>(`/api/versions/${c.versionId}/hmi/usage?key=${encodeURIComponent(k)}`);
      expect(usage.length, k).toBeGreaterThan(0);
      expect(usage.every((u) => u.device === 'HMI_1')).toBe(true);
    }
  });
});

// ---------------------------------------------------------------- live end to end

describe('v0.7 HMI end to end: screen liveKeys -> plcsim -> gateway -> live stream', () => {
  let c: Ctx | undefined;
  let sim: PlcSim | undefined;
  let gw: Gateway | undefined;

  beforeAll(async () => {
    // With the real fixture the screen comes from the parser; without it, from the synthetic device.
    c = await setup('technician-hmie2e-', { synthetic: !hasFixture, listen: true });
    sim = await startPlcSim({ port: await freePort(), pkiDir: path.join(PKI, 'server'), password: 'pw-test', tickMs: 20 });
  });
  afterAll(async () => {
    await gw?.stop();
    await sim?.stop();
    await teardown(c);
  });

  it('streams Good values for every resolved key of the device screens', async () => {
    const ctx = c!;
    const list = (await ctx.app.inject({ method: 'GET', url: `/api/versions/${ctx.versionId}/hmi`, headers: { cookie: ctx.tech } })).json() as HmiDeviceSummary[];
    const dev = list[0]!;
    // the live keys of every screen (and template) of the device
    const all = new Set<string>();
    for (const sc of dev.screens) {
      const v = (await ctx.app.inject({ method: 'GET', url: screenUrl(ctx.versionId, dev.name, sc.name), headers: { cookie: ctx.tech } })).json() as HmiScreenView;
      for (const k of v.liveKeys) all.add(k);
    }
    const keys = [...all].sort();
    expect(keys.length).toBeGreaterThan(0);

    const put = await ctx.app.inject({
      method: 'PUT',
      url: `/api/machines/${ctx.machineId}/online`,
      headers: { cookie: ctx.admin },
      payload: { enabled: true, endpointUrl: sim!.endpointUrl, username: 'technician-ro', samplingMs: 100 },
    });
    expect(put.statusCode, put.body).toBe(200);
    const cfg = put.json() as OnlineConfig;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'technician-hmigw-'));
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
    const ok = await ctx.app.inject({ method: 'PUT', url: `${onlineUrl}/certificate`, headers: { cookie: ctx.admin }, payload: { thumbprint: cert.thumbprint } });
    expect(ok.statusCode, ok.body).toBe(200);

    const s = await openStream(`${ctx.base}/api/machines/${ctx.machineId}/live?keys=${keys.map(encodeURIComponent).join(',')}`, ctx.tech);
    try {
      expect(s.res.status).toBe(200);
      await waitFor(() => keys.every((k) => s.values().some((v) => v.key === k)), 5000, 'first frame');
      const notMapped = s.values().filter((v) => v.quality === 'Bad_NotMapped').map((v) => v.key);
      expect(notMapped, 'HMI keys the node mapping does not know').toEqual([]);
      const good = (k: string) => s.values().find((v) => v.key === k && v.quality === 'Good');
      await waitFor(() => keys.every((k) => good(k)), 20_000, `Good values for ${keys.join(', ')}`).catch((e: Error) => {
        throw new Error(`${e.message}; missing: ${keys.filter((k) => !good(k)).join(', ')}; last: ${JSON.stringify(s.values().slice(-keys.length))}`);
      });
      const st = (await ctx.app.inject({ method: 'GET', url: onlineUrl, headers: { cookie: ctx.admin } })).json() as OnlineConfig;
      expect(st.status.missingNodes).toEqual([]);
    } finally {
      s.close();
    }
  }, 40_000);
});
