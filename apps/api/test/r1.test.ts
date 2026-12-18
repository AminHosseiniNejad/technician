import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { unzipSync, zipSync } from 'fflate';
import type { CatalogueRecord, FeedBundle, InstalledBase, IoPoint, LoopCheck } from '@technician/api-contract';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { BUILT_IN_CATALOGUE, findRecord } from '../src/lifecycle/catalogue.js';
import { compareVersions, matchAdvisories, parseRange, readAdvisory } from '../src/lifecycle/csaf.js';
import { keyIdOf, rawPublicKey } from '../src/lifecycle/feed.js';
import { isAnalogModule, isSafetyModule } from '../src/io.js';

const FIXTURES = path.resolve(__dirname, '../../../fixtures');
const DEMO_ADVISORY = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'csaf/ssa-000000-demo.json'), 'utf8')) as unknown;

function multipart(parts: ({ name: string; value: string } | { name: string; filename: string; data: Buffer | string; type?: string })[]) {
  const boundary = '----technician' + Math.random().toString(16).slice(2);
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    if ('filename' in p) {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${p.name}"; filename="${p.filename}"\r\nContent-Type: ${p.type ?? 'application/octet-stream'}\r\n\r\n`));
      chunks.push(Buffer.isBuffer(p.data) ? p.data : Buffer.from(p.data));
    } else {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${p.name}"\r\n\r\n${p.value}`));
    }
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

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

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)]);

// ------------------------------------------------------------------ pure parts

describe('lifecycle catalogue', () => {
  it('prefers an exact order number over a prefix, and a longer prefix over a shorter one', () => {
    const exact: CatalogueRecord = { orderNumber: '6ES7315-2AH14-0AB0', family: 'SIMATIC S7-300', status: 'end-of-support', source: 'test', confirmed: true };
    const longer: CatalogueRecord = { orderNumber: '6ES7315-*', family: 'SIMATIC S7-300', status: 'phase-out', source: 'test', confirmed: false };
    const records = [...BUILT_IN_CATALOGUE, longer, exact];
    expect(findRecord('6ES7 315-2AH14-0AB0', records)).toBe(exact);
    expect(findRecord('6ES7315-2EH14-0AB0', records)).toBe(longer);
    expect(findRecord('6ES7313-5BG04-0AB0', records)?.orderNumber).toBe('6ES731*');
    expect(findRecord('6ES7153-1AA03-0XB0', BUILT_IN_CATALOGUE)).toMatchObject({ family: 'SIMATIC ET 200M', successor: 'SIMATIC ET 200SP', status: 'discontinued' });
    expect(findRecord('6ES7136-6BA01-0CA0', BUILT_IN_CATALOGUE)).toMatchObject({ family: 'SIMATIC ET 200SP', status: 'active' });
    expect(findRecord('6ES7131-4BD01-0AA0', BUILT_IN_CATALOGUE)).toBeUndefined(); // ET 200S, not ET 200SP
    expect(findRecord('6ES7414-3XM07-0AB0', BUILT_IN_CATALOGUE)?.status).toBe('unknown');
    expect(BUILT_IN_CATALOGUE.every((r) => r.confirmed === false && r.source)).toBe(true);
    const s7300 = findRecord('6ES7321-1BL00-0AA0', BUILT_IN_CATALOGUE)!;
    expect(s7300).toMatchObject({ phaseOutDate: '2023-10-01', discontinuedDate: '2025-10-01', successor: 'SIMATIC S7-1500' });
    expect(s7300.endOfSupportDate).toBeUndefined();
  });

  it('classifies analog and fail-safe modules', () => {
    expect(isAnalogModule({ name: 'AI8x12Bit' })).toBe(true);
    expect(isAnalogModule({ name: 'AI 4xI 2-/4-wire ST_1' })).toBe(true);
    expect(isAnalogModule({ name: 'Module', orderNumber: '6ES7532-5HF00-0AB0' })).toBe(true);
    expect(isAnalogModule({ name: 'DI 32x24VDC HF_1', orderNumber: '6ES7521-1BL00-0AB0' })).toBe(false);
    expect(isAnalogModule({ name: 'DQ 32x24VDC/0.5A ST_1' })).toBe(false);
    expect(isSafetyModule({ name: 'F-DI 8x24VDC HF_1' })).toBe(true);
    expect(isSafetyModule({ name: 'SM 326', orderNumber: '6ES7326-1BK02-0AB0' })).toBe(true);
    expect(isSafetyModule({ name: 'DI 8x24VDC ST', orderNumber: '6ES7131-6BF01-0BA0' })).toBe(false);
  });
});

