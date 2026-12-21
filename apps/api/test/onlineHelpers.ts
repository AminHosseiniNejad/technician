/** Shared helpers for the v0.8 protocol tests (copies of the R3 test helpers, which are private to r3.test.ts). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { expect } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { zipSync } from 'fflate';
import type { LiveValue } from '@tagzon/api-contract';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth.js';

export const FIXTURES = path.resolve(__dirname, '../../../fixtures');

export function zipFolder(dir: string): Buffer {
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

export function multipart(parts: { name: string; filename: string; data: Buffer | string; type?: string }[]) {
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

export function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(fn: () => T | undefined | false | null | Promise<T | undefined | false | null>, timeoutMs = 10_000, label = 'condition'): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await sleep(50);
  }
}

/** Minimal SSE client over fetch. */
export async function openStream(url: string, cookie: string) {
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

export interface Ctx {
  dataDir: string;
  db: Db;
  app: FastifyInstance;
  base: string;
  admin: string;
  tech: string;
  machineId: string;
}

export async function setup(prefix: string, appOpts: Parameters<typeof buildApp>[2] = {}): Promise<Ctx> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const config: Config = { ...loadConfig({}), dataDir };
  const db = await openDb({ dataDir, inMemory: true });
  await createUser(db, { username: 'admin', displayName: 'Admin', role: 'admin', password: 'admin-pass-123' });
  await createUser(db, { username: 'tech', displayName: 'Tech One', role: 'technician', password: 'tech-pass-123' });
  const app = await buildApp(config, db, { logger: false, licensing: 'unlimited', ...appOpts });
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

export async function teardown(c: Ctx | undefined) {
  if (!c) return;
  await c.app.close();
  await c.db.close();
  fs.rmSync(c.dataDir, { recursive: true, force: true });
}

