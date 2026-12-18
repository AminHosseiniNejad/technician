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
  ExportManifest,
  GatewayInstructions,
  GatewayStatus,
  GatewaySync,
  LiveSample,
  LogbookEntry,
  Machine,
  OnlineConfig,
  ProgramStatus,
  UploadToken,
  UploadTokenCreated,
} from '@technician/api-contract';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { checksumHex, DRIFT_ACTOR, DRIFT_TITLE } from '../src/programSync.js';
import { CHANGED_STANDARD_CHECKSUM, DEFAULT_CHECKSUM, startPlcSim, type PlcSim } from '../../plcsim/src/server.js';
import { Gateway } from '../../gateway/src/gateway.js';

/**
 * v0.6 program sync: upload tokens, programChanged, program status and the checksum drift check
 * (simulated gateway via /api/gateway/sync, and plcsim + the real gateway end to end).
 */
const FIXTURES = path.resolve(__dirname, '../../../fixtures');
const TIA = path.join(FIXTURES, 'tia/conveyor-pump-line');
const PKI = path.join(os.tmpdir(), 'technician-test-pki-sync');
const STD = 'db:Technician_Checksum.Standard';
const SAF = 'db:Technician_Checksum.Safety';
const BASE_STD = '3fa1c27e9b4d0856';
const BASE_SAF = '7c0e5a19d2b4f863';

type EntryV6 = LogbookEntry & { programChanged: boolean };
type MachineV6 = Machine & { programStatus?: ProgramStatus['state'] };

function zipFolder(dir: string, skip: (rel: string) => boolean = () => false): Buffer {
  const out: Record<string, Uint8Array> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      const rel = path.relative(dir, full).split(path.sep).join('/');
      if (e.isDirectory()) walk(full);
      else if (!skip(rel)) out[rel] = new Uint8Array(fs.readFileSync(full));
    }
  };
  walk(dir);
  return Buffer.from(zipSync(out));
}

/** Exports: the full fixture (with "Technician_Checksum"), without it, without the hardware file, classic. */
const ZIP_FULL = () => zipFolder(TIA);
const ZIP_NO_CHECKSUM = () => zipFolder(TIA, (r) => r.endsWith('Technician_Checksum.xml'));
const ZIP_NO_HW = () => zipFolder(TIA, (r) => r.startsWith('Hardware/'));
const ZIP_CLASSIC = () => zipFolder(path.join(FIXTURES, 'classic/conveyor-demo'));

