/**
 * v0.8 online protocols: OPC UA (default), S7-1500 Web API, S7comm (PUT/GET).
 * Node maps per protocol, connection settings, and plcsim -> gateway -> API -> live stream for the two polled protocols.
 */
import fs from 'node:fs';
import { READ_METHODS } from '../../gateway/src/webapi/webApiReadOnly.js';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GatewayInstructions, GatewayStatus, OnlineConfig } from '@technician/api-contract';
import { buildNodeMap, standardLayout } from '../src/online/nodeMap.js';
import { loadFixtureModel } from '../../plcsim/src/model.js';
import { startPlcSim, type PlcSim } from '../../plcsim/src/server.js';
import { Gateway } from '../../gateway/src/gateway.js';
import { S7_WARNING } from '../../gateway/src/pollLink.js';
import { FIXTURES, freePort, openStream, setup, teardown, waitFor, type Ctx } from './onlineHelpers.js';

const PKI = path.join(os.tmpdir(), 'technician-test-pki-proto');

describe('node maps per protocol', () => {
  const tia = loadFixtureModel(path.join(FIXTURES, 'tia/conveyor-pump-line'));
  const classic = loadFixtureModel(path.join(FIXTURES, 'classic/conveyor-demo'));

  it('opcua is unchanged (default)', () => {
    const m = buildNodeMap(tia);
    expect(m.get('db:Plant_Data.Conveyor.Running')?.nodeId).toBe('ns=3;s="Plant_Data"."Conveyor"."Running"');
    expect(buildNodeMap(tia, 'opcua').size).toBe(m.size);
  });

  it('webapi: symbolic names, quoted segments when needed, the checksum as an element range', () => {
    const m = buildNodeMap(tia, 'webapi');
    expect(m.get('tag:Motor_Run')?.nodeId).toBe('"Motor_Run"');
    expect(m.get('db:Plant_Data.Conveyor.Running')?.nodeId).toBe('"Plant_Data".Conveyor.Running');
    expect(m.get('db:Technician_Checksum.Standard')?.nodeId).toBe('"Technician_Checksum".Standard[0..7]');
  });

  it('s7: I/Q/M tags; optimized TIA DBs are not mapped', () => {
    const m = buildNodeMap(tia, 's7');
    expect(m.get('tag:Start_PB')?.nodeId).toBe('%I0.0:Bool');
    expect(m.get('tag:Level_Raw')?.nodeId).toBe('%IW64:Int');
    expect(m.get('tag:Low_Level_Flag')?.nodeId).toBe('%M10.1:Bool');
    expect([...m.keys()].filter((k) => k.startsWith('db:'))).toEqual([]);
  });

  it('s7: standard layout offsets of Classic DBs (bools packed, words aligned, structs and arrays even)', () => {
    const m = buildNodeMap(classic, 's7');
    const id = (k: string) => m.get(k)?.nodeId;
    expect(id('db:Data_DB.Count')).toBe('%DB3.DBW0:Int');
    expect(id('db:Data_DB.Motor.Speed')).toBe('%DB3.DBD42:Real'); // after Array[0..9] of Real at 2..41
    expect(id('db:Data_DB.Motor.Running')).toBe('%DB3.DBX46.0:Bool');
    expect(id('db:Data_DB.Motor.Faults')).toBe('%DB3.DBW48:Word');
    expect(id('db:Data_DB.Line.Enabled')).toBe('%DB3.DBX50.0:Bool');
    expect(id('db:Data_DB.Line.Mode')).toBe('%DB3.DBW52:Int');
    // instance DB: Input, Output, Static in order; stops before the SFB timer instance of unknown size
    expect(id('db:Motor_DB.RunOn')).toBe('%DB11.DBD2:Time');
    expect(id('db:Motor_DB.Running')).toBe('%DB11.DBX6.0:Bool');
    expect(id('db:Motor_DB.Data.Faults')).toBe('%DB11.DBW14:Word');
    expect(m.has('db:Pump_DB.Hours')).toBe(false);
  });

  it('s7: layout rules in isolation', () => {
    const none = () => undefined;
    const l = standardLayout(
      [
        { name: 'a', datatype: 'Bool' },
        { name: 'b', datatype: 'Bool' },
        { name: 'c', datatype: 'Byte' },
        { name: 'd', datatype: 'Int' },
        { name: 'e', datatype: 'Bool' },
        { name: 'f', datatype: 'Array[0..9] of Bool' },
        { name: 'g', datatype: 'String[10]' },
        { name: 'h', datatype: 'Char' },
        { name: 'i', datatype: 'Array[0..7] of Byte' },
        { name: 'j', datatype: 'LReal' },
      ],
      none,
    ).map((x) => `${x.path.join('.')}@${x.byte}${x.bit !== undefined ? `.${x.bit}` : ''}:${x.type}`);
    expect(l).toEqual(['a@0.0:Bool', 'b@0.1:Bool', 'c@1:Byte', 'd@2:Int', 'e@4.0:Bool', 'h@20:Char', 'i@22:Byte[8]', 'j@30:LReal']);
  });
});

