import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { unzipSync, zipSync } from 'fflate';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth.js';
import { canonicalJson } from '../src/audit.js';
import { sniffImage, stripJpegMetadata } from '../src/jpeg.js';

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

const SDF = [
  '"Start_PB                ","I       0.0","BOOL      ","Start button                                                                    "',
  '"Motor_Run               ","Q       4.0","BOOL      ","Motor running                                                                   "',
  '"Motor_FB                ","FB     10  ","FB     10 ","Motor control                                                                   "',
].join('\r\n');

/** `op` is the first instruction of FB10 network 1, so a second version can change it. */
const awl = (op: string) => `FUNCTION_BLOCK "Motor_FB"
TITLE =Motor control
VERSION : 0.1

VAR_INPUT
  Start : BOOL ;
END_VAR
BEGIN
NETWORK
TITLE =Run
      ${op}     "Start_PB";
      =     "Motor_Run";
END_FUNCTION_BLOCK

ORGANIZATION_BLOCK OB 1
TITLE =Main
VERSION : 0.1

VAR_TEMP
  Info : ARRAY  [0 .. 19 ] OF BYTE ;
END_VAR
BEGIN
NETWORK
TITLE =Call motor
      CALL "Motor_FB" , DB 10 (
           Start := "Start_PB");
END_ORGANIZATION_BLOCK
`;

/** A tiny hand-made JPEG: SOI, APP0/JFIF, APP1/Exif with a "GPS" marker string, DQT, SOS + data, EOI. */
function tinyJpeg(): Buffer {
  const seg = (marker: number, payload: Buffer) => Buffer.concat([Buffer.from([0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from([...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0])),
    seg(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), Buffer.from('GPS 59.3293N 18.0686E secret-location')])),
    seg(0xed, Buffer.from('Photoshop 3.0\0 IPTC author')),
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56]),
    Buffer.from([0xff, 0xd9]),
  ]);
}

describe('jpeg + canonical JSON', () => {
  it('strips APP1..APP15 and keeps APP0, tables and scan data', () => {
    const src = tinyJpeg();
    const out = Buffer.from(stripJpegMetadata(src));
    expect(out.includes('secret-location')).toBe(false);
    expect(out.includes('IPTC')).toBe(false);
    expect(out.includes('JFIF')).toBe(true);
    expect(out.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(out.subarray(-7)).toEqual(Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9]));
    expect(sniffImage(out)).toBe('image/jpeg');
    expect(sniffImage(Buffer.from('<svg></svg>'))).toBeUndefined();
    expect(() => stripJpegMetadata(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]))).toThrow();
  });

  it('sorts keys and drops whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null }, u: undefined })).toBe('{"a":{"c":null,"d":[1,{"y":2,"z":1}]},"b":1}');
  });
});

