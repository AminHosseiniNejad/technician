/**
 * v0.18 licences: the signed file format, what a licence means over time, the route guard (free tier, features,
 * machine count, covered machines, expiry) and the admin routes.
 */
import { generateKeyPairSync, createPublicKey } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LicencePayload, LicenceStatus } from '@tagzon/api-contract';
import { rawPublicKeyB64, signLicence, verifyLicence } from '../src/licence/format.js';
import { evaluate, featureOfRoute, Licensing } from '../src/licence/licensing.js';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

const { privateKey } = generateKeyPairSync('ed25519');
const KEY = rawPublicKeyB64(createPublicKey(privateKey));
const other = generateKeyPairSync('ed25519').privateKey;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

const payload = (over: Partial<LicencePayload> = {}): LicencePayload => ({
  id: 'ORDER-1',
  type: 'subscription',
  customer: 'Test Sawmill AB',
  machines: 2,
  features: ['logbook', 'live'],
  issuedAt: iso(Date.now()),
  expiresAt: iso(Date.now() + 365 * DAY),
  ...over,
});
const fileOf = (p: LicencePayload, key = privateKey) => JSON.stringify(signLicence(p, key));

describe('licence file format', () => {
  it('verifies what was signed with a trusted key', () => {
    const p = payload();
    expect(verifyLicence(fileOf(p), [KEY])).toEqual(p);
  });

  it('refuses a changed payload, an unknown key and junk', () => {
    const f = signLicence(payload(), privateKey);
    const tampered = JSON.stringify({ ...f, payload: f.payload.replace('"machines":2', '"machines":200') });
    expect(() => verifyLicence(tampered, [KEY])).toThrow(/signature is not valid/);
    expect(() => verifyLicence(fileOf(payload(), other), [KEY])).toThrow(/key this version does not know/);
    expect(() => verifyLicence('hello', [KEY])).toThrow(/not a licence file/);
    expect(() => signLicence(payload({ features: ['teleport' as never] }), privateKey)).toThrow(/features/);
    expect(() => signLicence(payload({ machines: 0 }), privateKey)).toThrow(/machines/);
  });
});

describe('what a licence means over time', () => {
  const now = Date.parse('2027-06-01T12:00:00Z');
  it('free, active, grace, expired and pending', () => {
    expect(evaluate(undefined, now)).toMatchObject({ state: 'free', limit: 1, features: [] });
    expect(evaluate(payload({ expiresAt: undefined }), now)).toMatchObject({ state: 'active', limit: 2 });
    expect(evaluate(payload({ expiresAt: iso(now + 10 * DAY) }), now)).toMatchObject({ state: 'active', daysLeft: 10 });
    expect(evaluate(payload({ expiresAt: iso(now - 3 * DAY) }), now)).toMatchObject({ state: 'grace', features: ['logbook', 'live'] });
    const expired = evaluate(payload({ expiresAt: iso(now - 20 * DAY) }), now);
    expect(expired).toMatchObject({ state: 'expired', features: [], readable: ['logbook', 'live'] });
    expect(evaluate(payload({ expiresAt: iso(now - 3 * DAY), graceDays: 0 }), now).state).toBe('expired');
    expect(evaluate(payload({ validFrom: iso(now + DAY) }), now)).toMatchObject({ state: 'pending', limit: 1 });
    expect(evaluate(payload({ machines: null }), now).limit).toBeNull();
  });

  it('maps routes to features (core when none)', () => {
    expect(featureOfRoute('/api/machines/:id/logbook')).toBe('logbook');
    expect(featureOfRoute('/api/loop-checks/:id')).toBe('logbook');
    expect(featureOfRoute('/api/machines/:machineId/trends')).toBe('live');
    expect(featureOfRoute('/api/gateway/sync')).toBe('live');
    expect(featureOfRoute('/api/machines/:machineId/archive/data')).toBe('live');
    expect(featureOfRoute('/api/write/challenge')).toBe('write');
    expect(featureOfRoute('/api/assistant/ask')).toBe('ai');
    expect(featureOfRoute('/api/assistant/status')).toBeUndefined();
    expect(featureOfRoute('/api/alarm-datasets/:id')).toBe('alarms');
    expect(featureOfRoute('/api/lifecycle')).toBe('lifecycle');
    for (const core of ['/api/machines', '/api/versions/:vid/xref', '/api/versions/:vid/io', '/api/labels', '/api/machines/:id/export.zip', '/api/machines/:machineId/tia-export-kit'])
      expect(featureOfRoute(core), core).toBeUndefined();
  });
});

