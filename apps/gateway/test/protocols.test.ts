/**
 * v0.8 polled protocols: S7comm (PUT/GET) and the S7-1500 Web API, against the simulator's two extra faces.
 * Read-only: the S7 module can only build connect / setup / read-var frames, the Web API module only calls read methods.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPlcSim, type PlcSim } from '../../plcsim/src/server.js';
import {
  connectS7ReadOnly,
  connectionRequest,
  decodeValue,
  parseS7Address,
  planReads,
  readVarRequest,
  setupCommunication,
} from '../src/s7/s7ReadOnly.js';
import { openWebApiSession, probeCertificate, qualityOfError, READ_METHODS } from '../src/webapi/webApiReadOnly.js';
import { certInfo } from '../src/plc.js';
import { PollLink, alarmState, diagEvent, type PolledEvent } from '../src/pollLink.js';
import { TEST_PKI, freePort } from './helpers.js';

describe('S7comm frames and addresses', () => {
  it('parses the API address forms', () => {
    expect(parseS7Address('%I0.0:Bool')).toMatchObject({ area: 'I', byte: 0, bit: 0, isBit: true, length: 1 });
    expect(parseS7Address('%MW10:Int')).toMatchObject({ area: 'M', byte: 10, length: 2, isBit: false });
    expect(parseS7Address('%DB10.DBX4.1:Bool')).toMatchObject({ area: 'DB', db: 10, byte: 4, bit: 1 });
    expect(parseS7Address('%DB3.DBD42:Real')).toMatchObject({ area: 'DB', db: 3, byte: 42, length: 4 });
    expect(parseS7Address('%DB5.DBB0:Byte[8]')).toMatchObject({ db: 5, byte: 0, length: 8, count: 8 });
    for (const bad of ['%I0:Bool', '%MW10.1:Int', '%DB1.DBX0.0:Real', 'DB1.DBW0:Int', '%T5:Word', '%DB1.DBW0:String']) expect(parseS7Address(bad), bad).toBeUndefined();
  });

  it('builds only connection request, setup (0xF0) and read var (0x04)', () => {
    const cr = connectionRequest(0, 2);
    expect([...cr.subarray(0, 4)]).toEqual([3, 0, 0, 22]);
    expect(cr[5]).toBe(0xe0);
    expect(cr[21]).toBe(2); // rack 0 slot 2
    const setup = setupCommunication(1);
    expect(setup[7]).toBe(0x32);
    expect(setup[8]).toBe(0x01); // job
    expect(setup[17]).toBe(0xf0);
    const rd = readVarRequest(7, [parseS7Address('%DB10.DBX4.1:Bool')!, parseS7Address('%MW10:Int')!]);
    expect(rd[17]).toBe(0x04); // function: read var
    expect(rd[18]).toBe(2);
    // item 1: bit read of DB10, address 4*8+1
    expect([...rd.subarray(19, 31)]).toEqual([0x12, 0x0a, 0x10, 0x01, 0, 1, 0, 10, 0x84, 0, 0, 33]);
    // item 2: 2 bytes of M at 10*8
    expect([...rd.subarray(31, 43)]).toEqual([0x12, 0x0a, 0x10, 0x02, 0, 2, 0, 0, 0x83, 0, 0, 80]);
  });

  it('splits reads to fit the PDU and decodes S7 types', () => {
    const many = Array.from({ length: 45 }, (_, i) => parseS7Address(`%M${i}.0:Bool`)!);
    const plan = planReads(many, 240);
    expect(plan.flat()).toHaveLength(45);
    expect(Math.max(...plan.map((p) => p.length))).toBeLessThanOrEqual(19);
    expect(decodeValue(parseS7Address('%MW0:Int')!, Buffer.from([0xff, 0xfe]))).toBe(-2);
    expect(decodeValue(parseS7Address('%MD0:Real')!, Buffer.from([0x42, 0x28, 0, 0]))).toBe(42);
    expect(decodeValue(parseS7Address('%MD0:Time')!, Buffer.from([0, 0, 0x03, 0xe8]))).toBe(1000);
    expect(decodeValue(parseS7Address('%DB1.DBB0:Byte[4]')!, Buffer.from([1, 2, 0xab, 0xcd]))).toBe('0102abcd');
  });

  it('maps Web API errors to qualities', () => {
    expect(qualityOfError({ code: 200, message: 'Address does not exist' })).toBe('Bad_NodeIdUnknown');
    expect(qualityOfError({ code: 2, message: 'Permission denied' })).toBe('Bad_UserAccessDenied');
    expect(READ_METHODS).not.toContain('PlcProgram.Write');
    expect(READ_METHODS.every((m) => !/write|requestchange|file|backup|ticket|acknowledge/i.test(m))).toBe(true);
  });
});

describe('against the simulator', () => {
  let sim: PlcSim;
  beforeAll(async () => {
    sim = await startPlcSim({ port: await freePort(), pkiDir: join(TEST_PKI, 'server-proto'), password: 'pw-test', tickMs: 20, webApiPort: 0, s7Port: 0 });
  });
  afterAll(async () => sim?.stop());

  it('S7comm: reads I/Q/M tags with the simulator values, sends nothing but setup and read var', async () => {
    const u = new URL(sim.s7!.url);
    const conn = await connectS7ReadOnly({ host: u.hostname, port: Number(u.port), rack: 0, slot: 1 });
    try {
      expect(Object.isFrozen(conn)).toBe(true);
      expect(Object.keys(conn).sort()).toEqual(['close', 'onLost', 'pduSize', 'read']);
      expect(conn.pduSize).toBe(240);
      const [run, raw, missing] = await conn.read([parseS7Address('%Q0.0:Bool')!, parseS7Address('%IW64:Int')!, parseS7Address('%DB77.DBW0:Int')!]);
      expect(run!.quality).toBe('Good');
      expect(typeof run!.value).toBe('boolean');
      expect(raw!.quality).toBe('Good');
      expect(typeof raw!.value).toBe('number');
      expect(missing!.quality).toBe('Bad_NodeIdUnknown');
      expect(sim.s7!.refused).toEqual([]);
    } finally {
      await conn.close();
    }
  });

  it('Web API: hands out the certificate without a request, refuses a wrong pin before the password', async () => {
    const der = await probeCertificate(sim.webApi!.url);
    expect(certInfo(der).thumbprint).toBe(sim.thumbprint);
    const before = sim.webApi!.calls.length;
    await expect(openWebApiSession({ url: sim.webApi!.url, thumbprint: '0'.repeat(40), username: 'technician-ro', password: 'pw-test' })).rejects.toThrow(/thumbprint/);
    expect(sim.webApi!.calls.length).toBe(before); // no HTTP request reached the CPU
  });

  it('Web API: logs in with the approved pin, reads tags, DB members and the checksum, only calls read methods', async () => {
    const s = await openWebApiSession({ url: sim.webApi!.url, thumbprint: sim.thumbprint, username: 'technician-ro', password: 'pw-test' });
    try {
      expect(Object.isFrozen(s)).toBe(true);
      expect(Object.keys(s).sort()).toEqual(['alarms', 'close', 'diagnosticBuffer', 'methods', 'operatingMode', 'permissions', 'read']);
      expect(await s.permissions()).toEqual(['read_value']);
      const [run, level, sum, nope] = await s.read(['"Motor_Run"', '"Plant_Data".Level', '"Technician_Checksum".Standard[0..7]', '"Nope"']);
      expect(run).toMatchObject({ quality: 'Good' });
      expect(typeof run!.value).toBe('boolean');
      expect(level!.quality).toBe('Good');
      expect(sum).toEqual({ quality: 'Good', value: sim.checksum().standard });
      expect(nope!.quality).toBe('Bad_NodeIdUnknown');
    } finally {
      await s.close();
    }
    expect(new Set(sim.webApi!.calls).size).toBeGreaterThan(0);
    for (const m of sim.webApi!.calls) expect(READ_METHODS as readonly string[]).toContain(m);
  });

  it('Web API: reads the operating mode, diagnostic buffer and alarm list (v0.9), never acknowledges', async () => {
    const s = await openWebApiSession({ url: sim.webApi!.url, thumbprint: sim.thumbprint, username: 'technician-ro', password: 'pw-test' });
    try {
      expect(await s.methods()).toEqual(expect.arrayContaining(['DiagnosticBuffer.Browse', 'Alarms.Browse']));
      expect(await s.operatingMode()).toBe('run');
      sim.webApi!.pushEvent({ kind: 'diagnostic', id: 'mod-fault', text: 'Module fault', severity: 500, active: true, source: 'DI 8x24VDC_1' });
      sim.webApi!.pushEvent({ kind: 'alarm', id: 'ALM-9', text: 'Test alarm', severity: 700, active: true, source: 'X' });
      const [d] = await s.diagnosticBuffer(10);
      expect(d).toMatchObject({ status: 'incoming', short_text: 'Module fault (DI 8x24VDC_1)' });
      expect(diagEvent(d!).ev).toMatchObject({ kind: 'diagnostic', state: 'raised', text: 'Module fault (DI 8x24VDC_1)' });
      const al = await s.alarms(10);
      expect(al.find((a) => a.alarm_text === 'Test alarm')).toBeTruthy();
      expect(alarmState(al[0]!)).toBe('raised');
      sim.webApi!.pushEvent({ kind: 'alarm', id: 'ALM-9', text: 'Test alarm', severity: 700, active: false, source: 'X' });
    } finally {
      await s.close();
    }
    for (const m of sim.webApi!.calls) expect(READ_METHODS as readonly string[]).toContain(m);
  });

  it('Web API link: entries present at connect are the baseline, new ones become events', async () => {
    const events: PolledEvent[] = [];
    const link = new PollLink({ protocol: 'webapi', password: 'pw-test', onSample: () => undefined, onEvent: (e) => events.push(e), eventPollMs: 50 });
    try {
      sim.webApi!.pushEvent({ kind: 'diagnostic', id: 'old', text: 'Before connect', severity: 100, active: true, source: 'CPU' });
      await link.reconcile({ enabled: true, protocol: 'webapi', endpointUrl: sim.webApi!.url, username: 'technician-ro', approvedThumbprint: sim.thumbprint, samplingMs: 1000, nodes: [] } as never);
      expect(link.state).toBe('connected');
      await new Promise((r) => setTimeout(r, 200));
      expect(events).toEqual([]);
      sim.webApi!.pushEvent({ kind: 'diagnostic', id: 'new', text: 'After connect', severity: 100, active: true, source: 'CPU' });
      sim.webApi!.pushEvent({ kind: 'alarm', id: 'ALM-77', text: 'Tank overflow', severity: 900, active: true, source: 'LS' });
      await waitFor(() => events.length >= 2);
      sim.webApi!.pushEvent({ kind: 'alarm', id: 'ALM-77', text: 'Tank overflow', severity: 900, active: false, source: 'LS' });
      await waitFor(() => events.length >= 3);
      expect(events.map((e) => [e.kind, e.state, e.text.slice(0, 20)])).toEqual([
        ['diagnostic', 'raised', 'After connect (CPU)'],
        ['alarm', 'raised', 'Tank overflow'],
        ['alarm', 'cleared', expect.stringContaining('gone from')],
      ]);
    } finally {
      await link.close();
    }
    for (const m of sim.webApi!.calls) expect(READ_METHODS as readonly string[]).toContain(m);
  });

  it('Web API: wrong password fails the login', async () => {
    await expect(openWebApiSession({ url: sim.webApi!.url, thumbprint: sim.thumbprint, username: 'technician-ro', password: 'nope' })).rejects.toThrow(/login failed/i);
  });
});

async function waitFor(ok: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}