describe('CSAF matching (fictional demo advisory)', () => {
  const adv = readAdvisory(DEMO_ADVISORY)!;

  it('compares firmware versions numerically', () => {
    expect(compareVersions('V2.9.4', 'V3.1')).toBe(-1);
    expect(compareVersions('V3.1', 'V3.1.0')).toBe(0);
    expect(compareVersions('V10.0', 'V9.9')).toBe(1);
    expect(parseRange('vers:intdot/<3.1')).toEqual({ bounds: [{ op: '<', v: '3.1' }] });
    expect(parseRange('SIMATIC S7-1500 CPU family < V3.1')).toEqual({ bounds: [{ op: '<', v: '3.1' }] });
    expect(parseRange('All versions')).toEqual({ all: true });
    expect(parseRange('< V2.9 and < V3.1')).toMatchObject({ unreadable: true });
  });

  it('reads id, title, highest CVSS and fix version', () => {
    expect(adv.id).toBe('SSA-000000-DEMO');
    expect(adv.title).toContain('DEMO');
    expect(adv.cvss).toBe(7.5);
    expect(adv.fixedIn.get('DEMO-1')).toBe('V3.1');
  });

  it('affected: model number and firmware inside the range', () => {
    const [hit] = matchAdvisories({ orderNumber: '6ES7515-2AM02-0AB0', firmware: 'V2.9.4', name: 'PLC_1', type: 'cpu', family: 'SIMATIC S7-1500' }, [adv]);
    expect(hit).toMatchObject({ id: 'SSA-000000-DEMO', match: 'affected', fixedIn: 'V3.1', cvss: 7.5 });
    expect(hit!.reason).toContain('6ES7515-2AM0*');
  });

  it('drops a firmware that is clearly fixed, keeps an unknown firmware as possibly-affected', () => {
    expect(matchAdvisories({ orderNumber: '6ES7515-2AM02-0AB0', firmware: 'V3.1', name: 'PLC_1', type: 'cpu', family: 'SIMATIC S7-1500' }, [adv])).toEqual([]);
    expect(matchAdvisories({ orderNumber: '6ES7515-2AM02-0AB0', name: 'PLC_1', type: 'cpu', family: 'SIMATIC S7-1500' }, [adv])[0]?.match).toBe('possibly-affected');
    // Model number matches, no machine-readable range in the advisory.
    expect(matchAdvisories({ orderNumber: '6ES7155-6AU01-0BN0', firmware: 'V4.2', name: 'IO device_1', type: 'im', family: 'SIMATIC ET 200SP' }, [adv])[0]?.match).toBe('possibly-affected');
    // Module outside its product's range (DI V2.2 vs < V2.0): not reported.
    expect(matchAdvisories({ orderNumber: '6ES7521-1BL00-0AB0', firmware: 'V2.2', name: 'DI', type: 'io', family: 'SIMATIC S7-1500' }, [adv])).toEqual([]);
  });

  it('review: only the family name matches (other S7-1500 CPU)', () => {
    const [hit] = matchAdvisories({ orderNumber: '6ES7511-1AK02-0AB0', firmware: 'V2.8', name: 'CPU 1511', type: 'cpu', family: 'SIMATIC S7-1500' }, [adv]);
    expect(hit?.match).toBe('review');
    // A "CPU family" advisory does not concern I/O modules of the family.
    expect(matchAdvisories({ orderNumber: '6ES7522-1BL01-0AB0', firmware: 'V1.1', name: 'DQ', type: 'io', family: 'SIMATIC S7-1500' }, [adv])).toEqual([]);
  });
});

// ------------------------------------------------------------------ API