describe('connection settings per protocol', () => {
  let c: Ctx;
  const put = (payload: object) => c.app.inject({ method: 'PUT', url: `/api/machines/${c.machineId}/online`, headers: { cookie: c.admin }, payload });
  beforeAll(async () => {
    c = await setup('technician-proto-cfg-');
  });
  afterAll(async () => teardown(c));

  it('checks the endpoint form of each protocol', async () => {
    expect((await put({ enabled: true, protocol: 'webapi', endpointUrl: 'opc.tcp://10.0.0.1:4840' })).statusCode).toBe(400);
    expect((await put({ enabled: true, protocol: 'opcua', endpointUrl: 'https://10.0.0.1' })).statusCode).toBe(400);
    expect((await put({ enabled: true, protocol: 'nope', endpointUrl: 'https://10.0.0.1' })).statusCode).toBe(400);
    const r = await put({ enabled: true, protocol: 'webapi', endpointUrl: 'https://10.0.0.1', username: 'reader' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ protocol: 'webapi', securityMode: 'TLS', username: 'reader' });
  });

  it('requires the explicit acknowledgement for S7comm and drops the user', async () => {
    const no = await put({ enabled: true, protocol: 's7', endpointUrl: 's7://10.0.0.2?rack=0&slot=2' });
    expect(no.statusCode).toBe(400);
    expect(no.body).toMatch(/acknowledgeUnencrypted/);
    expect((await put({ enabled: true, protocol: 's7', endpointUrl: 's7://10.0.0.2?rack=9&slot=2', acknowledgeUnencrypted: true })).statusCode).toBe(400);
    const ok = await put({ enabled: true, protocol: 's7', endpointUrl: 's7://10.0.0.2?rack=0&slot=2', username: 'x', acknowledgeUnencrypted: true });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ protocol: 's7', securityMode: 'None' });
    expect((ok.json() as OnlineConfig).username).toBeUndefined();
    // staying on s7: no new acknowledgement needed
    expect((await put({ enabled: true, endpointUrl: 's7://10.0.0.3?rack=0&slot=1' })).statusCode).toBe(200);
    const audit = await c.app.inject({ method: 'GET', url: '/api/audit?limit=20', headers: { cookie: c.admin } });
    expect(audit.body).toMatch(/protocol webapi -> s7/);
  });
});

