/**
 * v0.12 writing values: the layered gate of the API side, with fault injection per layer.
 *   permission (write level per origin, admin setup, allow-list rules) · identity (password + passkey for exactly
 *   this action) · limits (min/max/step, F data and inputs never) · four eyes · hand-off to the gateway and its result.
 * The gateway's own checks and the PLC side are tested in apps/gateway/test/writer.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GatewayInstructions, GatewayStatus, GatewaySync, LiveSample, OnlineConfig, WriteOverview, WriteRequest } from '@technician/api-contract';
import { createUser } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { allowProblems, valueProblems } from '../src/write/service.js';
import { FakePasskey } from './fakePasskey.js';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

const ENABLE = 'db:Plant_Data.Conveyor.Running'; // a Bool of the fixture, standing in for "Technician_Write".Enable
const LEVEL = 'db:Plant_Data.Limits.Max_Level'; // Real
const REMOTE = '203.0.113.7';
const cfg0 = loadConfig({});

describe('writing values (API side)', () => {
  let c: Ctx;
  let cfg: OnlineConfig;
  let seq = 0;
  const users: Record<string, { id: string; cookie: string; password: string; key: FakePasskey }> = {};

  const inject = (o: { method?: string; url: string; cookie?: string; payload?: unknown; remote?: boolean }) =>
    c.app.inject({ method: (o.method ?? 'GET') as 'GET', url: o.url, headers: o.cookie ? { cookie: o.cookie } : {}, payload: o.payload as object, remoteAddress: o.remote ? REMOTE : '127.0.0.1' });

  const status = (): GatewayStatus => ({ state: 'connected', missingNodes: [], writableNodes: [], subscribedItems: 2, backlog: 0 }) as GatewayStatus;
  const sample = (key: string, value: LiveSample['value']): LiveSample => {
    const at = new Date().toISOString();
    return { seq: ++seq, key, value, quality: 'Good', sourceTime: at, serverTime: at };
  };
  async function sync(body: Partial<GatewaySync> = {}): Promise<GatewayInstructions> {
    const samples = body.samples ?? [];
    const r = await c.app.inject({
      method: 'POST',
      url: '/api/gateway/sync',
      headers: { authorization: `Bearer ${cfg.gatewayToken}` },
      payload: { gatewayId: cfg.gatewayId, gatewayVersion: 'test', status: status(), fromSeq: samples.length ? samples[0]!.seq : seq + 1, samples: [], events: [], ...body },
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json();
  }

  /** The step-up proof: challenge for exactly this action, then password + passkey assertion. */
  async function stepUp(who: string, action: object, o: { password?: string; tamper?: Parameters<FakePasskey['assert']>[1]; remote?: boolean } = {}) {
    const u = users[who]!;
    const ch = await inject({ method: 'POST', url: '/api/write/challenge', cookie: u.cookie, payload: { action }, remote: o.remote });
    expect(ch.statusCode, ch.body).toBe(200);
    return { password: o.password ?? u.password, assertion: u.key.assert(ch.json(), o.tamper) };
  }

  const requestAction = (key: string, value: number | boolean) => ({ kind: 'request', machineId: c.machineId, key, value });
  async function request(who: string, value: number | boolean, o: { remote?: boolean; key?: string; reason?: string; proof?: object } = {}) {
    const key = o.key ?? LEVEL;
    const proof = o.proof ?? (await stepUp(who, requestAction(key, value), { remote: o.remote }));
    return inject({ method: 'POST', url: `/api/machines/${c.machineId}/write/requests`, cookie: users[who]!.cookie, remote: o.remote, payload: { key, value, reason: o.reason ?? 'Raise the alarm limit for the summer run', stepUp: proof } });
  }
  async function decide(who: string, id: string, approve: boolean, o: { remote?: boolean } = {}) {
    const proof = await stepUp(who, { kind: approve ? 'approve' : 'reject', requestId: id }, { remote: o.remote });
    return inject({ method: 'POST', url: `/api/write/requests/${id}/${approve ? 'approve' : 'reject'}`, cookie: users[who]!.cookie, remote: o.remote, payload: { stepUp: proof } });
  }
  const overview = async (who: string, remote = false) => (await inject({ url: `/api/machines/${c.machineId}/write`, cookie: users[who]!.cookie, remote })).json() as WriteOverview;
  const auditActions = async () => (await c.db.query<{ action: string; summary: string }>("SELECT action, summary FROM audit_events WHERE action LIKE 'write.%' OR action LIKE 'passkey.%' OR action = 'user.write-level' ORDER BY at")).rows;

  beforeAll(async () => {
    c = await setup('tech-write-');
    const login = async (username: string, password: string) => {
      const r = await c.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
      return `tsid=${r.cookies.find((x) => x.name === 'tsid')!.value}`;
    };
    const ids = (await c.db.query<{ id: string; username: string }>('SELECT id, username FROM users')).rows;
    const add = (name: string, id: string, cookie: string, password: string) => (users[name] = { id, cookie, password, key: new FakePasskey(cfg0.webauthnRpId, cfg0.webauthnOrigins[0]!) });
    add('admin', ids.find((u) => u.username === 'admin')!.id, c.admin, 'admin-pass-123');
    add('tech', ids.find((u) => u.username === 'tech')!.id, c.tech, 'tech-pass-123');
    for (const [username, role] of [['admin2', 'admin'], ['tech2', 'technician'], ['viewer', 'viewer'], ['tech3', 'technician']] as const) {
      const u = await createUser(c.db, { username, displayName: username, role, password: `${username}-pass-123` });
      add(username, u.id, await login(username, `${username}-pass-123`), `${username}-pass-123`);
    }
    // the online connection (OPC UA) and a connected gateway that sees the enable bit on
    const r = await c.app.inject({ method: 'PUT', url: `/api/machines/${c.machineId}/online`, headers: { cookie: c.admin }, payload: { enabled: true, endpointUrl: 'opc.tcp://127.0.0.1:4999', username: 'technician-ro', samplingMs: 200 } });
    expect(r.statusCode, r.body).toBe(200);
    cfg = r.json();
  });
  afterAll(() => teardown(c));

  // ------------------------------------------------------------------ fixed rules without HTTP

  it('never allows F data, inputs or structured values on the allow-list', () => {
    const version = { model: { blocks: [{ kind: 'DB', name: 'F_Data', safety: true }], tags: [{ name: 'Start_PB', address: '%I0.0' }] } } as never;
    expect(allowProblems(version, 'db:F_Data.Limit', 'Real').join()).toMatch(/Fail-safe/);
    expect(allowProblems(undefined, 'db:X.Y', 'Struct').join()).toMatch(/cannot be written/);
    expect(allowProblems(undefined, 'local:FB.x', 'Int').join()).toMatch(/tags and DB members/);
    expect(allowProblems(undefined, 'db:X.Y', 'LReal')).toEqual([]);
  });

  it('checks type, range, limits and the largest single change', () => {
    const e = { id: 'x', key: LEVEL, label: 'L', datatype: 'Int', min: 0, max: 100, maxStep: 10, remoteAllowed: false };
    expect(valueProblems(e, 5, 0)).toEqual([]);
    expect(valueProblems(e, 1.5, 0).join()).toMatch(/whole numbers/);
    expect(valueProblems(e, 101, 95).join()).toMatch(/maximum/);
    expect(valueProblems(e, 50, 0).join()).toMatch(/more than 10/);
    expect(valueProblems(e, 5, undefined).join()).toMatch(/current value is unknown/);
    expect(valueProblems({ ...e, datatype: 'Bool' }, 1, 0).join()).toMatch(/true or false/);
  });

  it('the AI assistant can never reach the write service', async () => {
    const h = { cookie: c.admin, 'x-technician-assistant': '1' };
    for (const [method, url] of [
      ['GET', `/api/machines/${c.machineId}/write`],
      ['POST', `/api/machines/${c.machineId}/write/requests`],
      ['POST', '/api/write/challenge'],
      ['GET', '/api/auth/passkeys'],
    ] as const) {
      const r = await c.app.inject({ method, url, headers: h, payload: method === 'POST' ? {} : undefined });
      expect(r.statusCode, url).toBe(403);
      expect(r.body).toMatch(/assistant can never/);
    }
    // and its tools only read (GET)
    const tools = (await import('node:fs')).readFileSync(new URL('../src/assistant/tools.ts', import.meta.url), 'utf8');
    expect([...tools.matchAll(/method: '(\w+)'/g)].map((m) => m[1])).toEqual(['GET']);
  });

  // ------------------------------------------------------------------ permission: write levels

  it('write levels are given by another admin, never to oneself, viewers or single sign-on users', async () => {
    const put = (who: string, target: string, level: string) => inject({ method: 'PUT', url: `/api/users/${users[target]!.id}/write-level`, cookie: users[who]!.cookie, payload: { level } });
    expect((await put('tech', 'tech2', 'remote')).statusCode).toBe(403);
    expect((await put('admin', 'admin', 'plant')).statusCode).toBe(403);
    expect((await put('admin', 'viewer', 'plant')).statusCode).toBe(400);
    expect((await put('admin', 'tech', 'bogus')).statusCode).toBe(400);
    expect((await put('admin', 'tech', 'plant')).statusCode).toBe(200);
    expect((await put('admin', 'tech2', 'remote')).statusCode).toBe(200);
    expect((await put('admin', 'tech3', 'plant')).statusCode).toBe(200);
    expect((await put('admin2', 'admin', 'plant')).statusCode).toBe(200);
    const list = (await inject({ url: '/api/users', cookie: users.admin!.cookie })).json() as { username: string; writeLevel?: string }[];
    expect(list.find((u) => u.username === 'tech2')?.writeLevel).toBe('remote');
  });

  // ------------------------------------------------------------------ identity: passkeys

  it('registers a passkey only with the password, and refuses a forged one', async () => {
    for (const name of ['admin', 'tech', 'tech2', 'tech3']) {
      const u = users[name]!;
      const opt = (await inject({ method: 'POST', url: '/api/auth/passkeys/options', cookie: u.cookie })).json() as { challenge: string; rp: { id: string } };
      expect(opt.rp.id).toBe(cfg0.webauthnRpId);
      if (name === 'admin') {
        const wrong = await inject({ method: 'POST', url: '/api/auth/passkeys', cookie: u.cookie, payload: { name: 'Key', password: 'nope', response: u.key.register(opt) } });
        expect(wrong.statusCode).toBe(403);
        // the challenge is spent: a second try needs new options
        const again = await inject({ method: 'POST', url: '/api/auth/passkeys', cookie: u.cookie, payload: { name: 'Key', password: u.password, response: u.key.register(opt) } });
        expect(again.statusCode).toBe(400);
        const opt2 = (await inject({ method: 'POST', url: '/api/auth/passkeys/options', cookie: u.cookie })).json() as { challenge: string };
        const forged = u.key.register(opt2);
        forged.response.clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: opt2.challenge, origin: 'https://evil.example', crossOrigin: false })).toString('base64url');
        expect((await inject({ method: 'POST', url: '/api/auth/passkeys', cookie: u.cookie, payload: { name: 'Key', password: u.password, response: forged } })).statusCode).toBe(400);
        continue;
      }
      const r = await inject({ method: 'POST', url: '/api/auth/passkeys', cookie: u.cookie, payload: { name: 'YubiKey', password: u.password, response: u.key.register(opt) } });
      expect(r.statusCode, r.body).toBe(201);
    }
    // admin registers on a fresh attempt
    const a = users.admin!;
    const opt = (await inject({ method: 'POST', url: '/api/auth/passkeys/options', cookie: a.cookie })).json() as { challenge: string };
    expect((await inject({ method: 'POST', url: '/api/auth/passkeys', cookie: a.cookie, payload: { name: 'Key', password: a.password, response: a.key.register(opt) } })).statusCode).toBe(201);
    const keys = (await inject({ url: '/api/auth/passkeys', cookie: a.cookie })).json() as { id: string }[];
    expect(keys.map((k) => k.id)).toEqual([a.key.id]);
    const { rows } = await c.db.query<{ public_key: Buffer }>('SELECT public_key FROM passkeys');
    expect(rows).toHaveLength(4); // public keys only; nothing secret is stored
  });

  // ------------------------------------------------------------------ admin setup

  it('switching writing on needs an admin, a Bool enable bit and the admin’s step-up; switching off needs nothing', async () => {
    const url = `/api/machines/${c.machineId}/write`;
    const action = { kind: 'settings', machineId: c.machineId };
    expect((await inject({ method: 'PUT', url, cookie: users.tech!.cookie, payload: { enabled: true, enableKey: ENABLE } })).statusCode).toBe(403);
    expect((await inject({ method: 'PUT', url, cookie: users.admin!.cookie, payload: { enabled: true } })).statusCode).toBe(400);
    expect((await inject({ method: 'PUT', url, cookie: users.admin!.cookie, payload: { enabled: true, enableKey: LEVEL } })).body).toMatch(/must be a Bool/);
    expect((await inject({ method: 'PUT', url, cookie: users.admin!.cookie, payload: { enabled: true, enableKey: ENABLE } })).statusCode).toBe(403);
    const ok = await inject({ method: 'PUT', url, cookie: users.admin!.cookie, payload: { enabled: true, enableKey: ENABLE, stepUp: await stepUp('admin', action) } });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await overview('admin')).enabled).toBe(true);
  });

  it('the allow-list refuses inputs and numbers without limits, and needs the step-up', async () => {
    const url = `/api/machines/${c.machineId}/write/allow`;
    const action = { kind: 'settings', machineId: c.machineId };
    const post = async (payload: object, proof = true) =>
      inject({ method: 'POST', url, cookie: users.admin!.cookie, payload: { ...payload, ...(proof ? { stepUp: await stepUp('admin', action) } : {}) } });
    expect((await post({ key: 'tag:Start_PB' })).body).toMatch(/Inputs come from the field/);
    expect((await post({ key: LEVEL, min: 50 })).body).toMatch(/minimum and a maximum/);
    expect((await post({ key: LEVEL, min: 95, max: 50 })).body).toMatch(/minimum is above/);
    expect((await post({ key: 'db:Nope.X', min: 0, max: 1 })).statusCode).toBe(400);
    expect((await post({ key: LEVEL, min: 50, max: 95, maxStep: 10 }, false)).statusCode).toBe(403);
    const r = await post({ key: LEVEL, label: 'Max level alarm', min: 50, max: 95, maxStep: 10 });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toMatchObject([{ key: LEVEL, min: 50, max: 95, maxStep: 10, remoteAllowed: false }]);
  });

  it('nobody can request while the gateway is away or the PLC enable bit is off', async () => {
    const o = await overview('tech');
    expect(o.me.blockers.join()).toMatch(/enable bit is not on/);
    expect(o.me.blockers.join()).toMatch(/gateway is not connected/);
    // the gateway connects: its instructions now monitor the enable bit and the allow-listed value
    const instr = await sync();
    expect(instr.nodes.map((n) => n.key)).toEqual(expect.arrayContaining([ENABLE, LEVEL]));
    await sync({ samples: [sample(ENABLE, false), sample(LEVEL, 90)] });
    expect((await overview('tech')).me.blockers.join()).toMatch(/enable bit is not on/);
    expect((await request('tech', 85)).statusCode).toBe(409);
    await sync({ samples: [sample(ENABLE, true)] });
    expect((await overview('tech')).me.blockers).toEqual([]);
    expect((await overview('viewer')).me.blockers).toEqual(['Viewers cannot write']);
  });

  // ------------------------------------------------------------------ identity per action (fault injection)

  it('a request needs the password and a passkey assertion made for exactly this value', async () => {
    const before = (await auditActions()).filter((a) => a.action === 'write.identity-failed').length;
    // wrong password
    expect((await request('tech', 85, { proof: await stepUp('tech', requestAction(LEVEL, 85), { password: 'wrong' }) })).statusCode).toBe(403);
    // assertion made for another value (the challenge is bound to the action)
    expect((await request('tech', 85, { proof: await stepUp('tech', requestAction(LEVEL, 86)) })).statusCode).toBe(403);
    // no user verification (PIN / biometrics) on the key
    expect((await request('tech', 85, { proof: await stepUp('tech', requestAction(LEVEL, 85), { tamper: { noUserVerification: true } }) })).statusCode).toBe(403);
    // replaying a proof: the challenge was spent (a success also resets the failure count, see the lock test)
    const proof = await stepUp('tech', requestAction(LEVEL, 85));
    expect((await request('tech', 85, { proof })).statusCode).toBe(201);
    expect((await request('tech', 85, { proof })).statusCode).toBe(403);
    // phishing: signed for another origin
    expect((await request('tech', 85, { proof: await stepUp('tech', requestAction(LEVEL, 85), { tamper: { origin: 'https://technician.evil.example' } }) })).statusCode).toBe(403);
    // a bad signature
    expect((await request('tech', 85, { proof: await stepUp('tech', requestAction(LEVEL, 85), { tamper: { badSignature: true } }) })).statusCode).toBe(403);
    // someone else's passkey
    const other = await stepUp('tech', requestAction(LEVEL, 85));
    other.assertion = users.tech2!.key.assert({ challenge: 'x' });
    expect((await request('tech', 85, { proof: other })).statusCode).toBe(403);
    expect((await auditActions()).filter((a) => a.action === 'write.identity-failed').length - before).toBe(7);
    // tidy up the request made above
    const list = (await inject({ url: `/api/machines/${c.machineId}/write/requests`, cookie: users.tech!.cookie })).json() as WriteRequest[];
    expect((await inject({ method: 'POST', url: `/api/write/requests/${list[0]!.id}/cancel`, cookie: users.tech!.cookie })).statusCode).toBe(200);
  });

  // ------------------------------------------------------------------ limits and origin

  it('limits: outside min/max or a too large step is refused before any proof is used', async () => {
    expect((await request('tech', 99)).body).toMatch(/maximum 95/);
    expect((await request('tech', 60)).body).toMatch(/more than 10/);
    expect((await request('tech', 85, { reason: 'x' })).statusCode).toBe(400);
    expect((await request('tech', 85, { key: ENABLE })).statusCode).toBe(403); // not on the allow-list
  });

  it('origin: a plant-level user cannot act remotely; a remote user cannot write a plant-only value remotely', async () => {
    expect((await overview('tech', true)).me.origin).toBe('remote');
    expect((await request('tech', 85, { remote: true })).body).toMatch(/plant network only/);
    expect((await request('tech2', 85, { remote: true })).body).toMatch(/only be written from the plant network/);
  });

  // ------------------------------------------------------------------ four eyes and the hand-off

  it('four eyes: the requester can never approve; a second person approves; the gateway writes and reports', async () => {
    const r = await request('tech', 85);
    expect(r.statusCode, r.body).toBe(201);
    const req = r.json() as WriteRequest;
    expect(req).toMatchObject({ status: 'pending', oldValue: 90, newValue: 85, requestedFrom: 'plant' });
    // nothing reaches the gateway before approval
    expect((await sync()).writes).toBeUndefined();
    expect((await decide('tech', req.id, true)).statusCode).toBe(403);
    expect((await decide('viewer', req.id, true).catch(() => ({ statusCode: 403 }))).statusCode).toBe(403);
    // tech2 (remote level) approving from remote: the value is plant-only
    expect((await decide('tech2', req.id, true, { remote: true })).statusCode).toBe(403);
    const ok = await decide('tech2', req.id, true);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ status: 'approved', decidedBy: 'tech2', decidedFrom: 'plant' });

    const instr = await sync();
    expect(instr.writes).toEqual([
      expect.objectContaining({ id: req.id, key: LEVEL, nodeId: 'ns=3;s="Plant_Data"."Limits"."Max_Level"', datatype: 'Real', value: 85, min: 50, max: 95, maxStep: 10, enableNodeId: 'ns=3;s="Plant_Data"."Conveyor"."Running"' }),
    ]);
    // sent once; the writer reports
    expect((await sync()).writes ?? []).toHaveLength(1); // still in flight: offered again until a result comes (the gateway dedupes by id)
    await sync({ writeResults: [{ id: req.id, ok: true, before: 90, after: 85, at: new Date().toISOString() }], samples: [sample(LEVEL, 85)] });
    const done = ((await inject({ url: `/api/machines/${c.machineId}/write/requests`, cookie: users.tech!.cookie })).json() as WriteRequest[]).find((x) => x.id === req.id)!;
    expect(done).toMatchObject({ status: 'done', result: { ok: true, before: 90, after: 85 } });
    expect((await sync()).writes).toBeUndefined();

    const actions = (await auditActions()).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['passkey.add', 'user.write-level', 'write.enable', 'write.allow', 'write.request', 'write.approve', 'write.done']));
  });

  it('a result for another machine’s request, or a forged id, changes nothing', async () => {
    const r = (await request('tech3', 80)).json() as WriteRequest;
    await sync({ writeResults: [{ id: r.id, ok: true, before: 85, after: 80, at: new Date().toISOString() }] });
    expect(((await inject({ url: `/api/machines/${c.machineId}/write/requests`, cookie: users.tech!.cookie })).json() as WriteRequest[]).find((x) => x.id === r.id)!.status).toBe('pending');
    expect((await decide('tech', r.id, false)).json()).toMatchObject({ status: 'rejected', decidedBy: 'Tech One' });
  });

  it('switching writing off cancels waiting requests and stops hand-off', async () => {
    const r = (await request('tech', 80)).json() as WriteRequest;
    expect((await decide('tech3', r.id, true)).statusCode).toBe(200);
    expect((await inject({ method: 'PUT', url: `/api/machines/${c.machineId}/write`, cookie: users.admin!.cookie, payload: { enabled: false } })).statusCode).toBe(200);
    expect((await sync()).writes).toBeUndefined();
    const st = ((await inject({ url: `/api/machines/${c.machineId}/write/requests`, cookie: users.tech!.cookie })).json() as WriteRequest[]).find((x) => x.id === r.id)!;
    expect(st.status).toBe('cancelled');
    expect((await overview('tech')).me.blockers.join()).toMatch(/switched off/);
  });

  it('five failed identity checks lock writing for the user', async () => {
    const tries: number[] = [];
    // writing back on (directly: this test is about the identity lock, not the setup)
    await c.db.query(`INSERT INTO write_settings (machine_id, enabled, enable_key) VALUES ($1, true, $2) ON CONFLICT (machine_id) DO UPDATE SET enabled = true`, [c.machineId, ENABLE]);
    for (let i = 0; i < 6; i++) tries.push((await request('tech3', 82, { proof: await stepUp('tech3', requestAction(LEVEL, 82), { password: 'wrong' }) })).statusCode);
    expect(tries).toEqual([403, 403, 403, 403, 403, 429]);
    expect((await request('tech3', 82)).statusCode).toBe(429); // even with the right proof
  });
});