describe('R1 API', () => {
  let app: FastifyInstance;
  let db: Db;
  let config: Config;
  let dataDir: string;
  let admin = '';
  let tech = '';
  let classicMachine = '';
  let classicVersion = '';
  let tiaMachine = '';
  let tiaVersion = '';
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');

  async function loginAs(username: string, password: string): Promise<string> {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    expect(r.statusCode, r.body).toBe(200);
    return `tsid=${r.cookies.find((x) => x.name === 'tsid')!.value}`;
  }

  async function machineWithVersion(name: string, fixture: string, serial?: string): Promise<[string, string]> {
    const m = await app.inject({ method: 'POST', url: '/api/machines', headers: { cookie: admin }, payload: { name, serial } });
    expect(m.statusCode, m.body).toBe(201);
    const form = multipart([{ name: 'files', filename: 'export.zip', data: zipFolder(path.join(FIXTURES, fixture)), type: 'application/zip' }]);
    const v = await app.inject({ method: 'POST', url: `/api/machines/${m.json().id}/versions`, headers: { cookie: admin, ...form.headers }, payload: form.payload });
    expect(v.statusCode, v.body).toBe(201);
    return [m.json().id, v.json().id];
  }

  async function uploadDocument(machineId: string, title: string, visibility: 'public' | 'internal', content: string) {
    const form = multipart([
      { name: 'title', value: title },
      { name: 'category', value: 'manual' },
      { name: 'visibility', value: visibility },
      { name: 'file', filename: `${title}.pdf`, data: content, type: 'application/pdf' },
    ]);
    const r = await app.inject({ method: 'POST', url: `/api/machines/${machineId}/documents`, headers: { cookie: admin, ...form.headers }, payload: form.payload });
    expect(r.statusCode, r.body).toBe(201);
    return r.json() as { id: string; sha256: string };
  }

  function feedForm(bundle: FeedBundle | string, signWith = privateKey) {
    const bytes = Buffer.from(typeof bundle === 'string' ? bundle : JSON.stringify(bundle));
    const sig = sign(null, bytes, signWith).toString('base64');
    return multipart([
      { name: 'bundle', filename: 'bundle.json', data: bytes, type: 'application/json' },
      { name: 'signature', value: sig },
    ]);
  }

  const bundle = (version: string): FeedBundle => ({
    format: 'technician-feed/1',
    version,
    createdAt: '2026-12-08T10:00:00Z',
    catalogue: [{ orderNumber: '6ES7315-2AH14-0AB0', family: 'SIMATIC S7-300', status: 'end-of-support', endOfSupportDate: '2033-10-01', source: 'test feed', confirmed: true }],
    advisories: [DEMO_ADVISORY],
  });

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'technician-r1-'));
    config = { ...loadConfig({}), dataDir, publicBaseUrl: 'https://technician.example.test' };
    db = await openDb({ dataDir, inMemory: true });
    await createUser(db, { username: 'admin', displayName: 'Admin', role: 'admin', password: 'admin-pass-123' });
    await createUser(db, { username: 'tech', displayName: 'Tech One', role: 'technician', password: 'tech-pass-123' });
    app = await buildApp(config, db, { logger: false });
    admin = await loginAs('admin', 'admin-pass-123');
    tech = await loginAs('tech', 'tech-pass-123');
    [classicMachine, classicVersion] = await machineWithVersion('Conveyor S7-300', 'classic/conveyor-demo', 'SN-CLASSIC');
    [tiaMachine, tiaVersion] = await machineWithVersion('Pump line S7-1500', 'tia/conveyor-pump-line', 'SN-TIA');
  });

  afterAll(async () => {
    await app.close();
    await db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------ lifecycle

  it('shows S7-300 items of the Classic fixture as discontinued (unconfirmed dates)', async () => {
    const r = await app.inject({ url: `/api/machines/${classicMachine}/lifecycle`, headers: { cookie: tech } });
    expect(r.statusCode, r.body).toBe(200);
    const base = r.json() as InstalledBase;
    const cpu = base.items.find((i) => i.type === 'cpu')!;
    expect(cpu).toMatchObject({ orderNumber: '6ES7315-2AH14-0AB0', firmware: 'V3.3', status: 'discontinued', machineName: 'Conveyor S7-300', versionId: classicVersion });
    expect(cpu.record).toMatchObject({ confirmed: false, successor: 'SIMATIC S7-1500' });
    expect(base.items.filter((i) => i.orderNumber?.startsWith('6ES732')).every((i) => i.status === 'discontinued')).toBe(true);
    expect(base.items.find((i) => i.orderNumber?.startsWith('6ES7153'))?.record?.successor).toBe('SIMATIC ET 200SP');
    expect(base.counts.discontinued).toBe(base.items.length);
    expect(base.feed).toMatchObject({ builtInRecords: BUILT_IN_CATALOGUE.length, advisories: 0 });
    expect(base.feed.bundle).toBeUndefined();
  });

  it('accepts a signed feed bundle and refuses bad signatures, unknown keys and old versions', async () => {
    const raw = rawPublicKey(publicKey);
    const status = async () => (await app.inject({ url: '/api/lifecycle/feed', headers: { cookie: tech } })).json();
    const post = (form: ReturnType<typeof feedForm>, cookie = admin) => app.inject({ method: 'POST', url: '/api/lifecycle/feed', headers: { cookie, ...form.headers }, payload: form.payload });

    // No key configured yet.
    expect((await post(feedForm(bundle('2026-12-08.1')))).statusCode).toBe(400);
    config.feedKeys = [raw.toString('base64')];
    expect((await post(feedForm(bundle('2026-12-08.1')), tech)).statusCode).toBe(403);

    // Signed with another key / tampered bytes.
    const other = generateKeyPairSync('ed25519').privateKey;
    expect((await post(feedForm(bundle('2026-12-08.1'), other))).statusCode).toBe(400);
    const good = feedForm(bundle('2026-12-08.1'));
    const tampered = Buffer.from(good.payload.toString('latin1').replace('2026-12-08.1', '2026-12-08.2'), 'latin1');
    expect((await app.inject({ method: 'POST', url: '/api/lifecycle/feed', headers: { cookie: admin, ...good.headers }, payload: tampered })).statusCode).toBe(400);
    expect((await status()).bundle).toBeUndefined();

    const ok = await post(feedForm(bundle('2026-12-08.1')));
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json()).toMatchObject({ advisories: 1, bundle: { version: '2026-12-08.1', records: 1, advisories: 1, keyId: keyIdOf(raw) } });
    expect(keyIdOf(raw)).toMatch(/^[0-9a-f]{8}$/);

    expect((await post(feedForm(bundle('2026-12-08.1')))).statusCode).toBe(409);
    expect((await post(feedForm(bundle('2026-12-07.9')))).statusCode).toBe(409);
    expect((await status()).bundle.version).toBe('2026-12-08.1');

    const audit = (await app.inject({ url: '/api/audit?limit=20', headers: { cookie: admin } })).json() as { action: string }[];
    expect(audit.some((e) => e.action === 'lifecycle.feed.upload')).toBe(true);
  });

  it('uses feed records (exact beats built-in prefix) and matches advisories; reviews are audit-logged', async () => {
    const classic = (await app.inject({ url: `/api/machines/${classicMachine}/lifecycle`, headers: { cookie: tech } })).json() as InstalledBase;
    expect(classic.items.find((i) => i.type === 'cpu')).toMatchObject({ status: 'end-of-support', record: { confirmed: true, endOfSupportDate: '2033-10-01' } });

    const tia = (await app.inject({ url: `/api/machines/${tiaMachine}/lifecycle`, headers: { cookie: tech } })).json() as InstalledBase;
    const cpu = tia.items.find((i) => i.type === 'cpu')!;
    expect(cpu.status).toBe('active');
    expect(cpu.advisories[0]).toMatchObject({ id: 'SSA-000000-DEMO', match: 'affected', fixedIn: 'V3.1' });
    const im = tia.items.find((i) => i.orderNumber === '6ES7155-6AU01-0BN0')!;
    expect(im.advisories[0]?.match).toBe('possibly-affected');
    expect(tia.openAdvisories).toBe(2);

    const url = `/api/machines/${tiaMachine}/advisories/SSA-000000-DEMO/review`;
    expect((await app.inject({ method: 'PUT', url, headers: { cookie: tech }, payload: { state: 'mitigated', note: 'x' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url, headers: { cookie: admin }, payload: { state: 'bogus' } })).statusCode).toBe(400);
    const rev = await app.inject({ method: 'PUT', url, headers: { cookie: admin }, payload: { state: 'mitigated', note: 'Web server disabled, cell firewall' } });
    expect(rev.statusCode, rev.body).toBe(200);
    expect(rev.json()).toMatchObject({ state: 'mitigated', byName: 'Admin' });
    const after = (await app.inject({ url: '/api/lifecycle', headers: { cookie: tech } })).json() as InstalledBase;
    expect(after.openAdvisories).toBe(0);
    expect(after.items.find((i) => i.machineId === tiaMachine && i.type === 'cpu')!.advisories[0]!.review?.note).toContain('firewall');
    expect(after.items.some((i) => i.machineId === classicMachine)).toBe(true);
    const audit = (await app.inject({ url: '/api/audit?limit=5', headers: { cookie: admin } })).json() as { action: string }[];
    expect(audit[0]!.action).toBe('advisory.review');
  });

  it('weekly digest: new advisories with their hits, reviews, feed uploads, new versions, hardware needing a plan', async () => {
    const r = await app.inject({ url: '/api/lifecycle/digest?days=7', headers: { cookie: tech } });
    expect(r.statusCode, r.body).toBe(200);
    const g = r.json();
    // the demo advisory came with a feed uploaded in this period (no earlier bundle)
    const adv = g.newAdvisories.find((a: { id: string }) => a.id === 'SSA-000000-DEMO');
    expect(adv).toMatchObject({ reason: expect.stringMatching(/published|new-in-feed/) });
    expect(adv.hits.some((h: { machineName: string; reviewed: boolean }) => h.machineName === 'Pump line S7-1500' && h.reviewed)).toBe(true);
    expect(g.reviews.map((x: { advisoryId: string }) => x.advisoryId)).toContain('SSA-000000-DEMO');
    expect(g.feedUploads.length).toBeGreaterThanOrEqual(1);
    expect(g.newVersions.map((v: { machineName: string }) => v.machineName).sort()).toEqual(['Conveyor S7-300', 'Pump line S7-1500']);
    expect(g.attention.find((a: { status: string }) => a.status === 'end-of-support' || a.status === 'discontinued')?.machines).toContain('Conveyor S7-300');
    const html = await app.inject({ url: '/api/lifecycle/digest?format=html', headers: { cookie: tech } });
    expect(html.headers['content-type']).toContain('text/html');
    expect(html.body).toContain('Lifecycle digest');
    expect(html.body).toContain('SSA-000000-DEMO');
    // everything above happened today, so a one-day digest lists the same versions
    expect((await app.inject({ url: '/api/lifecycle/digest?days=1', headers: { cookie: tech } })).json().newVersions.length).toBe(2);
  });

  it('exports a CycloneDX 1.5 hardware SBOM per machine', async () => {
    const r = await app.inject({ url: `/api/machines/${tiaMachine}/sbom`, headers: { cookie: tech } });
    expect(r.statusCode).toBe(200);
    const bom = r.json();
    expect(bom).toMatchObject({ bomFormat: 'CycloneDX', specVersion: '1.5', version: 1, metadata: { component: { type: 'device', name: 'Pump line S7-1500' } } });
    expect(bom.serialNumber).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    const cpu = bom.components.find((c: { name: string }) => c.name === 'PLC_1');
    expect(cpu).toMatchObject({ type: 'device', version: 'V2.9' });
    expect(cpu.properties).toContainEqual({ name: 'technician:orderNumber', value: '6ES7515-2AM02-0AB0' });
  });

  // ------------------------------------------------------------ I/O list

  it('derives the I/O list of the Classic fixture and its CSV', async () => {
    const r = await app.inject({ url: `/api/versions/${classicVersion}/io`, headers: { cookie: tech } });
    expect(r.statusCode).toBe(200);
    const io = r.json() as IoPoint[];
    const start = io.find((p) => p.symbol === 'Start_PB')!;
    expect(start).toMatchObject({ key: 'Conveyor_PLC/0/4//0', station: 'Conveyor_PLC', rack: 0, slot: 4, channel: 0, address: '%I0.0', direction: 'input', signal: 'digital', safety: false, datatype: 'BOOL' });
    expect(start.uses).toBeGreaterThan(0);
    expect(io.find((p) => p.address === '%I1.7' && p.slot === 4)?.channel).toBe(15);
    expect(io.find((p) => p.symbol === 'Motor1_Run')).toMatchObject({ key: 'Conveyor_PLC/0/5//0', direction: 'output' });
    const analog = io.filter((p) => p.slot === 6 && p.station === 'Conveyor_PLC');
    expect(analog).toHaveLength(8);
    expect(analog[1]).toMatchObject({ address: '%IW258', channel: 1, signal: 'analog' });
    expect(io.filter((p) => p.station === 'IM 153-1')).toHaveLength(32);
    const orphan = io.filter((p) => p.noModule);
    expect(orphan.length).toBeGreaterThan(0);
    expect(orphan[0]!.key).toBe(`addr:${orphan[0]!.address}`);
    expect(io.filter((p) => p.symbol).length).toBeGreaterThanOrEqual(6);

    const csv = await app.inject({ url: `/api/versions/${classicVersion}/io.csv`, headers: { cookie: tech } });
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.rawPayload.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const lines = csv.body.replace(/^﻿/, '').split('\r\n');
    expect(lines[0]).toBe('Station;Rack;Slot;Subslot;Channel;Module;Order number;Direction;Signal;Address;Symbol;Comment;Data type;Safety;Uses');
    expect(lines.some((l) => l.includes(';%I0.0;Start_PB;'))).toBe(true);
    expect(csv.body).toContain('Nödstopp');

    // the same list as an Excel workbook: one cell per column, addresses as text
    const book = await app.inject({ url: `/api/versions/${classicVersion}/io.xlsx`, headers: { cookie: tech } });
    expect(book.statusCode).toBe(200);
    expect(book.headers['content-type']).toContain('spreadsheetml.sheet');
    expect(book.headers['content-disposition']).toMatch(/filename="io-list-v\d+\.xlsx"/);
    const parts = unzipSync(new Uint8Array(book.rawPayload));
    expect(Object.keys(parts).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
    const sheet = Buffer.from(parts['xl/worksheets/sheet1.xml']!).toString('utf8');
    expect(sheet).toContain('<c r="J1" s="1" t="inlineStr"><is><t xml:space="preserve">Address</t></is></c>');
    expect(sheet).toContain('<t xml:space="preserve">%I0.0</t>');
    expect(sheet).toContain('Nödstopp');
    expect(sheet).toContain('state="frozen"');
    expect(sheet).toMatch(/<autoFilter ref="A1:O\d+"\/>/);
    expect(sheet.match(/<row /g)).toHaveLength(lines.filter(Boolean).length); // header + the same rows as the CSV
  });

  it('marks fail-safe channels as safety in the TIA fixture', async () => {
    const io = (await app.inject({ url: `/api/versions/${tiaVersion}/io`, headers: { cookie: tech } })).json() as IoPoint[];
    expect(io.filter((p) => p.moduleName?.startsWith('F-DI')).every((p) => p.safety)).toBe(true);
    expect(io.find((p) => p.symbol === 'Level_Raw' && p.signal === 'analog')).toMatchObject({ address: '%IW64', channel: 0 });
    expect(io.find((p) => p.symbol === 'Drive_Speed')).toMatchObject({ noModule: true, key: 'addr:%QW64' });
  });

  // ------------------------------------------------------------ loop checks

  it('runs a loop check: safety refusal, re-record history, photos, completion, read-only, recheck', async () => {
    const io = (await app.inject({ url: `/api/versions/${tiaVersion}/io`, headers: { cookie: tech } })).json() as IoPoint[];
    const safetyKey = io.find((p) => p.safety)!.key;
    const base = `/api/machines/${tiaMachine}/loop-checks`;

    const refused = await app.inject({ method: 'POST', url: base, headers: { cookie: tech }, payload: { versionId: tiaVersion, title: 'Commissioning', pointKeys: [safetyKey] } });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().message).toBe("safety I/O is checked with the safety program's own procedure");
    expect((await app.inject({ method: 'POST', url: base, headers: { cookie: tech }, payload: { versionId: classicVersion, title: 'Wrong machine' } })).statusCode).toBe(400);

    const created = await app.inject({ method: 'POST', url: base, headers: { cookie: tech }, payload: { versionId: tiaVersion, title: 'Commissioning' } });
    expect(created.statusCode, created.body).toBe(201);
    let lc = created.json() as LoopCheck;
    expect(lc).toMatchObject({ status: 'in-progress', createdByName: 'Tech One', counts: { ok: 0, nok: 0, na: 0 } });
    expect(lc.pointKeys).toHaveLength(io.filter((p) => !p.safety).length);
    expect(lc.pointKeys).not.toContain(safetyKey);
    expect(lc.counts.open).toBe(lc.counts.total);

    const [k1, k2, k3] = ['Start_PB', 'Stop_PB', 'Motor_Run'].map((s) => io.find((p) => p.symbol === s && !p.safety)!.key);
    const point = (key: string) => `/api/loop-checks/${lc.id}/points/${encodeURIComponent(key)}`;
    expect((await app.inject({ method: 'PUT', url: point(k1!), headers: { cookie: tech }, payload: { result: 'ok', checkedByName: 'Tekniker A', witnessName: '' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: point(safetyKey), headers: { cookie: tech }, payload: { result: 'ok', checkedByName: 'A', witnessName: 'B' } })).statusCode).toBe(404);

    let r = await app.inject({ method: 'PUT', url: point(k1!), headers: { cookie: tech }, payload: { result: 'nok', note: 'No signal', checkedByName: 'Tekniker A', witnessName: 'Tekniker B' } });
    expect(r.statusCode, r.body).toBe(200);
    r = await app.inject({ method: 'PUT', url: point(k1!), headers: { cookie: tech }, payload: { result: 'ok', note: 'Wire fixed', checkedByName: 'Tekniker A', witnessName: 'Tekniker B' } });
    lc = r.json();
    expect(lc.results.find((x) => x.key === k1)).toMatchObject({ result: 'ok', note: 'Wire fixed', symbol: 'Start_PB', address: '%I0.0', checkedByName: 'Tekniker A', witnessName: 'Tekniker B' });
    const history = (await app.inject({ url: `${point(k1!)}/history`, headers: { cookie: tech } })).json();
    expect(history.map((h: { result: string }) => h.result)).toEqual(['nok', 'ok']);

    await app.inject({ method: 'PUT', url: point(k2!), headers: { cookie: tech }, payload: { result: 'nok', note: 'Contact welded', checkedByName: 'Tekniker A', witnessName: 'Tekniker B' } });
    lc = (await app.inject({ method: 'PUT', url: point(k3!), headers: { cookie: tech }, payload: { result: 'na' } })).json();
    expect(lc.counts).toMatchObject({ ok: 1, nok: 1, na: 1, open: lc.counts.total - 3 });

    const form = multipart([{ name: 'file', filename: 'terminal.png', data: PNG, type: 'image/png' }]);
    const photo = await app.inject({ method: 'POST', url: `${point(k2!)}/photos`, headers: { cookie: tech, ...form.headers }, payload: form.payload });
    expect(photo.statusCode, photo.body).toBe(201);
    const photoId = photo.json().id;
    expect((await app.inject({ url: `/api/loop-checks/photos/${photoId}`, headers: { cookie: tech } })).headers['content-type']).toBe('image/png');
    const bad = multipart([{ name: 'file', filename: 'x.svg', data: '<svg/>', type: 'image/svg+xml' }]);
    expect((await app.inject({ method: 'POST', url: `${point(k2!)}/photos`, headers: { cookie: tech, ...bad.headers }, payload: bad.payload })).statusCode).toBe(415);

    const csv = await app.inject({ url: `/api/loop-checks/${lc.id}/protocol.csv`, headers: { cookie: tech } });
    expect(csv.body).toContain('Contact welded');
    const book = await app.inject({ url: `/api/loop-checks/${lc.id}/protocol.xlsx`, headers: { cookie: tech } });
    expect(book.headers['content-type']).toContain('spreadsheetml.sheet');
    expect(Buffer.from(unzipSync(new Uint8Array(book.rawPayload))['xl/worksheets/sheet1.xml']!).toString('utf8')).toContain('Contact welded');

    const done = await app.inject({ method: 'POST', url: `/api/loop-checks/${lc.id}/complete`, headers: { cookie: tech } });
    expect(done.statusCode, done.body).toBe(200);
    lc = done.json();
    expect(lc.status).toBe('completed');
    expect(lc.completedAt).toBeTruthy();

    // Protocol: internal document, category loop-check, zip with CSV + HTML + manifest.
    const docs = (await app.inject({ url: `/api/machines/${tiaMachine}/documents`, headers: { cookie: tech } })).json() as { id: string; category: string; visibility: string; title: string }[];
    const doc = docs.find((d) => d.id === lc.protocolDocumentId)!;
    expect(doc).toMatchObject({ category: 'loop-check', visibility: 'internal' });
    expect(doc.title).toMatch(/^Loop check Commissioning \d{4}-\d{2}-\d{2}$/);
    const file = await app.inject({ url: `/api/documents/${doc.id}/file`, headers: { cookie: tech } });
    const zip = unzipSync(new Uint8Array(file.rawPayload));
    expect(Object.keys(zip).sort()).toEqual(['loop-check.csv', 'loop-check.html', 'manifest.json', 'results.json']);
    const html = new TextDecoder().decode(zip['loop-check.html']);
    expect(html).toContain('Pump line S7-1500');
    expect(html).toContain('Tekniker B');
    const manifest = JSON.parse(new TextDecoder().decode(zip['manifest.json']));
    expect(manifest.files.map((f: { path: string }) => f.path)).toContain('loop-check.csv');

    // Logbook: inspection, open (there are nok / open points), linking the document.
    const entry = (await app.inject({ url: `/api/logbook/entries/${lc.logbookEntryId}`, headers: { cookie: tech } })).json();
    expect(entry).toMatchObject({ type: 'inspection', status: 'open', versionId: tiaVersion });
    expect(entry.links).toEqual([{ kind: 'document', ref: doc.id, label: doc.title }]);

    // Read-only afterwards.
    expect((await app.inject({ method: 'PUT', url: point(k1!), headers: { cookie: tech }, payload: { result: 'nok', checkedByName: 'A', witnessName: 'B' } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: `/api/loop-checks/${lc.id}/complete`, headers: { cookie: tech } })).statusCode).toBe(409);

    // Recheck: only nok and open points of the earlier check.
    const re = await app.inject({ method: 'POST', url: base, headers: { cookie: tech }, payload: { versionId: tiaVersion, title: 'Recheck', recheckOf: lc.id } });
    expect(re.statusCode, re.body).toBe(201);
    const recheck = re.json() as LoopCheck;
    expect(recheck.pointKeys).toContain(k2);
    expect(recheck.pointKeys).not.toContain(k1);
    expect(recheck.pointKeys).not.toContain(k3);
    expect(recheck.pointKeys).toHaveLength(lc.counts.nok + lc.counts.open);

    const list = (await app.inject({ url: base, headers: { cookie: tech } })).json() as LoopCheck[];
    expect(list.map((x) => x.title)).toEqual(['Recheck', 'Commissioning']);
    const audit = (await app.inject({ url: '/api/audit?limit=50', headers: { cookie: admin } })).json() as { action: string }[];
    for (const a of ['loopcheck.create', 'loopcheck.record', 'loopcheck.photo', 'loopcheck.complete']) expect(audit.some((e) => e.action === a)).toBe(true);
  });

  // ------------------------------------------------------------ compliance

  it('stores compliance data and shows it with public documents only on the public page', async () => {
    const url = `/api/machines/${classicMachine}/compliance`;
    const body = {
      manufacturer: 'Demo Maskinbyggare AB',
      manufacturerAddress: 'Industrivägen 1, Exempelstad',
      model: 'CL-1',
      yearOfConstruction: 2026,
      contactEmail: 'service@example.com',
      ceMarked: true,
      doc: { directives: ['2006/42/EC Machinery Directive'], standards: ['EN ISO 12100:2010'], date: '2026-11-15', signatoryRole: 'Managing director' },
      publicSbom: false,
    };
    expect((await app.inject({ method: 'PUT', url, headers: { cookie: tech }, payload: body })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url, headers: { cookie: admin }, payload: { ...body, yearOfConstruction: 'old' } })).statusCode).toBe(400);
    const put = await app.inject({ method: 'PUT', url, headers: { cookie: admin }, payload: body });
    expect(put.statusCode, put.body).toBe(200);
    expect((await app.inject({ url, headers: { cookie: tech } })).json()).toEqual(body);

    const pub = await uploadDocument(classicMachine, 'Operating manual', 'public', '%PDF-1.4 manual');
    await uploadDocument(classicMachine, 'Wiring internals', 'internal', '%PDF-1.4 internal');
    const m = (await app.inject({ url: `/api/machines/${classicMachine}`, headers: { cookie: tech } })).json();
    const page = await app.inject({ url: `/api/public/m/${m.publicSlug}` });
    expect(page.statusCode).toBe(200);
    const p = page.json();
    expect(p).toMatchObject({ name: 'Conveyor S7-300', serial: 'SN-CLASSIC', hasSbom: false, compliance: { manufacturer: 'Demo Maskinbyggare AB', ceMarked: true } });
    expect(p.compliance).not.toHaveProperty('publicSbom');
    expect(p.documents).toHaveLength(1);
    expect(p.documents[0]).toMatchObject({ id: pub.id, sha256: pub.sha256, version: 1, title: 'Operating manual' });
    expect(page.body).not.toContain(classicMachine);
    expect(page.body).not.toContain(classicVersion);
    expect(page.body).not.toContain('Wiring internals');
  });

  it('serves the public SBOM only when enabled, without internal ids', async () => {
    const m = (await app.inject({ url: `/api/machines/${tiaMachine}`, headers: { cookie: tech } })).json();
    expect((await app.inject({ url: `/api/public/m/${m.publicSlug}/sbom` })).statusCode).toBe(404);
    await app.inject({ method: 'PUT', url: `/api/machines/${tiaMachine}/compliance`, headers: { cookie: admin }, payload: { publicSbom: true, manufacturer: 'Demo Maskinbyggare AB' } });
    expect((await app.inject({ url: `/api/public/m/${m.publicSlug}` })).json().hasSbom).toBe(true);
    const r = await app.inject({ url: `/api/public/m/${m.publicSlug}/sbom` });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ bomFormat: 'CycloneDX', specVersion: '1.5', metadata: { component: { name: 'Pump line S7-1500', supplier: { name: 'Demo Maskinbyggare AB' } } } });
    expect(r.body).not.toContain(tiaMachine);
    expect(r.body).not.toContain(tiaVersion);
    expect(r.body).not.toContain('d1a0c001'); // hardware ids from the export
  });

  it('exports a compliance pack per serial', async () => {
    expect((await app.inject({ url: `/api/machines/${classicMachine}/compliance-pack`, headers: { cookie: tech } })).statusCode).toBe(403);
    const r = await app.inject({ url: `/api/machines/${classicMachine}/compliance-pack`, headers: { cookie: admin } });
    expect(r.statusCode).toBe(200);
    const zip = unzipSync(new Uint8Array(r.rawPayload));
    const names = Object.keys(zip);
    expect(names).toEqual(expect.arrayContaining(['compliance.json', 'sbom.json', 'manifest.json', 'documents/index.json']));
    expect(names.some((n) => n.endsWith('Operating manual.pdf'))).toBe(true);
    expect(names.some((n) => n.includes('Wiring'))).toBe(false);
    const index = JSON.parse(new TextDecoder().decode(zip['documents/index.json']));
    expect(index[0].sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('creates machines in bulk from a template, all or nothing', async () => {
    const before = (await app.inject({ url: '/api/machines', headers: { cookie: admin } })).json().length;
    const dupInRows = await app.inject({
      method: 'POST',
      url: '/api/machines/bulk',
      headers: { cookie: admin },
      payload: { rows: [{ name: 'CL-1', serial: 'SN-100' }, { name: 'CL-1', serial: 'sn-100' }] },
    });
    expect(dupInRows.statusCode).toBe(409);
    const dupExisting = await app.inject({
      method: 'POST',
      url: '/api/machines/bulk',
      headers: { cookie: admin },
      payload: { rows: [{ name: 'CL-1', serial: 'SN-101' }, { name: 'CL-1', serial: 'SN-CLASSIC' }] },
    });
    expect(dupExisting.statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/api/machines/bulk', headers: { cookie: tech }, payload: { rows: [{ name: 'x', serial: 'y' }] } })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/machines', headers: { cookie: admin } })).json()).toHaveLength(before);

    const r = await app.inject({
      method: 'POST',
      url: '/api/machines/bulk',
      headers: { cookie: admin },
      payload: { template: classicMachine, rows: [{ name: 'CL-1', serial: 'SN-200', site: 'Plant A' }, { name: 'CL-1', serial: 'SN-201' }] },
    });
    expect(r.statusCode, r.body).toBe(201);
    const created = r.json() as { id: string; serial: string; publicSlug: string; documentCount: number }[];
    expect(created.map((m) => m.serial)).toEqual(['SN-200', 'SN-201']);
    expect(created[0]!.documentCount).toBe(1);
    const c = (await app.inject({ url: `/api/machines/${created[1]!.id}/compliance`, headers: { cookie: tech } })).json();
    expect(c.manufacturer).toBe('Demo Maskinbyggare AB');
    const templateDoc = (await app.inject({ url: `/api/machines/${classicMachine}/documents`, headers: { cookie: tech } })).json().find((d: { visibility: string }) => d.visibility === 'public');
    const page = (await app.inject({ url: `/api/public/m/${created[0]!.publicSlug}` })).json();
    expect(page.documents).toHaveLength(1);
    expect(page.documents[0].sha256).toBe(templateDoc.sha256);
    expect(page.documents[0].id).not.toBe(templateDoc.id);

    // Label sheet with each machine's public URL.
    const ids = [...created.map((m) => m.id), classicMachine];
    const labels = await app.inject({ url: `/api/labels?machineIds=${ids.join(',')}`, headers: { cookie: tech } });
    expect(labels.statusCode).toBe(200);
    expect(labels.headers['content-type']).toContain('image/svg+xml');
    const classicSlug = (await app.inject({ url: `/api/machines/${classicMachine}`, headers: { cookie: tech } })).json().publicSlug;
    for (const slug of [...created.map((m) => m.publicSlug), classicSlug]) expect(labels.body).toContain(`https://technician.example.test/m/${slug}`);
    expect(labels.body).toContain('>i</text>');
    expect((await app.inject({ url: `/api/labels?machineIds=${created[0]!.id},00000000-0000-4000-8000-000000000000`, headers: { cookie: tech } })).statusCode).toBe(404);
  });
});
