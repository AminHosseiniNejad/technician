/**
 * v0.17 Web API writer: the gateway's connector layer for approved writes over the S7-1500 Web API, against the
 * simulator. Same layers as the OPC UA writer: local checks, certificate pin, PLC enable bit, largest step, the CPU
 * user's rights, read-back.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GatewayWrite } from '@tagzon/api-contract';
import { webApiName } from '../../api/src/online/nodeMap.js';
import { WRITE_ENABLE_KEY, startPlcSim, type PlcSim } from '../../plcsim/src/server.js';
import type { WriterConfig } from '../src/opcua/writer.js';
import { executeWebApiWrite, webApiWriterConfig } from '../src/webapi/webApiWriter.js';
import { TEST_PKI, freePort } from './helpers.js';

const TARGET = 'db:Plant_Data.Limits.Max_Level'; // Real
const RAMP = 'db:Motor_1_DB.Settings.Ramp'; // DInt
const name = (key: string) => {
  const [root, ...path] = key.replace(/^db:/, '').split('.');
  return webApiName(root!, path);
};

const cfg: WriterConfig = { enabled: true, username: 'tagzon-rw', password: 'pw-write', keys: [] };
const later = () => new Date(Date.now() + 60_000).toISOString();
const write = (over: Partial<GatewayWrite> = {}): GatewayWrite => ({
  id: `w-${Math.random().toString(36).slice(2)}`,
  key: TARGET,
  nodeId: name(TARGET),
  datatype: 'Real',
  value: 85,
  min: 50,
  max: 95,
  maxStep: 10,
  enableNodeId: name(WRITE_ENABLE_KEY),
  expiresAt: later(),
  ...over,
});

describe('webApiWriterConfig', () => {
  it('uses the Web API write user when given, else the general write user', () => {
    expect(webApiWriterConfig(cfg)).toMatchObject({ username: 'tagzon-rw', password: 'pw-write' });
    expect(webApiWriterConfig({ ...cfg, webapiUsername: 'web-rw', webapiPassword: 'pw-web' })).toMatchObject({ username: 'web-rw', password: 'pw-web' });
  });
});

describe('executeWebApiWrite against the simulator', () => {
  let sim: PlcSim;
  let target: { url: string; approvedThumbprint: string };

  beforeAll(async () => {
    sim = await startPlcSim({
      port: await freePort(),
      webApiPort: await freePort(),
      pkiDir: join(TEST_PKI, 'server'),
      password: 'pw-test',
      writeUser: { password: 'pw-write', keys: [TARGET, RAMP] },
    });
    target = { url: sim.webApi!.url, approvedThumbprint: sim.thumbprint };
  }, 60_000);
  afterAll(async () => {
    await sim?.stop();
  });

  it('refuses locally before connecting (switch off, stop switch, expired)', async () => {
    const before = sim.webApi!.calls.length;
    expect(await executeWebApiWrite({ ...cfg, enabled: false }, target, write(), false)).toMatchObject({ ok: false, error: expect.stringMatching(/not switched on/) });
    expect(await executeWebApiWrite(cfg, target, write(), true)).toMatchObject({ ok: false, error: expect.stringMatching(/stop switch/) });
    expect(await executeWebApiWrite(cfg, target, write({ expiresAt: new Date(Date.now() - 1).toISOString() }), false)).toMatchObject({ ok: false, error: expect.stringMatching(/expired/) });
    expect(await executeWebApiWrite(cfg, target, write({ nodeId: `${name(TARGET)}[0..7]` }), false)).toMatchObject({ ok: false, error: expect.stringMatching(/single Web API variable/) });
    expect(sim.webApi!.calls.length).toBe(before);
  });

  it('refuses while the PLC enable bit is off, and writes nothing', async () => {
    sim.set(WRITE_ENABLE_KEY, false);
    const r = await executeWebApiWrite(cfg, target, write(), false);
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/enable bit/) });
    expect(sim.value(TARGET)).toBe(90);
    expect(sim.webApi!.calls).not.toContain('PlcProgram.Write');
  });

  it('refuses a certificate that is not the approved one, before logging in', async () => {
    sim.set(WRITE_ENABLE_KEY, true);
    const before = sim.webApi!.calls.length;
    const r = await executeWebApiWrite(cfg, { ...target, approvedThumbprint: '00'.repeat(20) }, write(), false);
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/thumbprint/) });
    expect(sim.webApi!.calls.length).toBe(before); // nothing reached the CPU, the password included
  });

  it('refuses a change larger than the largest single step (read just before writing)', async () => {
    sim.set(WRITE_ENABLE_KEY, true);
    const r = await executeWebApiWrite(cfg, target, write({ value: 60 }), false);
    expect(r).toMatchObject({ ok: false, before: 90, error: expect.stringMatching(/larger than 10/) });
    expect(sim.value(TARGET)).toBe(90);
  });

  it('the read-only user cannot write even if the gateway is misconfigured with it', async () => {
    sim.set(WRITE_ENABLE_KEY, true);
    const r = await executeWebApiWrite({ ...cfg, username: 'tagzon-ro', password: 'pw-test' }, target, write(), false);
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/refused.*Permission denied/) });
    expect(sim.value(TARGET)).toBe(90);
  });

  it('a value outside the write user’s rights is refused by the CPU', async () => {
    sim.set(WRITE_ENABLE_KEY, true);
    const key = 'db:Plant_Data.Limits.Min_Level';
    const r = await executeWebApiWrite(cfg, target, write({ key, nodeId: name(key), value: 20, min: 0, max: 50 }), false);
    expect(r.ok).toBe(false);
    expect(sim.value(key)).toBe(15);
  });

  it('writes one approved value, reads it back and logs out', async () => {
    sim.set(WRITE_ENABLE_KEY, true);
    const r = await executeWebApiWrite(cfg, target, write({ value: 85 }), false);
    expect(r).toMatchObject({ ok: true, before: 90, after: 85 });
    await new Promise((res) => setTimeout(res, 300)); // a few simulated scans later
    expect(sim.value(TARGET)).toBe(85);
    const d = await executeWebApiWrite(cfg, target, write({ key: RAMP, nodeId: name(RAMP), datatype: 'DInt', value: 2500, min: 500, max: 5000, maxStep: 1000 }), false);
    expect(d).toMatchObject({ ok: true, before: 2000, after: 2500 });
    expect(sim.webApi!.calls.slice(-1)).toEqual(['Api.Logout']);
  });
}, 120_000);
