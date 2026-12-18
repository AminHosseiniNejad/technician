import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AttributeIds,
  MessageSecurityMode,
  OPCUAClient,
  SecurityPolicy,
  StatusCodes,
  UserTokenType,
  DataType,
  type ClientSession,
} from 'node-opcua-client';
import { OPCUACertificateManager } from 'node-opcua-certificate-manager';
import { DEFAULT_CHECKSUM, startPlcSim, type PlcSim } from '../src/server.js';
import { buildVariables, loadFixtureModel } from '../src/model.js';
import { ProcessSim } from '../src/simulation.js';

export function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
}

const PKI = join(tmpdir(), 'technician-test-pki');

async function client(sim: PlcSim, mode: MessageSecurityMode, policy: SecurityPolicy) {
  const cm = new OPCUACertificateManager({ rootFolder: join(PKI, 'client'), automaticallyAcceptUnknownCertificate: true });
  await cm.initialize();
  const c = OPCUAClient.create({
    securityMode: mode,
    securityPolicy: policy,
    endpointMustExist: false,
    clientCertificateManager: cm,
    connectionStrategy: { maxRetry: 0, initialDelay: 100, maxDelay: 200 },
  });
  await c.connect(sim.endpointUrl);
  return { c, cm };
}

describe('plcsim', () => {
  let sim: PlcSim;
  beforeAll(async () => {
    sim = await startPlcSim({ port: await freePort(), pkiDir: join(PKI, 'server'), password: 'pw-test' });
  }, 60_000);
  afterAll(async () => {
    await sim?.stop();
  });

  it('builds S7-style node ids from the TIA fixture', () => {
    const vars = buildVariables(loadFixtureModel());
    const ids = vars.map((v) => v.identifier);
    expect(ids).toContain('"Start_PB"');
    expect(ids).toContain('"Plant_Data"."Conveyor"."Running"');
    expect(ids).toContain('"Motor_1_DB"."Running"');
    expect(vars.find((v) => v.key === 'tag:Level_Raw')?.folder).toBe('Inputs');
    expect(vars.find((v) => v.key === 'tag:Motor_Run')?.folder).toBe('Outputs');
    expect(vars.find((v) => v.key === 'db:Plant_Data.Pump_Speed')?.type).toBe('Real');
  });

  it('simulation is deterministic per seed and raises the motor fault', () => {
    const a = new ProcessSim(7);
    const b = new ProcessSim(7);
    const evA: string[] = [];
    for (let i = 0; i < 2000; i++) evA.push(...a.step().map((e) => `${i}:${e.id}:${e.active}`));
    for (let i = 0; i < 2000; i++) b.step();
    expect(a.values.get('tag:Level_Raw')).toBe(b.values.get('tag:Level_Raw'));
    expect(evA.some((e) => e.includes('ALM-1001:true'))).toBe(true);
    expect(evA.some((e) => e.includes('ALM-1001:false'))).toBe(true);
  });

  it('serves ns=3;s="Motor_Run" over SignAndEncrypt with the read-only user; values change; nodes are not writable', async () => {
    const { c, cm } = await client(sim, MessageSecurityMode.SignAndEncrypt, SecurityPolicy.Basic256Sha256);
    let session: ClientSession | undefined;
    try {
      session = await c.createSession({ type: UserTokenType.UserName, userName: 'technician-ro', password: 'pw-test' });
      const nsArray = (await session.read({ nodeId: 'i=2255', attributeId: AttributeIds.Value })).value.value as string[];
      expect(nsArray[3]).toBe('http://www.siemens.com/simatic-s7-opcua');

      const run = await session.read({ nodeId: 'ns=3;s="Motor_Run"', attributeId: AttributeIds.Value });
      expect(run.statusCode.isGood()).toBe(true);
      expect(typeof run.value.value).toBe('boolean');
      const db = await session.read({ nodeId: 'ns=3;s="Plant_Data"."Conveyor"."Running"', attributeId: AttributeIds.Value });
      expect(db.statusCode.isGood()).toBe(true);

      const acc = await session.read({ nodeId: 'ns=3;s="Motor_Run"', attributeId: AttributeIds.UserAccessLevel });
      expect((acc.value.value as number) & 0x02).toBe(0);

      const l1 = (await session.read({ nodeId: 'ns=3;s="Level_Raw"', attributeId: AttributeIds.Value })).value.value;
      await new Promise((r) => setTimeout(r, 800));
      const l2 = (await session.read({ nodeId: 'ns=3;s="Level_Raw"', attributeId: AttributeIds.Value })).value.value;
      expect(l2).not.toBe(l1);

      // the simulator itself refuses writes to read-only nodes
      const st = await session.write({
        nodeId: 'ns=3;s="Motor_Run"',
        attributeId: AttributeIds.Value,
        value: { value: { dataType: DataType.Boolean, value: true } },
      });
      expect(st.isGood()).toBe(false);
      expect([StatusCodes.BadNotWritable, StatusCodes.BadUserAccessDenied]).toContainEqual(st);
    } finally {
      await session?.close().catch(() => undefined);
      await c.disconnect();
      await cm.dispose();
    }
  });

  it('serves the "Technician_Checksum" DB as 8-byte arrays and changes it on setChecksum (simulated download)', async () => {
    const vars = buildVariables(loadFixtureModel());
    expect(vars.find((v) => v.key === 'db:Technician_Checksum.Standard')).toMatchObject({ type: 'ByteArray', length: 8 });
    expect(vars.find((v) => v.key === 'db:Technician_Checksum.StatusSafety')?.type).toBe('Word');
    const { c, cm } = await client(sim, MessageSecurityMode.SignAndEncrypt, SecurityPolicy.Basic256Sha256);
    const hex = (v: unknown) => Buffer.from(v as Uint8Array).toString('hex');
    try {
      const session = await c.createSession({ type: UserTokenType.UserName, userName: 'technician-ro', password: 'pw-test' });
      const read = async (m: string) => (await session.read({ nodeId: `ns=3;s="Technician_Checksum"."${m}"`, attributeId: AttributeIds.Value })).value;
      const std = await read('Standard');
      expect(std.dataType).toBe(DataType.Byte);
      expect((std.value as Uint8Array).length).toBe(8);
      expect(hex(std.value)).toBe(DEFAULT_CHECKSUM.standard);
      expect(hex((await read('Safety')).value)).toBe(DEFAULT_CHECKSUM.safety);
      sim.setChecksum('0102030405060708');
      expect(hex((await read('Standard')).value)).toBe('0102030405060708');
      expect(hex((await read('Safety')).value)).toBe(DEFAULT_CHECKSUM.safety);
      expect(sim.checksum()).toEqual({ standard: '0102030405060708', safety: DEFAULT_CHECKSUM.safety });
      expect(() => sim.setChecksum('xyz')).toThrow();
      sim.setChecksum(DEFAULT_CHECKSUM.standard);
      await session.close();
    } finally {
      await c.disconnect();
      await cm.dispose();
    }
  });

  it('accepts Aes128_Sha256_RsaOaep as well', async () => {
    const { c, cm } = await client(sim, MessageSecurityMode.SignAndEncrypt, SecurityPolicy.Aes128_Sha256_RsaOaep);
    try {
      const s = await c.createSession({ type: UserTokenType.UserName, userName: 'technician-ro', password: 'pw-test' });
      await s.close();
    } finally {
      await c.disconnect();
      await cm.dispose();
    }
  });

  it('refuses anonymous and wrong passwords', async () => {
    const { c, cm } = await client(sim, MessageSecurityMode.SignAndEncrypt, SecurityPolicy.Basic256Sha256);
    try {
      await expect(c.createSession()).rejects.toThrow();
      await expect(c.createSession({ type: UserTokenType.UserName, userName: 'technician-ro', password: 'wrong' })).rejects.toThrow();
    } finally {
      await c.disconnect();
      await cm.dispose();
    }
  });

  it('refuses SecurityMode None', async () => {
    let ok = false;
    try {
      const { c, cm } = await client(sim, MessageSecurityMode.None, SecurityPolicy.None);
      try {
        const s = await c.createSession({ type: UserTokenType.UserName, userName: 'technician-ro', password: 'pw-test' });
        ok = true;
        await s.close();
      } catch {
        /* expected */
      } finally {
        await c.disconnect();
        await cm.dispose();
      }
    } catch {
      /* channel refused: expected */
    }
    expect(ok).toBe(false);
  });
});