describe('licensing in the API', () => {
  let c: Ctx;
  beforeAll(async () => {
    c = await setup('tech-licence-', { licensing: 'enforce', licenceKeys: [KEY] });
  }, 60_000);
  afterAll(async () => teardown(c));

  const as = (cookie: string) => ({
    get: (url: string) => c.app.inject({ method: 'GET', url, headers: { cookie } }),
    send: (method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => c.app.inject({ method, url, headers: { cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) }),
  });
  const status = async () => (await as(c.admin).get('/api/licence')).json() as LicenceStatus;
  const install = (p: LicencePayload) => as(c.admin).send('PUT', '/api/licence', { file: fileOf(p) });

  it('runs as the free tier without a licence: one machine, core only', async () => {
    const s = await status();
    expect(s).toMatchObject({ state: 'free', features: [], machines: { limit: 1, active: 1, covered: [c.machineId] } });
    expect(s.installationId).toMatch(/^[0-9a-f-]{36}$/);
    const second = await as(c.admin).send('POST', '/api/machines', { name: 'Second' });
    expect(second.statusCode).toBe(403);
    expect(second.json()).toMatchObject({ error: 'licence', message: expect.stringMatching(/free tier covers one machine/) });
    expect((await as(c.tech).get(`/api/machines/${c.machineId}/logbook`)).json()).toMatchObject({ error: 'licence', message: expect.stringMatching(/Logbook.*not in your licence/) });
    expect((await as(c.tech).get(`/api/machines/${c.machineId}/online`)).statusCode).toBe(403);
    // core works
    const versions = await as(c.tech).get(`/api/machines/${c.machineId}/versions`);
    expect(versions.statusCode).toBe(200);
    expect((await as(c.tech).get(`/api/versions/${versions.json()[0].id}/blocks`)).statusCode).toBe(200);
    expect((await as(c.tech).get(`/api/versions/${versions.json()[0].id}/io`)).statusCode).toBe(200);
    expect((await as(c.tech).get('/api/assistant/status')).statusCode).toBe(200);
  });

  it('only admins install a licence, and only a valid one for this installation', async () => {
    expect((await as(c.tech).send('PUT', '/api/licence', { file: fileOf(payload()) })).statusCode).toBe(403);
    const forged = await as(c.admin).send('PUT', '/api/licence', { file: fileOf(payload(), other) });
    expect(forged.statusCode).toBe(400);
    expect(forged.json().message).toMatch(/key this version does not know/);
    const elsewhere = await install(payload({ installationId: '00000000-0000-4000-8000-000000000000' }));
    expect(elsewhere.statusCode).toBe(400);
    expect(elsewhere.json().message).toMatch(/for installation 0{8}/);
    expect((await status()).state).toBe('free');
  });

  it('a licence adds machines and features, and is audited', async () => {
    const r = await install(payload({ installationId: (await status()).installationId }));
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ state: 'active', features: ['logbook', 'live'], machines: { limit: 2 }, installedByName: 'Admin' });
    expect((await as(c.tech).get(`/api/machines/${c.machineId}/logbook`)).statusCode).toBe(200);
    expect((await as(c.tech).get(`/api/machines/${c.machineId}/alarm-datasets`)).json()).toMatchObject({ error: 'licence' });
    const second = await as(c.admin).send('POST', '/api/machines', { name: 'Second' });
    expect(second.statusCode).toBe(201);
    expect((await status()).machines).toMatchObject({ active: 2, covered: expect.arrayContaining([c.machineId, second.json().id]) });
    const third = await as(c.admin).send('POST', '/api/machines', { name: 'Third' });
    expect(third.json()).toMatchObject({ error: 'licence', message: expect.stringMatching(/covers 2 machines/) });
    const audit = (await as(c.admin).get('/api/audit?action=licence.install')).json();
    expect(JSON.stringify(audit)).toMatch(/licence\.install/);
  });

  it('a smaller licence keeps the oldest machines; the admin chooses which are covered', async () => {
    await install(payload({ id: 'ORDER-2', machines: 1 }));
    const s = await status();
    const secondId = (await as(c.admin).get('/api/machines')).json().find((m: { name: string }) => m.name === 'Second').id as string;
    expect(s.machines).toEqual({ limit: 1, active: 2, covered: [c.machineId] });
    expect(s.warnings).toContain('uncovered');
    // the uncovered machine is readable but read-only and has no licensed features
    expect((await as(c.tech).get(`/api/machines/${secondId}`)).statusCode).toBe(200);
    expect((await as(c.tech).get(`/api/machines/${secondId}/logbook`)).json()).toMatchObject({ error: 'licence', message: expect.stringMatching(/"Second" is not covered/) });
    const trend = await as(c.admin).send('POST', `/api/machines/${secondId}/trends`, { name: 'x', keys: [] });
    expect(trend.json()).toMatchObject({ error: 'licence' });
    // swap
    expect((await as(c.admin).send('PUT', '/api/licence/seats', { machineIds: [c.machineId, secondId] })).statusCode).toBe(400);
    const swapped = await as(c.admin).send('PUT', '/api/licence/seats', { machineIds: [secondId] });
    expect(swapped.json().machines.covered).toEqual([secondId]);
    expect((await as(c.tech).get(`/api/machines/${secondId}/logbook`)).statusCode).toBe(200);
    expect((await as(c.tech).get(`/api/machines/${c.machineId}/logbook`)).statusCode).toBe(403);
    // retiring the covered one gives its place back
    await as(c.admin).send('POST', `/api/machines/${secondId}/retire`, { reason: 'Test' });
    expect((await status()).machines.covered).toEqual([c.machineId]);
    await as(c.admin).send('POST', `/api/machines/${secondId}/reinstate`, {});
  });

  it('grace days keep everything working with a warning', async () => {
    const r = await install(payload({ id: 'ORDER-3', expiresAt: iso(Date.now() - 2 * DAY), graceDays: 14 }));
    expect(r.json()).toMatchObject({ state: 'grace', warnings: expect.arrayContaining(['grace']), features: ['logbook', 'live'] });
    expect((await as(c.tech).get(`/api/machines/${c.machineId}/logbook`)).statusCode).toBe(200);
  });

  it('after the grace days everything is read-only, but readable and exportable', async () => {
    const r = await install(payload({ id: 'ORDER-4', expiresAt: iso(Date.now() - 30 * DAY), graceDays: 14 }));
    expect(r.json()).toMatchObject({ state: 'expired', features: [], warnings: expect.arrayContaining(['expired']) });
    expect((await as(c.tech).get(`/api/machines/${c.machineId}/logbook`)).statusCode).toBe(200);
    expect((await as(c.admin).send('POST', `/api/machines/${c.machineId}/trends`, { name: 'x', keys: [] })).json()).toMatchObject({ error: 'licence', message: expect.stringMatching(/expired/) });
    expect((await as(c.admin).send('POST', '/api/machines', { name: 'Fourth' })).json()).toMatchObject({ error: 'licence' });
    expect((await as(c.admin).get(`/api/machines/${c.machineId}/export.zip`)).statusCode).not.toBe(403);
  });

  it('removing the licence goes back to the free tier (audited)', async () => {
    const r = await as(c.admin).send('DELETE', '/api/licence');
    expect(r.json()).toMatchObject({ state: 'free', machines: { limit: 1 } });
    expect(JSON.stringify((await as(c.admin).get('/api/audit?action=licence.remove')).json())).toMatch(/licence\.remove/);
  });

  it('a clock set back does not bring an expired licence back', async () => {
    const l = new Licensing(c.db, 'enforce', [KEY]);
    await l.load();
    await l.install(fileOf(payload({ id: 'ORDER-5', expiresAt: iso(Date.now() + 5 * DAY), graceDays: 0 })), 'Admin');
    expect(l.evaluation().state).toBe('active');
    // the server had already seen a date after the expiry
    await c.db.query('UPDATE licence_state SET last_seen_at = $1', [new Date(Date.now() + 10 * DAY)]);
    await l.load();
    expect(l.evaluation().state).toBe('expired');
    await l.remove();
    await c.db.query('UPDATE licence_state SET last_seen_at = now()');
  });
});