function multipart(files: { name: string; filename: string; data: Buffer }[], fields: Record<string, string> = {}) {
  const boundary = '----technician' + Math.random().toString(16).slice(2);
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  for (const p of files) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"; filename="${p.filename}"\r\nContent-Type: application/zip\r\n\r\n`));
    chunks.push(p.data, Buffer.from('\r\n'));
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

interface Ctx {
  dataDir: string;
  db: Db;
  app: FastifyInstance;
  base: string;
  admin: string;
  tech: string;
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
  return { dataDir, db, app, base, admin: await login('admin', 'admin-pass-123'), tech: await login('tech', 'tech-pass-123') };
}

async function teardown(c: Ctx | undefined) {
  if (!c) return;
  await c.app.close();
  await c.db.close();
  fs.rmSync(c.dataDir, { recursive: true, force: true });
}

function helpers(c: () => Ctx) {
  const createMachine = async (name: string) => {
    const r = await c().app.inject({ method: 'POST', url: '/api/machines', headers: { cookie: c().admin }, payload: { name } });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as string;
  };
  const uploadSession = async (machineId: string, zip: Buffer, fields: Record<string, string> = {}) => {
    const f = multipart([{ name: 'files', filename: 'export.zip', data: zip }], fields);
    return c().app.inject({ method: 'POST', url: `/api/machines/${machineId}/versions`, headers: { cookie: c().admin, ...f.headers }, payload: f.payload });
  };
  const uploadToken = async (machineId: string, token: string, zip: Buffer, fields: Record<string, string> = {}) => {
    const f = multipart([{ name: 'files', filename: 'export.zip', data: zip }], fields);
    return c().app.inject({ method: 'POST', url: `/api/machines/${machineId}/versions`, headers: { authorization: `Bearer ${token}`, ...f.headers }, payload: f.payload });
  };
  const get = async <T>(url: string, cookie = c().tech): Promise<T> => {
    const r = await c().app.inject({ method: 'GET', url, headers: { cookie } });
    expect(r.statusCode, `${url}: ${r.body}`).toBe(200);
    return r.json() as T;
  };
  const status = (machineId: string) => get<ProgramStatus>(`/api/machines/${machineId}/program-status`);
  const confirm = (machineId: string, versionId: string, cookie = c().admin) =>
    c().app.inject({ method: 'POST', url: `/api/machines/${machineId}/program-status/confirm`, headers: { cookie }, payload: { versionId } });
  const saveEntry = async (machineId: string, body: Record<string, unknown>) => {
    const id = crypto.randomUUID();
    const r = await c().app.inject({ method: 'PUT', url: `/api/logbook/entries/${id}`, headers: { cookie: c().tech }, payload: { machineId, ...body } });
    expect(r.statusCode, r.body).toBe(201);
    return r.json() as EntryV6;
  };
  return { createMachine, uploadSession, uploadToken, get, status, confirm, saveEntry };
}

const MANIFEST: ExportManifest = {
  tool: 'technician-tia-export',
  toolVersion: '0.6.0',
  tiaVersion: 'V20',
  project: 'Conveyor_Pump_Line',
  exportedAt: '2026-12-09T10:00:00Z',
  exportedBy: 'eng01',
  plcs: [{ name: 'PLC_1', blocks: 9, types: 1, tagTables: 1 }],
  hardware: true,
  skipped: [{ plc: 'PLC_1', name: 'Vendor_FB', reason: 'know-how protected' }],
};

describe('v0.6 program sync API', () => {
  let c: Ctx;
  const h = helpers(() => c);
  let machineA = '';
  let machineB = '';
  let token: UploadTokenCreated;
  let v1 = '';
  let v2 = '';

  beforeAll(async () => {
    c = await setup('technician-sync-');
    machineA = await h.createMachine('Pump line S7-1500');
    machineB = await h.createMachine('Packer');
    const r = await h.uploadSession(machineA, ZIP_NO_CHECKSUM());
    expect(r.statusCode, r.body).toBe(201);
    v1 = r.json().id;
  });
  afterAll(async () => teardown(c));

  // ---------------------------------------------------------------- upload tokens

  it('creates upload tokens (admin only), shows the token once and stores only its SHA-256', async () => {
    const url = `/api/machines/${machineA}/upload-tokens`;
    expect((await c.app.inject({ method: 'POST', url, headers: { cookie: c.tech }, payload: { name: 'x' } })).statusCode).toBe(403);
    expect((await c.app.inject({ method: 'GET', url, headers: { cookie: c.tech } })).statusCode).toBe(403);
    expect((await c.app.inject({ method: 'POST', url, headers: { cookie: c.admin }, payload: { name: ' ' } })).statusCode).toBe(400);
    const r = await c.app.inject({ method: 'POST', url, headers: { cookie: c.admin }, payload: { name: 'Engineering PC line 1' } });
    expect(r.statusCode, r.body).toBe(201);
    token = r.json();
    expect(token).toMatchObject({ machineId: machineA, name: 'Engineering PC line 1', createdByName: 'Admin' });
    expect(token.token).toMatch(/^tup_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/);
    const list = await h.get<(UploadToken & { token?: string })[]>(url, c.admin);
    expect(list).toHaveLength(1);
    expect(list[0]!.token).toBeUndefined();
    expect(list[0]!.lastUsedAt).toBeUndefined();
    const { rows } = await c.db.query<{ token_hash: string }>('SELECT token_hash FROM upload_tokens');
    expect(rows[0]!.token_hash).toBe(createHash('sha256').update(token.token).digest('hex'));
    expect(JSON.stringify((await c.db.query('SELECT * FROM upload_tokens')).rows)).not.toContain(token.token);
  });

  it('uploads with the token on its own machine, stores the manifest and names the token as uploader', async () => {
    const r = await h.uploadToken(machineA, token.token, ZIP_FULL(), { label: 'From TIA', source: 'tia-export-helper', manifest: JSON.stringify(MANIFEST) });
    expect(r.statusCode, r.body).toBe(201);
    v2 = r.json().id;
    expect(r.json()).toMatchObject({ seq: 2, label: 'From TIA', createdBy: 'Engineering PC line 1' });
    expect(r.json().confirmedOnline).toBeUndefined();
    const detail = await h.get<{ manifest?: ExportManifest; source?: string; createdBy: string }>(`/api/versions/${v2}`);
    expect(detail.manifest).toEqual(MANIFEST);
    expect(detail.source).toBe('tia-export-helper');
    expect((await h.get<{ manifest?: unknown }>(`/api/versions/${v1}`)).manifest).toBeUndefined();
    // the version list carries the same fields per row (the Versioner tab reads them there)
    const rows = await h.get<{ id: string; source?: string; uploadTokenName?: string; manifest?: ExportManifest }[]>(`/api/machines/${machineA}/versions`);
    expect(rows.find((v) => v.id === v2)).toMatchObject({ source: 'tia-export-helper', uploadTokenName: 'Engineering PC line 1', manifest: MANIFEST });
    expect(rows.find((v) => v.id === v1)).not.toHaveProperty('uploadTokenName');
    const list = await h.get<UploadToken[]>(`/api/machines/${machineA}/upload-tokens`, c.admin);
    expect(list[0]!.lastUsedAt).toBeTruthy();
    const events = await h.get<AuditEvent[]>('/api/audit?limit=50', c.admin);
    const up = events.find((e) => e.action === 'version.upload' && e.objectId === v2)!;
    expect(up.userName).toBe('Engineering PC line 1');
    expect(events.some((e) => e.action === 'upload-token.create')).toBe(true);
  });

  it('answers 409 with the existing version id for a duplicate, 400 for a bad manifest', async () => {
    const dup = await h.uploadToken(machineA, token.token, ZIP_FULL());
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ error: 'conflict', versionId: v2 });
    expect((await h.uploadToken(machineA, token.token, ZIP_NO_HW(), { manifest: '{not json' })).statusCode).toBe(400);
    expect((await h.uploadToken(machineA, token.token, ZIP_NO_HW(), { manifest: '[1]' })).statusCode).toBe(400);
  });

  it('refuses the token on another machine and on every other route', async () => {
    const auth = { authorization: `Bearer ${token.token}` };
    expect((await h.uploadToken(machineB, token.token, ZIP_CLASSIC())).statusCode).toBe(403);
    expect((await h.uploadToken(machineA, token.token.slice(0, -1) + (token.token.endsWith('A') ? 'B' : 'A'), ZIP_CLASSIC())).statusCode).toBe(401);
    expect((await h.uploadToken(machineA, 'not-a-token', ZIP_CLASSIC())).statusCode).toBe(401);
    for (const [method, url] of [
      ['GET', `/api/machines/${machineA}/versions`],
      ['GET', `/api/machines/${machineA}`],
      ['GET', `/api/machines`],
      ['GET', `/api/versions/${v2}`],
      ['GET', `/api/machines/${machineA}/upload-tokens`],
      ['POST', `/api/machines/${machineA}/upload-tokens`],
      ['POST', `/api/machines/${machineA}/documents`],
      ['GET', `/api/machines/${machineA}/program-status`],
    ] as const) {
      const r = await c.app.inject({ method, url, headers: auth, payload: method === 'POST' ? {} : undefined });
      expect(r.statusCode, `${method} ${url}`).toBe(401);
    }
    // also through the real HTTP stack
    expect((await fetch(`${c.base}/api/machines/${machineA}`, { headers: auth })).status).toBe(401);
  });

  it('revokes a token (admin only); a revoked token is refused', async () => {
    const other = (await c.app.inject({ method: 'POST', url: `/api/machines/${machineA}/upload-tokens`, headers: { cookie: c.admin }, payload: { name: 'Old laptop' } })).json() as UploadTokenCreated;
    expect((await c.app.inject({ method: 'DELETE', url: `/api/upload-tokens/${other.id}`, headers: { cookie: c.tech } })).statusCode).toBe(403);
    expect((await c.app.inject({ method: 'DELETE', url: `/api/upload-tokens/${other.id}`, headers: { cookie: c.admin } })).statusCode).toBe(204);
    expect((await h.uploadToken(machineA, other.token, ZIP_NO_HW())).statusCode).toBe(401);
    const list = await h.get<UploadToken[]>(`/api/machines/${machineA}/upload-tokens`, c.admin);
    expect(list.find((t) => t.id === other.id)!.revokedAt).toBeTruthy();
    expect((await h.get<AuditEvent[]>('/api/audit?limit=20', c.admin)).some((e) => e.action === 'upload-token.revoke')).toBe(true);
  });

  // ---------------------------------------------------------------- programChanged + program status

  it('defaults programChanged by type and stores it per revision', async () => {
    const change = await h.saveEntry(machineB, { type: 'change', title: 'Changed timer' });
    expect(change.programChanged).toBe(true);
    const note = await h.saveEntry(machineB, { type: 'note', title: 'Note' });
    expect(note.programChanged).toBe(false);
    const fix = await h.saveEntry(machineB, { type: 'fix', title: 'Online edit of FB10', programChanged: true });
    expect(fix.programChanged).toBe(true);
    const hw = await h.saveEntry(machineB, { type: 'change', title: 'Replaced a sensor', programChanged: false });
    expect(hw.programChanged).toBe(false);
    expect((await c.app.inject({ method: 'PUT', url: `/api/logbook/entries/${crypto.randomUUID()}`, headers: { cookie: c.tech }, payload: { machineId: machineB, type: 'note', title: 'x', programChanged: 'yes' } })).statusCode).toBe(400);
    // type change without explicit choice takes the new default; revisions keep their own value
    const upd = await c.app.inject({ method: 'PUT', url: `/api/logbook/entries/${note.id}`, headers: { cookie: c.tech }, payload: { machineId: machineB, type: 'change', title: 'Note', baseRevision: 1 } });
    expect(upd.json().programChanged).toBe(true);
    const revs = await h.get<{ programChanged: boolean }[]>(`/api/logbook/entries/${note.id}/revisions`);
    expect(revs.map((r) => r.programChanged)).toEqual([false, true]);
  });

  it('shows no-version, then change-logged for program changes after the upload, then ok after a new upload', async () => {
    const machineC = await h.createMachine('Wrapper');
    expect((await h.status(machineC)).state).toBe('no-version');
    expect((await h.uploadSession(machineC, ZIP_CLASSIC())).statusCode).toBe(201);
    expect((await h.status(machineC)).state).toBe('ok');
    await h.saveEntry(machineC, { type: 'note', title: 'Just a note' });
    await h.saveEntry(machineC, { type: 'change', title: 'Hardware only', programChanged: false });
    await h.saveEntry(machineC, { type: 'change', title: 'Old change', occurredAt: '2020-01-01T00:00:00Z' });
    expect((await h.status(machineC)).state).toBe('ok');
    const e1 = await h.saveEntry(machineC, { type: 'change', title: 'Changed FB10' });
    const e2 = await h.saveEntry(machineC, { type: 'fix', title: 'Online edit', programChanged: true, occurredAt: new Date(Date.now() + 1000).toISOString() });
    const st = await h.status(machineC);
    expect(st.state).toBe('change-logged');
    expect(st.changesAfterUpload.map((x) => x.entryId)).toEqual([e2.id, e1.id]);
    expect(st.changesAfterUpload[0]).toMatchObject({ title: 'Online edit', authorName: 'Tech One' });
    expect(st.drift).toBeUndefined();
    const list = await h.get<MachineV6[]>('/api/machines');
    expect(list.find((m) => m.id === machineC)!.programStatus).toBe('change-logged');
    await sleep(1100);
    expect((await h.uploadSession(machineC, ZIP_NO_CHECKSUM())).statusCode).toBe(201);
    const after = await h.status(machineC);
    expect(after).toMatchObject({ state: 'ok', changesAfterUpload: [] });
    expect((await h.get<MachineV6>(`/api/machines/${machineC}`)).programStatus).toBe('ok');
  });

  // ---------------------------------------------------------------- drift check (simulated gateway)

  describe('drift check', () => {
    let cfg: OnlineConfig;
    let seq = 0;
    const gwStatus = (s: Partial<GatewayStatus> = {}): GatewayStatus => ({ state: 'connected', missingNodes: [], writableNodes: [], subscribedItems: 2, backlog: 0, ...s });
    const sample = (key: string, value: LiveSample['value'], quality = 'Good'): LiveSample => {
      const at = new Date().toISOString();
      return { seq: ++seq, key, value, quality, sourceTime: at, serverTime: at };
    };
    /** As the gateway sends an OPC UA Byte[] (Uint8Array, JSON-encoded). */
    const asGateway = (hex: string) => JSON.stringify(Uint8Array.from(Buffer.from(hex, 'hex')));
    async function sync(samples: LiveSample[] = []): Promise<GatewayInstructions> {
      const r = await fetch(`${c.base}/api/gateway/sync`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.gatewayToken}` },
        body: JSON.stringify({ gatewayId: cfg.gatewayId, gatewayVersion: 'test', status: gwStatus(), fromSeq: samples[0]?.seq ?? seq + 1, samples, events: [] } satisfies GatewaySync),
      });
      expect(r.status).toBe(200);
      return (await r.json()) as GatewayInstructions;
    }
    const driftEntries = async () => (await h.get<EntryV6[]>(`/api/machines/${machineA}/logbook?type=change`)).filter((e) => e.title === DRIFT_TITLE);

    it('normalises checksum values as the gateway delivers them', () => {
      expect(checksumHex(asGateway(BASE_STD))).toBe(BASE_STD);
      expect(checksumHex(JSON.stringify([...Buffer.from(BASE_STD, 'hex')]))).toBe(BASE_STD);
      expect(checksumHex(JSON.stringify(Buffer.from(BASE_STD, 'hex')))).toBe(BASE_STD);
      expect(checksumHex('16#3FA1C27E9B4D0856')).toBe(BASE_STD);
      expect(checksumHex('[1,2,3]')).toBeUndefined();
      expect(checksumHex(42)).toBeUndefined();
    });

    it('always monitors the checksum nodes first; nothing to confirm without a value', async () => {
      const put = await c.app.inject({ method: 'PUT', url: `/api/machines/${machineA}/online`, headers: { cookie: c.admin }, payload: { enabled: true, endpointUrl: 'opc.tcp://127.0.0.1:4999', maxItems: 2 } });
      expect(put.statusCode, put.body).toBe(200);
      cfg = put.json();
      const instr = await sync();
      expect(instr.nodes).toEqual([
        { nodeId: 'ns=3;s="Technician_Checksum"."Standard"', key: STD },
        { nodeId: 'ns=3;s="Technician_Checksum"."Safety"', key: SAF },
      ]);
      const st = await h.status(machineA);
      expect(st.state).toBe('ok');
      expect(st.drift).toEqual({ nodes: { standard: 'ns=3;s="Technician_Checksum"."Standard"', safety: 'ns=3;s="Technician_Checksum"."Safety"' } });
      const r = await h.confirm(machineA, v2);
      expect(r.statusCode).toBe(409);
      // an uncertain value is no current Good value either
      await sync([sample(STD, asGateway(BASE_STD), 'Uncertain_LastUsableValue')]);
      expect((await h.confirm(machineA, v2)).statusCode).toBe(409);
    });

    it('is unconfirmed while a checksum is read; confirm (admin) takes it as the baseline', async () => {
      await sync([sample(STD, asGateway(BASE_STD)), sample(SAF, asGateway(BASE_SAF))]);
      let st = await h.status(machineA);
      expect(st.state).toBe('unconfirmed');
      expect(st.drift!.current).toMatchObject({ standard: BASE_STD, safety: BASE_SAF, quality: 'Good' });
      expect((await h.get<MachineV6>(`/api/machines/${machineA}`)).programStatus).toBe('unconfirmed');
      expect((await h.confirm(machineA, v2, c.tech)).statusCode).toBe(403);
      expect((await h.confirm(machineA, 'nope')).statusCode).toBe(400);
      const r = await h.confirm(machineA, v2);
      expect(r.statusCode, r.body).toBe(200);
      st = r.json();
      expect(st.state).toBe('ok');
      expect(st.drift!.baseline).toMatchObject({ versionId: v2, standard: BASE_STD, safety: BASE_SAF, confirmedByName: 'Admin' });
      // unchanged readings keep it ok
      for (let i = 0; i < 3; i++) await sync();
      expect((await h.status(machineA)).state).toBe('ok');
      expect((await h.get<AuditEvent[]>('/api/audit?limit=20', c.admin)).some((e) => e.action === 'program.confirm' && e.objectId === machineA)).toBe(true);
    });

    it('detects a changed checksum after 2 readings: one logbook entry + audit, back to ok at the baseline', async () => {
      const changed = '0011223344556677';
      await sync([sample(STD, asGateway(changed))]);
      expect((await h.status(machineA)).state).toBe('ok'); // one reading is not enough
      await sync(); // still monitored, unchanged: second reading
      let st = await h.status(machineA);
      expect(st.state).toBe('drift');
      expect(st.drift!.driftSince).toBeTruthy();
      expect(st.drift!.current!.standard).toBe(changed);
      expect(st.changesAfterUpload).toEqual([]); // the machine-written entry belongs to the drift state
      for (let i = 0; i < 3; i++) await sync();
      const entries = await driftEntries();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ type: 'change', safety: false, programChanged: true, versionId: v2, authorName: DRIFT_ACTOR, detectedBy: 'checksum' });
      expect(entries[0]!.links[0]).toMatchObject({ kind: 'block', ref: 'DB900', versionId: v2 });
      expect(st.drift!.logbookEntryId).toBe(entries[0]!.id);
      expect((await h.get<MachineV6[]>('/api/machines')).find((m) => m.id === machineA)!.programStatus).toBe('drift');
      const audits = (await h.get<AuditEvent[]>('/api/audit?limit=50', c.admin)).filter((e) => e.action === 'program.drift');
      expect(audits).toHaveLength(1);
      expect(audits[0]!.userName).toBe(DRIFT_ACTOR);

      await sync([sample(STD, asGateway(BASE_STD))]);
      st = await h.status(machineA);
      expect(st.state).toBe('ok');
      expect(st.drift!.driftSince).toBeUndefined();
      expect(await driftEntries()).toHaveLength(1); // the entry stays
    });

    it('counts an all-zero checksum (partial download) as a difference', async () => {
      await sync([sample(STD, asGateway('0000000000000000'))]);
      await sync();
      expect((await h.status(machineA)).state).toBe('drift');
      expect(await driftEntries()).toHaveLength(2);
      await sync([sample(STD, asGateway(BASE_STD))]);
      expect((await h.status(machineA)).state).toBe('ok');
    });

    it('marks the entry safety-relevant when the safety checksum changed', async () => {
      await sync([sample(SAF, asGateway('ffeeddccbbaa9988'))]);
      await sync();
      expect((await h.status(machineA)).state).toBe('drift');
      const entries = await driftEntries();
      expect(entries).toHaveLength(3);
      expect(entries.filter((e) => e.safety)).toHaveLength(1);
      await sync([sample(SAF, asGateway(BASE_SAF))]);
      expect((await h.status(machineA)).state).toBe('ok');
    });

    it('lets the export helper confirm with confirmOnline=1 (recorded as the token name)', async () => {
      const r = await h.uploadToken(machineA, token.token, ZIP_NO_HW(), { source: 'tia-export-helper', confirmOnline: '1' });
      expect(r.statusCode, r.body).toBe(201);
      expect(r.json().confirmedOnline).toBe(true);
      const st = await h.status(machineA);
      expect(st.state).toBe('ok');
      expect(st.drift!.baseline).toMatchObject({ versionId: r.json().id, confirmedByName: 'Engineering PC line 1' });
    });
  });
});

// ---------------------------------------------------------------- end to end

describe('v0.6 end to end: plcsim -> gateway -> API drift check', () => {
  let c: Ctx | undefined;
  let sim: PlcSim | undefined;
  let gw: Gateway | undefined;
  const h = helpers(() => c!);

  beforeAll(async () => {
    c = await setup('technician-synce2e-');
    sim = await startPlcSim({ port: await freePort(), pkiDir: path.join(PKI, 'server'), password: 'pw-test', tickMs: 50 });
  });
  afterAll(async () => {
    await gw?.stop();
    await sim?.stop();
    await teardown(c);
  });

  it('confirms the simulator checksum, then detects a simulated download within seconds', async () => {
    const ctx = c!;
    const machineId = await h.createMachine('Pump line S7-1500');
    const up = await h.uploadSession(machineId, ZIP_FULL());
    expect(up.statusCode, up.body).toBe(201);
    const versionId = up.json().id as string;
    const put = await ctx.app.inject({
      method: 'PUT',
      url: `/api/machines/${machineId}/online`,
      headers: { cookie: ctx.admin },
      payload: { enabled: true, endpointUrl: sim!.endpointUrl, username: 'technician-ro', samplingMs: 100 },
    });
    expect(put.statusCode, put.body).toBe(200);
    const cfg = put.json() as OnlineConfig;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'technician-syncgw-'));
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
    const onlineUrl = `/api/machines/${machineId}/online`;
    const cert = await waitFor(async () => (await h.get<OnlineConfig>(onlineUrl, ctx.admin)).status.serverCertificate, 20_000, 'certificate');
    expect((await ctx.app.inject({ method: 'PUT', url: `${onlineUrl}/certificate`, headers: { cookie: ctx.admin }, payload: { thumbprint: cert.thumbprint } })).statusCode).toBe(200);

    // the real gateway delivers the Byte[] checksums; the API reads them as hex
    const read = await waitFor(async () => {
      const st = await h.status(machineId);
      return st.drift?.current?.quality === 'Good' && st.drift.current.standard && st.drift.current.safety ? st : undefined;
    }, 20_000, 'checksum values from the simulator');
    expect(read.state).toBe('unconfirmed');
    expect(read.drift!.current).toMatchObject({ standard: DEFAULT_CHECKSUM.standard, safety: DEFAULT_CHECKSUM.safety });

    const ok = await h.confirm(machineId, versionId);
    expect(ok.statusCode, ok.body).toBe(200);
    expect((ok.json() as ProgramStatus).state).toBe('ok');

    sim!.setChecksum(CHANGED_STANDARD_CHECKSUM);
    const t0 = Date.now();
    const drift = await waitFor(async () => {
      const st = await h.status(machineId);
      return st.state === 'drift' ? st : undefined;
    }, 10_000, 'drift after the simulated download');
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(drift.drift!.current!.standard).toBe(CHANGED_STANDARD_CHECKSUM);
    const entries = (await h.get<EntryV6[]>(`/api/machines/${machineId}/logbook`)).filter((e) => e.title === DRIFT_TITLE);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.safety).toBe(false);
  }, 45_000);
});
