/**
 * v0.13 first-run setup: pairing text, the local page's guards, and pairing a gateway against a real API.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GatewayPairing, OnlineConfig } from '@technician/api-contract';
import { setup as apiSetup, teardown, type Ctx } from '../../api/test/onlineHelpers.js';
import { encodePairing, parsePairing, readSetup, SetupController, type SavedSetup } from '../src/setup.js';
import { loadConfig } from '../src/config.js';
import { startStatusUi } from '../src/statusUi.js';

const CODE = `tpc_${'a'.repeat(27)}`;

describe('pairing text', () => {
  it('round-trips the address and code, and accepts them separately', () => {
    expect(parsePairing(encodePairing('https://technician.plant.example', CODE))).toEqual({ apiUrl: 'https://technician.plant.example', code: CODE });
    expect(parsePairing(` ${encodePairing('http://10.1.2.3:3001/', CODE)}\n`)).toEqual({ apiUrl: 'http://10.1.2.3:3001', code: CODE });
    expect(parsePairing(CODE, 'https://t.example')).toEqual({ apiUrl: 'https://t.example', code: CODE });
    expect(() => parsePairing('hello')).toThrow(/not a pairing code/);
    expect(() => parsePairing(CODE)).toThrow(/address/);
    expect(() => parsePairing(encodePairing('ftp://x', CODE))).toThrow(/https/);
  });
});

describe('first run against the API', () => {
  let c: Ctx;
  let cfg: OnlineConfig;
  let dataDir: string;
  const started: SavedSetup[] = [];
  let stopped = false;
  let ctl: SetupController;
  let ui: Awaited<ReturnType<typeof startStatusUi>>;
  const local = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${ui.port}${path}`, init);
  const post = (path: string, body: object, headers: Record<string, string> = { 'content-type': 'application/json', 'x-technician-setup': '1' }) =>
    local(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const newCode = async () => ((await c.app.inject({ method: 'POST', url: `/api/machines/${c.machineId}/online/pairing`, headers: { cookie: c.admin } })).json() as GatewayPairing).code;

  beforeAll(async () => {
    c = await apiSetup('tech-gwsetup-');
    cfg = (await c.app.inject({ method: 'PUT', url: `/api/machines/${c.machineId}/online`, headers: { cookie: c.admin }, payload: { enabled: true, endpointUrl: 'opc.tcp://127.0.0.1:4999', username: 'technician-ro' } })).json();
    dataDir = mkdtempSync(join(tmpdir(), 'tech-gwsetup-data-'));
    ctl = new SetupController(dataDir, false, 'test', async (s) => void started.push(s), () => stopped);
    ui = await startStatusUi(() => undefined, 0, ctl);
  });
  afterAll(async () => {
    await ui?.close();
    await teardown(c);
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('without GATEWAY_ID / GATEWAY_TOKEN the gateway starts in first-run mode', () => {
    const base = loadConfig({ GATEWAY_DATA_DIR: dataDir });
    expect(base.source).toBe('none');
    expect(loadConfig({ GATEWAY_DATA_DIR: dataDir, GATEWAY_ID: 'gw-1', GATEWAY_TOKEN: 'x' }).source).toBe('settings');
    expect(() => loadConfig({ GATEWAY_DATA_DIR: dataDir, GATEWAY_ID: 'gw-1' })).toThrow(/go together/);
  });

  it('the local page shows the setup and refuses posts another website could send', async () => {
    expect(await (await local('/')).text()).toContain('Pair with Technician');
    expect(await (await local('/setup.json')).json()).toMatchObject({ mode: 'unpaired', canPairAgain: true });
    expect((await local('/status.json')).status).toBe(409);
    // no custom header (a plain cross-site form post), a foreign origin, or not JSON: refused
    expect((await post('/setup/pair', { pairing: 'x' }, { 'content-type': 'application/json' })).status).toBe(403);
    expect((await post('/setup/pair', { pairing: 'x' }, { 'content-type': 'application/json', 'x-technician-setup': '1', origin: 'https://evil.example' })).status).toBe(403);
    expect((await post('/setup/pair', { pairing: 'x' }, { 'content-type': 'text/plain', 'x-technician-setup': '1' })).status).toBe(403);
    // DNS rebinding: another host name (fetch cannot set Host, node:http can)
    const status = await new Promise<number>((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port: ui.port, path: '/setup.json', headers: { host: 'evil.example' } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      r.on('error', reject);
      r.end();
    });
    expect(status).toBe(403);
  });

  it('pairs with a code, then takes the passwords here and starts', async () => {
    const bad = await post('/setup/pair', { pairing: encodePairing(c.base, `tpc_${'b'.repeat(27)}`) });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/not accepted/);

    const r = await post('/setup/pair', { pairing: encodePairing(c.base, await newCode()) });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ mode: 'needs-passwords', gatewayId: cfg.gatewayId, protocol: 'opcua', username: 'technician-ro' });
    expect(started).toHaveLength(0);
    // the write user must differ from the read user and needs a password
    expect((await post('/setup/finish', { opcuaPassword: 'pw', write: { enabled: true, username: 'technician-ro', password: 'x' } })).status).toBe(400);
    expect((await post('/setup/finish', { write: { enabled: false } })).status).toBe(400); // no OPC UA password yet
    const f = await post('/setup/finish', { opcuaPassword: 'read-pw', write: { enabled: true, username: 'technician-rw', password: 'write-pw', keys: 'db:A.B, junk, tag:C' } });
    expect(f.status).toBe(200);
    expect(await f.json()).toMatchObject({ mode: 'ready', hasOpcuaPassword: true, write: { enabled: true, username: 'technician-rw', hasPassword: true, keys: ['db:A.B', 'tag:C'] } });
    expect(started).toHaveLength(1);
    // the page never returns a password, the file on this PC keeps them
    expect(JSON.stringify(await (await local('/setup.json')).json())).not.toMatch(/read-pw|write-pw/);
    expect(readSetup(dataDir)).toMatchObject({ opcuaPassword: 'read-pw', write: { password: 'write-pw' } });

    // the saved setup now gives a full config, and the token works at the API
    const cfg2 = loadConfig({ GATEWAY_DATA_DIR: dataDir });
    expect(cfg2).toMatchObject({ source: 'setup', apiUrl: c.base, gatewayId: cfg.gatewayId, opcuaPassword: 'read-pw', write: { enabled: true, username: 'technician-rw' } });
    const s = await fetch(`${c.base}/api/gateway/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg2.gatewayToken}` },
      body: JSON.stringify({ gatewayId: cfg2.gatewayId, gatewayVersion: 't', status: { state: 'connecting', missingNodes: [], writableNodes: [], subscribedItems: 0, backlog: 0 }, fromSeq: 1, samples: [], events: [] }),
    });
    expect(s.status).toBe(200);
    expect(readFileSync(join(dataDir, 'gateway.json'), 'utf8')).toContain(cfg.gatewayId);
  });

  it('a running gateway is paired again only while its stop switch is on, and keeps its passwords', async () => {
    expect(await (await local('/setup.json')).json()).toMatchObject({ mode: 'ready', canPairAgain: false });
    const refused = await post('/setup/pair', { pairing: encodePairing(c.base, await newCode()) });
    expect(((await refused.json()) as { error: string }).error).toMatch(/Stop sending/);
    stopped = true;
    const r = await post('/setup/pair', { pairing: encodePairing(c.base, await newCode()) });
    expect(await r.json()).toMatchObject({ mode: 'needs-passwords', hasOpcuaPassword: true });
    expect((await post('/setup/finish', {})).status).toBe(200); // empty fields keep the saved passwords
    expect(started).toHaveLength(2);
  });

  it('v0.14: a code from the start file replaces a running pairing (machine removed and added again)', async () => {
    stopped = false;
    expect(ctl.state()).toMatchObject({ mode: 'ready' });
    // the machine is removed and added again: a new connection with a new gateway id
    await c.app.inject({ method: 'DELETE', url: `/api/machines/${c.machineId}/online`, headers: { cookie: c.admin } });
    const fresh = (await c.app.inject({ method: 'PUT', url: `/api/machines/${c.machineId}/online`, headers: { cookie: c.admin }, payload: { enabled: true, endpointUrl: 'opc.tcp://127.0.0.1:4999', username: 'technician-ro' } })).json() as OnlineConfig;
    expect(fresh.gatewayId).not.toBe(cfg.gatewayId);
    const s = await ctl.pair(encodePairing(c.base, await newCode()), undefined, { fromLauncher: true });
    expect(s).toMatchObject({ mode: 'needs-passwords', gatewayId: fresh.gatewayId, hasOpcuaPassword: false });
    expect(readSetup(dataDir)?.gatewayId).toBe(fresh.gatewayId);
  });

  it('a gateway configured by settings offers no setup', async () => {
    const m = new SetupController(dataDir, true, 't', async () => undefined);
    expect(m.state()).toMatchObject({ mode: 'managed', canPairAgain: false });
    await expect(m.pair(encodePairing(c.base, CODE))).rejects.toThrow(/configured by its settings/);
  });
});
