/**
 * v0.12 writer: the gateway's connector layer for approved writes, against the simulator.
 * Fault injection per layer: local switch, PLC user, local allow-list, expiry, type/limits, certificate pin,
 * PLC enable bit, largest step, PLC user rights, read-back.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GatewayWrite } from '@technician/api-contract';
import { WRITE_ENABLE_KEY, startPlcSim, type PlcSim } from '../../plcsim/src/server.js';
import { executeWrite, localRefusal, type WriterConfig } from '../src/opcua/writer.js';
import { TEST_PKI, freePort } from './helpers.js';

const ENABLE = WRITE_ENABLE_KEY;
const TARGET = 'db:Plant_Data.Limits.Max_Level'; // Real, set once by the simulated program
const RAMP = 'db:Motor_1_DB.Settings.Ramp'; // DInt
const node = (key: string) => `ns=3;s=${key.replace(/^db:/, '').split('.').map((p) => `"${p}"`).join('.')}`;

const cfg: WriterConfig = { enabled: true, username: 'technician-rw', password: 'pw-write', keys: [] };
const later = () => new Date(Date.now() + 60_000).toISOString();
const write = (over: Partial<GatewayWrite> = {}): GatewayWrite => ({
  id: `w-${Math.random().toString(36).slice(2)}`,
  key: TARGET,
  nodeId: node(TARGET),
  datatype: 'Real',
  value: 85,
  min: 50,
  max: 95,
  maxStep: 10,
  enableNodeId: node(ENABLE),
  expiresAt: later(),
  ...over,
});

describe('localRefusal (checks without a PLC)', () => {
  it('refuses at the first failing local layer', () => {
    expect(localRefusal({ ...cfg, enabled: false }, write())).toMatch(/not switched on/);
    expect(localRefusal({ ...cfg, password: undefined }, write())).toMatch(/No PLC user/);
    expect(localRefusal(cfg, write(), Date.now(), true)).toMatch(/stop switch/);
    expect(localRefusal({ ...cfg, keys: ['db:Other.X'] }, write())).toMatch(/own allow-list/);
    expect(localRefusal(cfg, write({ expiresAt: new Date(Date.now() - 1000).toISOString() }))).toMatch(/expired/);
    expect(localRefusal(cfg, write({ datatype: 'String' }))).toMatch(/not written/);
    expect(localRefusal(cfg, write({ datatype: 'Bool', value: 1 }))).toMatch(/true or false/);
    expect(localRefusal(cfg, write({ datatype: 'Int', value: 1.5 }))).toMatch(/range/);
    expect(localRefusal(cfg, write({ datatype: 'Int', value: 40000, min: undefined, max: undefined }))).toMatch(/range/);
    expect(localRefusal(cfg, write({ value: 40 }))).toMatch(/minimum/);
    expect(localRefusal(cfg, write({ value: 99 }))).toMatch(/maximum/);
    expect(localRefusal(cfg, write())).toBeUndefined();
    expect(localRefusal({ ...cfg, keys: [TARGET] }, write())).toBeUndefined();
  });
});

describe('executeWrite against the simulator', () => {
  let sim: PlcSim;
  let target: { endpointUrl: string; approvedThumbprint: string; pkiDir: string };

  beforeAll(async () => {
    sim = await startPlcSim({
      port: await freePort(),
      pkiDir: join(TEST_PKI, 'server'),
      password: 'pw-test',
      writeUser: { password: 'pw-write', keys: [TARGET, RAMP] },
    });
    target = { endpointUrl: sim.endpointUrl, approvedThumbprint: sim.thumbprint, pkiDir: join(TEST_PKI, 'gateway') };
  }, 60_000);
  afterAll(async () => {
    await sim?.stop();
  });

  it('refuses while the PLC enable bit is off, and writes nothing', async () => {
    sim.set(ENABLE, false);
    const r = await executeWrite(cfg, target, write(), false);
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/enable bit/) });
    expect(sim.value(TARGET)).toBe(90);
  });

  it('refuses a certificate that is not the approved one, before logging in', async () => {
    sim.set(ENABLE, true);
    const r = await executeWrite(cfg, { ...target, approvedThumbprint: '00'.repeat(20) }, write(), false);
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/certificate does not match/) });
    expect(sim.value(TARGET)).toBe(90);
  });

  it('refuses a change larger than the largest single step (read just before writing)', async () => {
    sim.set(ENABLE, true);
    const r = await executeWrite(cfg, target, write({ value: 60, min: 50 }), false);
    expect(r).toMatchObject({ ok: false, before: 90, error: expect.stringMatching(/larger than 10/) });
    expect(sim.value(TARGET)).toBe(90);
  });

  it('the read-only user cannot write even if the gateway is misconfigured with it', async () => {
    sim.set(ENABLE, true);
    const r = await executeWrite({ ...cfg, username: 'technician-ro', password: 'pw-test' }, target, write(), false);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/refused|Bad/i);
    expect(sim.value(TARGET)).toBe(90);
  });

  it('a value outside the write user’s list is refused by the PLC', async () => {
    sim.set(ENABLE, true);
    const r = await executeWrite(cfg, target, write({ key: 'db:Plant_Data.Limits.Min_Level', nodeId: node('db:Plant_Data.Limits.Min_Level'), value: 20, min: 0, max: 50 }), false);
    expect(r.ok).toBe(false);
    expect(sim.value('db:Plant_Data.Limits.Min_Level')).toBe(15);
  });

  it('writes one approved value, reads it back and keeps it in the PLC', async () => {
    sim.set(ENABLE, true);
    const r = await executeWrite(cfg, target, write({ value: 85 }), false);
    expect(r).toMatchObject({ ok: true, before: 90, after: 85 });
    await new Promise((res) => setTimeout(res, 300)); // a few simulated scans later
    expect(sim.value(TARGET)).toBe(85);
    const d = await executeWrite(cfg, target, write({ key: RAMP, nodeId: node(RAMP), datatype: 'DInt', value: 2500, min: 500, max: 5000, maxStep: 1000 }), false);
    expect(d).toMatchObject({ ok: true, before: 2000, after: 2500 });
  });
}, 120_000);