/** Run the real gateway against plcsim through the API for one polled protocol. */
describe.each([
  { protocol: 'webapi' as const, endpoint: (s: PlcSim) => s.webApi!.url, pinned: true },
  { protocol: 's7' as const, endpoint: (s: PlcSim) => s.s7!.url, pinned: false },
])('end to end over $protocol: plcsim -> gateway -> API -> live stream', ({ protocol, endpoint, pinned }) => {
  let c: Ctx | undefined;
  let sim: PlcSim | undefined;
  let gw: Gateway | undefined;
  beforeAll(async () => {
    c = await setup(`technician-proto-${protocol}-`);
    sim = await startPlcSim({ port: await freePort(), pkiDir: path.join(PKI, 'server'), password: 'pw-test', tickMs: 20, webApiPort: 0, s7Port: 0 });
  });
  afterAll(async () => {
    await gw?.stop();
    await sim?.stop();
    await teardown(c);
  });

  it('streams Good values, with the protocol in the instructions and its notes in the status', async () => {
    const ctx = c!;
    const onlineUrl = `/api/machines/${ctx.machineId}/online`;
    const put = await ctx.app.inject({
      method: 'PUT',
      url: onlineUrl,
      headers: { cookie: ctx.admin },
      payload: { enabled: true, protocol, endpointUrl: endpoint(sim!), username: 'technician-ro', samplingMs: 100, acknowledgeUnencrypted: protocol === 's7' },
    });
    expect(put.statusCode, put.body).toBe(200);
    const cfg = put.json() as OnlineConfig;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `technician-proto-gw-${protocol}-`));
    gw = new Gateway(
      {
        apiUrl: ctx.base,
        gatewayId: cfg.gatewayId,
        gatewayToken: cfg.gatewayToken!,
        opcuaPassword: '',
        plcPassword: 'pw-test',
        dataDir,
        port: 0,
        localStopFile: path.join(dataDir, 'STOP'),
        pkiDir: path.join(PKI, 'gateway'),
        syncIntervalMs: 200,
        maxBackoffMs: 400,
      },
      () => undefined,
    );
    gw.start();

    if (pinned) {
      const cert = await waitFor(async () => ((await ctx.app.inject({ method: 'GET', url: onlineUrl, headers: { cookie: ctx.admin } })).json() as OnlineConfig).status.serverCertificate, 20_000, 'certificate');
      expect(cert.thumbprint).toBe(sim!.thumbprint);
      expect(cert.approved).toBe(false);
      expect(sim!.webApi!.calls).not.toContain('Api.Login'); // no password before the approval
      const ok = await ctx.app.inject({ method: 'PUT', url: `${onlineUrl}/certificate`, headers: { cookie: ctx.admin }, payload: { thumbprint: cert.thumbprint } });
      expect(ok.statusCode, ok.body).toBe(200);
    }

    const s = await openStream(`${ctx.base}/api/machines/${ctx.machineId}/live?keys=tag:Motor_Run,tag:Level_Raw`, ctx.tech);
    try {
      const good = (key: string) => s.values().find((v) => v.key === key && v.quality === 'Good');
      await waitFor(() => good('tag:Motor_Run') && good('tag:Level_Raw'), 20_000, `Good values over ${protocol}`);
      expect(typeof good('tag:Motor_Run')!.value).toBe('boolean');
      expect(typeof good('tag:Level_Raw')!.value).toBe('number');
      const st = (await ctx.app.inject({ method: 'GET', url: onlineUrl, headers: { cookie: ctx.admin } })).json() as OnlineConfig;
      expect(st.status.state).toBe('connected');
      expect(st.protocol).toBe(protocol);
      if (protocol === 's7') {
        expect((st.status as GatewayStatus).warnings).toEqual([S7_WARNING]);
        expect(sim!.s7!.refused).toEqual([]);
      } else {
        // only the gateway's read allow-list (v0.9 adds method discovery, diagnostic buffer and alarm list reads)
        expect(sim!.webApi!.calls.filter((m) => !(READ_METHODS as readonly string[]).includes(m))).toEqual([]);
        expect(sim!.webApi!.calls).not.toContain('Alarms.Acknowledge');
      }
      const nodes = (await ctx.app.inject({ method: 'GET', url: `${onlineUrl}/nodes`, headers: { cookie: ctx.admin } })).json() as { key: string; nodeId: string }[];
      const run = nodes.find((n) => n.key === 'tag:Motor_Run')!;
      expect(run.nodeId).toBe(protocol === 's7' ? '%Q0.0:Bool' : '"Motor_Run"');
    } finally {
      s.close();
    }
  }, 40_000);

  it('the instructions carry the protocol', async () => {
    // the gateway already applied them; check what the API sends
    const ctx = c!;
    const cfg = (await ctx.app.inject({ method: 'GET', url: `/api/machines/${ctx.machineId}/online`, headers: { cookie: ctx.admin } })).json() as OnlineConfig;
    expect(cfg.protocol).toBe(protocol);
    const instr: GatewayInstructions | undefined = (gw as unknown as { instructions?: GatewayInstructions }).instructions;
    expect(instr?.protocol).toBe(protocol);
    expect(instr?.nodes.every((n) => !n.nodeId.startsWith('ns='))).toBe(true);
  });
});
