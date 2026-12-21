import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';

/** Serving the built web app: deep links get the app, missing files get a 404, rebuilt files are found. */
describe('web app hosting', () => {
  let app: FastifyInstance;
  let db: Db;
  let dist: string;

  beforeAll(async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tech-static-'));
    dist = path.join(dataDir, 'dist');
    fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><script type="module" src="/assets/index-old.js"></script>');
    fs.writeFileSync(path.join(dist, 'assets', 'index-old.js'), 'console.log("old")');
    const config: Config = { ...loadConfig({}), dataDir, webDist: dist };
    db = await openDb({ dataDir, inMemory: true });
    app = await buildApp(config, db, { logger: false, licensing: 'unlimited' });
  });
  afterAll(async () => {
    await app.close();
    await db.close();
  });

  it('serves index.html for deep links', async () => {
    const r = await app.inject({ url: '/machines/abc/versions/def/blocks/OB1' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/html');
  });

  it('answers a missing script or asset with 404, not with the app page', async () => {
    for (const url of ['/assets/index-missing.js', '/assets/x.css', '/favicon-none.png']) {
      const r = await app.inject({ url });
      expect(r.statusCode, url).toBe(404);
      expect(r.headers['content-type'], url).not.toContain('text/html');
    }
  });

  it('never answers an unknown API path with the app page', async () => {
    const r = await app.inject({ url: '/api/nope' });
    expect([401, 404]).toContain(r.statusCode); // login is checked before routing
    expect(r.headers['content-type']).toContain('application/json');
  });

  it('serves files added after start (a rebuild without restart)', async () => {
    fs.writeFileSync(path.join(dist, 'assets', 'index-new.js'), 'console.log("new")');
    const r = await app.inject({ url: '/assets/index-new.js' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('javascript');
  });
});
