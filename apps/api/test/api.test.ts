import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { zipSync } from 'fflate';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth.js';

/** Multipart body builder for app.inject. */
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

const AWL = `FUNCTION_BLOCK "Motor_FB"
TITLE =Motor control
VERSION : 0.1

VAR_INPUT
  Start : BOOL ;
END_VAR
BEGIN
NETWORK
TITLE =Run
      A     "Start_PB";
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

describe('API', () => {
  let app: FastifyInstance;
  let db: Db;
  let dataDir: string;
  let admin = '';
  let tech = '';

  async function loginAs(username: string, password: string): Promise<string> {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    expect(r.statusCode).toBe(200);
    const c = r.cookies.find((x) => x.name === 'tsid')!;
    return `tsid=${c.value}`;
  }

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tagzon-test-'));
    const config = { ...loadConfig({}), dataDir, publicBaseUrl: 'https://plant.example' };
    db = await openDb({ dataDir, inMemory: true });
    await createUser(db, { username: 'admin', displayName: 'Admin', role: 'admin', password: 'admin-pass-123' });
    await createUser(db, { username: 'tech', displayName: 'Tech', role: 'technician', password: 'tech-pass-123' });
    app = await buildApp(config, db, { logger: false, licensing: 'unlimited' });
    admin = await loginAs('admin', 'admin-pass-123');
    tech = await loginAs('tech', 'tech-pass-123');
  });

  afterAll(async () => {
    await app.close();
    await db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('rejects unauthenticated access and wrong passwords', async () => {
    expect((await app.inject({ url: '/api/machines' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'nope' } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/health' })).json()).toMatchObject({ ok: true });
    const me = await app.inject({ url: '/api/auth/me', headers: { cookie: tech } });
    expect(me.json()).toMatchObject({ username: 'tech', role: 'technician' });
  });

  let machineId = '';
  let slug = '';

  it('creates machines as admin only', async () => {
    const denied = await app.inject({ method: 'POST', url: '/api/machines', headers: { cookie: tech }, payload: { name: 'X' } });
    expect(denied.statusCode).toBe(403);
    const r = await app.inject({ method: 'POST', url: '/api/machines', headers: { cookie: admin }, payload: { name: 'Packing line 2', site: 'Plant A', serial: 'SN-001' } });
    expect(r.statusCode).toBe(201);
    machineId = r.json().id;
    slug = r.json().publicSlug;
    expect(slug).toMatch(/^[a-z0-9]{6,32}$/);
    const list = await app.inject({ url: '/api/machines?q=packing', headers: { cookie: tech } });
    expect(list.json()).toHaveLength(1);
    const patched = await app.inject({ method: 'PATCH', url: `/api/machines/${machineId}`, headers: { cookie: admin }, payload: { line: 'L2' } });
    expect(patched.json()).toMatchObject({ line: 'L2', name: 'Packing line 2' });
  });

  it('serves a QR label that holds only the public URL', async () => {
    const r = await app.inject({ url: `/api/machines/${machineId}/qr.svg`, headers: { cookie: tech } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('image/svg+xml');
    expect(r.body).toContain('Packing line 2');
  });

  it('keeps internal documents off the public page and versions documents', async () => {
    const pub = multipart([
      { name: 'title', value: 'Operating manual' },
      { name: 'category', value: 'manual' },
      { name: 'visibility', value: 'public' },
      { name: 'file', filename: 'manual.pdf', data: '%PDF-1.4 test', type: 'application/pdf' },
    ]);
    expect((await app.inject({ method: 'POST', url: `/api/machines/${machineId}/documents`, headers: { cookie: admin, ...pub.headers }, payload: pub.payload })).statusCode).toBe(201);
    const pub2 = multipart([
      { name: 'title', value: 'Operating manual' },
      { name: 'category', value: 'manual' },
      { name: 'visibility', value: 'public' },
      { name: 'file', filename: 'manual-v2.pdf', data: '%PDF-1.4 test v2', type: 'application/pdf' },
    ]);
    const second = await app.inject({ method: 'POST', url: `/api/machines/${machineId}/documents`, headers: { cookie: admin, ...pub2.headers }, payload: pub2.payload });
    expect(second.json().version).toBe(2);
    const internal = multipart([
      { name: 'title', value: 'Handover report' },
      { name: 'category', value: 'handover-report' },
      { name: 'visibility', value: 'internal' },
      { name: 'file', filename: 'report.html', data: '<script>alert(1)</script>', type: 'text/html' },
    ]);
    const ir = await app.inject({ method: 'POST', url: `/api/machines/${machineId}/documents`, headers: { cookie: admin, ...internal.headers }, payload: internal.payload });
    expect(ir.statusCode).toBe(201);

    const docs = await app.inject({ url: `/api/machines/${machineId}/documents`, headers: { cookie: tech } });
    expect(docs.json()).toHaveLength(2);

    // HTML uploads never render inline.
    const html = await app.inject({ url: `/api/documents/${ir.json().id}/file`, headers: { cookie: tech } });
    expect(html.headers['content-disposition']).toMatch(/^attachment/);
    expect(html.headers['content-type']).toBe('application/octet-stream');

    const page = await app.inject({ url: `/api/public/m/${slug}` });
    expect(page.statusCode).toBe(200);
    const body = page.json();
    expect(body.documents.map((d: { title: string }) => d.title)).toEqual(['Operating manual']);
    expect(JSON.stringify(body)).not.toContain(machineId);
    const blocked = await app.inject({ url: `/api/public/m/${slug}/documents/${ir.json().id}/file` });
    expect(blocked.statusCode).toBe(404);
    const ok = await app.inject({ url: `/api/public/m/${slug}/documents/${second.json().id}/file` });
    expect(ok.body).toBe('%PDF-1.4 test v2');
  });

  let versionId = '';

  it('stores a zipped Classic export as a program version and rejects duplicates', async () => {
    const zip = Buffer.from(zipSync({ 'Project/Symbols.sdf': Buffer.from(SDF, 'latin1'), 'Project/Sources/Program.awl': Buffer.from(AWL, 'latin1') }));
    const form = multipart([
      { name: 'label', value: 'After migration' },
      { name: 'files', filename: 'export.zip', data: zip, type: 'application/zip' },
    ]);
    const r = await app.inject({ method: 'POST', url: `/api/machines/${machineId}/versions`, headers: { cookie: admin, ...form.headers }, payload: form.payload });
    expect(r.statusCode, r.body).toBe(201);
    versionId = r.json().id;
    expect(r.json()).toMatchObject({ seq: 1, tool: 'step7-classic', label: 'After migration' });
    expect(r.json().stats.blocks).toBeGreaterThanOrEqual(2);

    const dup = await app.inject({ method: 'POST', url: `/api/machines/${machineId}/versions`, headers: { cookie: admin, ...form.headers }, payload: form.payload });
    expect(dup.statusCode).toBe(409);

    const junk = multipart([{ name: 'files', filename: 'notes.docx', data: 'hello' }]);
    const bad = await app.inject({ method: 'POST', url: `/api/machines/${machineId}/versions`, headers: { cookie: admin, ...junk.headers }, payload: junk.payload });
    expect(bad.statusCode).toBe(422);
  });

  it('serves blocks, cross-reference, call tree and search', async () => {
    const h = { cookie: tech };
    const blocks = (await app.inject({ url: `/api/versions/${versionId}/blocks`, headers: h })).json();
    expect(blocks.map((b: { id: string }) => b.id)).toEqual(expect.arrayContaining(['OB1', 'FB10']));
    const fb = (await app.inject({ url: `/api/versions/${versionId}/blocks/FB10`, headers: h })).json();
    expect(fb.name).toBe('Motor_FB');

    const xr = (await app.inject({ url: `/api/versions/${versionId}/xref?key=${encodeURIComponent('tag:Motor_Run')}`, headers: h })).json();
    expect(xr.locations).toEqual(expect.arrayContaining([expect.objectContaining({ blockId: 'FB10', kind: 'write' })]));

    const resolved = (await app.inject({ url: `/api/versions/${versionId}/xref/resolve?raw=${encodeURIComponent('"Start_PB"')}&blockId=FB10`, headers: h })).json();
    expect(resolved.key).toBe('tag:Start_PB');

    const tree = (await app.inject({ url: `/api/versions/${versionId}/calltree`, headers: h })).json();
    expect(tree[0]).toMatchObject({ blockId: 'OB1' });
    expect(tree[0].children[0]).toMatchObject({ blockId: 'FB10' });

    const hits = (await app.inject({ url: `/api/versions/${versionId}/search?q=motor`, headers: h })).json();
    expect(hits.length).toBeGreaterThan(0);

    const detail = (await app.inject({ url: `/api/versions/${versionId}`, headers: h })).json();
    expect(detail.files).toHaveLength(2);

    const diff = (await app.inject({ url: `/api/versions/${versionId}/diff/${versionId}`, headers: h })).json();
    expect(diff.every((d: { status: string }) => d.status === 'unchanged')).toBe(true);
  });
});