describe('R0 API', () => {
  let app: FastifyInstance;
  let db: Db;
  let dataDir: string;
  let admin = '';
  let tech = '';
  let machineId = '';
  let v1 = '';
  let v2 = '';

  async function loginAs(username: string, password: string): Promise<string> {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    expect(r.statusCode, r.body).toBe(200);
    return `tsid=${r.cookies.find((x) => x.name === 'tsid')!.value}`;
  }

  async function uploadVersion(op: string, label: string): Promise<string> {
    const zip = Buffer.from(zipSync({ 'P/Symbols.sdf': Buffer.from(SDF, 'latin1'), 'P/Sources/Program.awl': Buffer.from(awl(op), 'latin1') }));
    const form = multipart([
      { name: 'label', value: label },
      { name: 'files', filename: 'export.zip', data: zip, type: 'application/zip' },
    ]);
    const r = await app.inject({ method: 'POST', url: `/api/machines/${machineId}/versions`, headers: { cookie: admin, ...form.headers }, payload: form.payload });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id;
  }

  const put = (cookie: string, id: string, payload: object) => app.inject({ method: 'PUT', url: `/api/logbook/entries/${id}`, headers: { cookie }, payload });

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tagzon-r0-'));
    const config = { ...loadConfig({}), dataDir };
    db = await openDb({ dataDir, inMemory: true });
    await createUser(db, { username: 'admin', displayName: 'Admin', role: 'admin', password: 'admin-pass-123' });
    await createUser(db, { username: 'tech', displayName: 'Tech One', role: 'technician', password: 'tech-pass-123' });
    app = await buildApp(config, db, { logger: false, licensing: 'unlimited' });
    admin = await loginAs('admin', 'admin-pass-123');
    tech = await loginAs('tech', 'tech-pass-123');
    const m = await app.inject({ method: 'POST', url: '/api/machines', headers: { cookie: admin }, payload: { name: 'Press 4' } });
    machineId = m.json().id;
    v1 = await uploadVersion('A', 'v1');
  });

  afterAll(async () => {
    await app.close();
    await db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------ users

  it('manages users as admin only; disabled users cannot log in and lose their sessions', async () => {
    expect((await app.inject({ url: '/api/users', headers: { cookie: tech } })).statusCode).toBe(403);
    const bad = await app.inject({ method: 'POST', url: '/api/users', headers: { cookie: admin }, payload: { username: 'x', displayName: 'X', role: 'technician', password: 'short' } });
    expect(bad.statusCode).toBe(400);
    const r = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: { cookie: admin },
      payload: { username: 'nina', displayName: 'Nina N', role: 'technician', password: 'nina-pass-123', locale: 'en' },
    });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toMatchObject({ username: 'nina', disabled: false, locale: 'en' });
    expect(r.json()).not.toHaveProperty('password_hash');
    const dup = await app.inject({ method: 'POST', url: '/api/users', headers: { cookie: admin }, payload: { username: 'NINA', displayName: 'N', role: 'technician', password: 'nina-pass-123' } });
    expect(dup.statusCode).toBe(409);

    const nina = await loginAs('nina', 'nina-pass-123');
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie: nina } })).statusCode).toBe(200);

    const off = await app.inject({ method: 'PATCH', url: `/api/users/${r.json().id}`, headers: { cookie: admin }, payload: { disabled: true } });
    expect(off.json().disabled).toBe(true);
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie: nina } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'nina', password: 'nina-pass-123' } })).statusCode).toBe(401);

    const list = (await app.inject({ url: '/api/users', headers: { cookie: admin } })).json();
    expect(list.map((u: { username: string }) => u.username)).toEqual(['admin', 'nina', 'tech']);
  });

  it('keeps at least one enabled admin', async () => {
    const adminId = (await app.inject({ url: '/api/auth/me', headers: { cookie: admin } })).json().id;
    const r = await app.inject({ method: 'PATCH', url: `/api/users/${adminId}`, headers: { cookie: admin }, payload: { disabled: true } });
    expect(r.statusCode).toBe(409);
    const demote = await app.inject({ method: 'PATCH', url: `/api/users/${adminId}`, headers: { cookie: admin }, payload: { role: 'technician' } });
    expect(demote.statusCode).toBe(409);
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie: admin } })).json().role).toBe('admin');
  });

  it('lets users change their own locale and password', async () => {
    const wrong = await app.inject({ method: 'PATCH', url: '/api/auth/me', headers: { cookie: tech }, payload: { password: 'new-tech-pass', currentPassword: 'nope' } });
    expect(wrong.statusCode).toBe(403);
    const ok = await app.inject({ method: 'PATCH', url: '/api/auth/me', headers: { cookie: tech }, payload: { locale: 'en', password: 'new-tech-pass', currentPassword: 'tech-pass-123' } });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ username: 'tech', locale: 'en' });
    expect((await app.inject({ url: '/api/auth/me', headers: { cookie: tech } })).statusCode).toBe(200);
    tech = await loginAs('tech', 'new-tech-pass');
  });

  // ------------------------------------------------------------ logbook

  const faultId = randomUUID();
  const handoverId = randomUUID();

  it('creates, updates and re-syncs logbook entries idempotently', async () => {
    const body = {
      machineId,
      type: 'fault',
      title: 'Motor does not start',
      body: 'Start button pressed, nothing happens.',
      occurredAt: '2026-12-01T06:30:00.000Z',
      downtimeMinutes: 25,
      safety: false,
      versionId: v1,
      links: [{ kind: 'network', ref: 'FB10#1', label: 'FB10 Motor_FB · NW 1', versionId: v1 }],
    };
    const created = await put(tech, faultId, body);
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json()).toMatchObject({ id: faultId, revision: 1, status: 'open', authorName: 'Tech One', updatedByName: 'Tech One', changedSince: [], acknowledgements: [] });
    expect(created.json().conflict).toBeUndefined();

    // Offline client syncs the same create again: stored once.
    const again = await put(tech, faultId, body);
    expect(again.statusCode).toBe(200);
    expect(again.json().revision).toBe(1);

    const upd = await put(admin, faultId, { ...body, status: 'closed', body: 'Contactor K3 replaced.', baseRevision: 1 });
    expect(upd.statusCode).toBe(200);
    expect(upd.json()).toMatchObject({ revision: 2, status: 'closed', updatedByName: 'Admin', authorName: 'Tech One' });
    expect(upd.json().conflict).toBeUndefined();

    // Retry of the same update (response lost): no new revision.
    const retry = await put(admin, faultId, { ...body, status: 'closed', body: 'Contactor K3 replaced.', baseRevision: 1 });
    expect(retry.json()).toMatchObject({ revision: 2 });

    // Parallel edit from the old base: stored, flagged.
    const parallel = await put(tech, faultId, { ...body, body: 'Checked fuse F2 as well.', baseRevision: 1 });
    expect(parallel.statusCode).toBe(200);
    expect(parallel.json()).toMatchObject({ revision: 3, conflict: true, body: 'Checked fuse F2 as well.' });

    const future = await put(tech, faultId, { ...body, title: 'x', baseRevision: 9 });
    expect(future.statusCode).toBe(400);
    const moved = await put(tech, faultId, { ...body, machineId: randomUUID(), baseRevision: 3 });
    expect(moved.statusCode).toBe(404);
    expect((await put(tech, randomUUID(), { ...body, type: 'bogus' })).statusCode).toBe(400);
  });

  it('lists revisions oldest first and never deletes', async () => {
    const r = await app.inject({ url: `/api/logbook/entries/${faultId}/revisions`, headers: { cookie: tech } });
    const revs = r.json();
    expect(revs.map((x: { revision: number }) => x.revision)).toEqual([1, 2, 3]);
    expect(revs.map((x: { conflict: boolean }) => x.conflict)).toEqual([false, false, true]);
    expect(revs[0]).toMatchObject({ authorName: 'Tech One', body: 'Start button pressed, nothing happens.' });
    expect((await app.inject({ method: 'DELETE', url: `/api/logbook/entries/${faultId}`, headers: { cookie: admin } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/machines/${machineId}`, headers: { cookie: admin } })).statusCode).toBe(409);
  });

  it('filters the machine logbook and the open list', async () => {
    const h = await put(tech, handoverId, { machineId, type: 'handover', title: 'Night shift handover', body: 'Press 4 running, watch K3.', occurredAt: '2026-12-02T06:00:00.000Z' });
    expect(h.statusCode).toBe(201);
    const all = (await app.inject({ url: `/api/machines/${machineId}/logbook`, headers: { cookie: tech } })).json();
    expect(all.map((e: { id: string }) => e.id)).toEqual([handoverId, faultId]);
    const faults = (await app.inject({ url: `/api/machines/${machineId}/logbook?type=fault`, headers: { cookie: tech } })).json();
    expect(faults).toHaveLength(1);
    const q = (await app.inject({ url: `/api/machines/${machineId}/logbook?q=fuse`, headers: { cookie: tech } })).json();
    expect(q.map((e: { id: string }) => e.id)).toEqual([faultId]);
    const linked = (await app.inject({ url: `/api/machines/${machineId}/logbook?linked=${encodeURIComponent('FB10#1')}`, headers: { cookie: tech } })).json();
    expect(linked.map((e: { id: string }) => e.id)).toEqual([faultId]);
    // A block filter also finds network links in that block, but not other blocks with the same prefix.
    const byBlock = (await app.inject({ url: `/api/machines/${machineId}/logbook?linked=FB10`, headers: { cookie: tech } })).json();
    expect(byBlock.map((e: { id: string }) => e.id)).toEqual([faultId]);
    const prefix = (await app.inject({ url: `/api/machines/${machineId}/logbook?linked=FB1`, headers: { cookie: tech } })).json();
    expect(prefix).toEqual([]);
    const before = (await app.inject({ url: `/api/machines/${machineId}/logbook?before=2026-12-02T00:00:00Z`, headers: { cookie: tech } })).json();
    expect(before.map((e: { id: string }) => e.id)).toEqual([faultId]);
    const open = (await app.inject({ url: '/api/logbook/open', headers: { cookie: tech } })).json();
    expect(open.map((e: { id: string }) => e.id)).toEqual([handoverId]);
  });

  it('acknowledges handover entries only', async () => {
    const r = await app.inject({ method: 'POST', url: `/api/logbook/entries/${handoverId}/acknowledge`, headers: { cookie: admin } });
    expect(r.statusCode, r.body).toBe(200);
    await app.inject({ method: 'POST', url: `/api/logbook/entries/${handoverId}/acknowledge`, headers: { cookie: admin } });
    expect(r.json().acknowledgements).toEqual([{ userId: expect.any(String), userName: 'Admin', at: expect.any(String) }]);
    const again = (await app.inject({ url: `/api/logbook/entries/${handoverId}`, headers: { cookie: tech } })).json();
    expect(again.acknowledgements).toHaveLength(1);
    expect((await app.inject({ method: 'POST', url: `/api/logbook/entries/${faultId}/acknowledge`, headers: { cookie: admin } })).statusCode).toBe(409);
  });

  let photoId = '';

  it('stores photos without EXIF and rejects non-images by content', async () => {
    const form = multipart([{ name: 'file', filename: 'IMG_0001.JPG', data: tinyJpeg(), type: 'image/jpeg' }]);
    const r = await app.inject({ method: 'POST', url: `/api/logbook/entries/${faultId}/photos`, headers: { cookie: tech, ...form.headers }, payload: form.payload });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toMatchObject({ fileName: 'IMG_0001.jpg', contentType: 'image/jpeg' });
    photoId = r.json().id;
    const img = await app.inject({ url: `/api/logbook/photos/${photoId}`, headers: { cookie: tech } });
    expect(img.headers['content-type']).toBe('image/jpeg');
    expect(img.rawPayload.includes('secret-location')).toBe(false);
    expect(img.rawPayload.includes('JFIF')).toBe(true);
    expect(img.rawPayload.length).toBe(r.json().bytes);

    const fake = multipart([{ name: 'file', filename: 'evil.jpg', data: '<svg onload=alert(1)>', type: 'image/jpeg' }]);
    const bad = await app.inject({ method: 'POST', url: `/api/logbook/entries/${faultId}/photos`, headers: { cookie: tech, ...fake.headers }, payload: fake.payload });
    expect(bad.statusCode).toBe(415);

    const entry = (await app.inject({ url: `/api/logbook/entries/${faultId}`, headers: { cookie: tech } })).json();
    expect(entry.photos.map((p: { id: string }) => p.id)).toEqual([photoId]);
  });

  it('reports linked blocks changed in a later version, and counts links per block', async () => {
    v2 = await uploadVersion('AN', 'v2');
    // A block link to OB1 (unchanged) on a second entry.
    const fixId = randomUUID();
    await put(tech, fixId, {
      machineId,
      type: 'fix',
      title: 'OB1 checked',
      versionId: v1,
      links: [
        { kind: 'block', ref: 'OB1', label: 'OB1 Main', versionId: v1 },
        { kind: 'block', ref: 'FB10', label: 'FB10', versionId: v2 },
        { kind: 'tag', ref: 'tag:Start_PB', label: 'Start_PB' },
      ],
    });
    const fault = (await app.inject({ url: `/api/logbook/entries/${faultId}`, headers: { cookie: tech } })).json();
    expect(fault.changedSince).toEqual(['FB10']);
    const fix = (await app.inject({ url: `/api/logbook/entries/${fixId}`, headers: { cookie: tech } })).json();
    expect(fix.changedSince).toEqual([]);

    const counts = (await app.inject({ url: `/api/versions/${v2}/logbook-links`, headers: { cookie: tech } })).json();
    expect(counts).toEqual({ FB10: 2, OB1: 1 });
    expect((await app.inject({ url: `/api/versions/${v1}/logbook-links`, headers: { cookie: tech } })).json()).toEqual(counts);
  });

  // ------------------------------------------------------------ audit + export

  it('audits every change in a hash chain and detects tampering', async () => {
    expect((await app.inject({ url: '/api/audit', headers: { cookie: tech } })).statusCode).toBe(403);
    const events = (await app.inject({ url: '/api/audit?limit=1000', headers: { cookie: admin } })).json();
    const actions = new Set(events.map((e: { action: string }) => e.action));
    for (const a of ['auth.login', 'auth.login-failed', 'user.create', 'user.update', 'user.update-self', 'machine.create', 'version.upload', 'logbook.save', 'logbook.photo', 'logbook.acknowledge']) {
      expect(actions, a).toContain(a);
    }
    expect(JSON.stringify(events)).not.toContain('nina-pass-123');
    expect(events[0].seq).toBeGreaterThan(events[1].seq);
    expect(events[0].prevHash).toBe(events[1].hash);
    const page = (await app.inject({ url: `/api/audit?limit=2&before=${events[0].seq}`, headers: { cookie: admin } })).json();
    expect(page.map((e: { seq: number }) => e.seq)).toEqual([events[1].seq, events[2].seq]);

    const ok = (await app.inject({ url: '/api/audit/verify', headers: { cookie: admin } })).json();
    expect(ok).toMatchObject({ ok: true, events: events.length, lastHash: events[0].hash });

    await db.query("UPDATE audit_events SET summary = 'nothing happened' WHERE seq = 3");
    const broken = (await app.inject({ url: '/api/audit/verify', headers: { cookie: admin } })).json();
    expect(broken).toMatchObject({ ok: false, brokenAt: 3 });
  });

  it('exports everything as a zip with a verifiable manifest', async () => {
    expect((await app.inject({ url: '/api/export', headers: { cookie: tech } })).statusCode).toBe(403);
    const r = await app.inject({ url: '/api/export', headers: { cookie: admin } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('application/zip');
    const files = unzipSync(new Uint8Array(r.rawPayload));
    const names = Object.keys(files);
    for (const n of ['machines.json', 'users.json', `versions/${v1}.json`, `versions/${v2}.json`, 'documents/index.json', 'logbook.json', 'audit.json', 'manifest.json', `photos/${photoId}.jpg`]) {
      expect(names, n).toContain(n);
    }
    const manifest = JSON.parse(Buffer.from(files['manifest.json']!).toString());
    expect(manifest.counts).toMatchObject({ machines: 1, users: 3, versions: 2, logbookEntries: 3, photos: 1 });
    expect(manifest.files.map((f: { path: string }) => f.path).sort()).toEqual(names.filter((n) => n !== 'manifest.json').sort());
    for (const f of manifest.files) expect(createHash('sha256').update(files[f.path]!).digest('hex'), f.path).toBe(f.sha256);

    const users = Buffer.from(files['users.json']!).toString();
    expect(users).not.toMatch(/password|scrypt/);
    const logbook = JSON.parse(Buffer.from(files['logbook.json']!).toString());
    expect(logbook.find((e: { id: string }) => e.id === faultId).revisions).toHaveLength(3);
    const audit = JSON.parse(Buffer.from(files['audit.json']!).toString());
    expect(audit.at(-1).action).toBe('export.create');
  });
});
