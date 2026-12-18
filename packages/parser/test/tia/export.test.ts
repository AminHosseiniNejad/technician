import { describe, expect, it } from 'vitest';
import type { GraphBody, TextBody } from '@technician/program-model';
import { parseExport } from '../../src/index.js';
import { loadFixtureFolder } from './helpers.js';

describe('parseExport: TIA Portal project (conveyor-pump-line)', () => {
  const model = parseExport(loadFixtureFolder());
  const block = (id: string) => model.blocks.find((b) => b.id === id)!;

  it('detects the tool and version', () => {
    expect(model.source.tool).toBe('tia-portal');
    expect(model.source.toolVersion).toBe('TIA Portal V18');
    expect(model.source.files.map((f) => f.kind).sort()).toEqual([
      'aml-hardware',
      ...Array(9).fill('simaticml-block'), // 8 program blocks + Technician_Checksum (v0.6 drift check DB)
      'simaticml-type',
      'tia-tag-table',
      ...Array(7).fill('unknown'), // v0.7 synthetic HMI_1 (no HMI SourceFileKind; README.md is ignored)
    ]);
  });

  it('has no error or warning diagnostics (except the deliberately unresolved HMI tag)', () => {
    expect(model.diagnostics.filter((d) => d.severity !== 'info').map((d) => d.code)).toEqual(['hmi-unresolved-tag']);
  });

  it('lists all blocks with kinds and languages', () => {
    expect(model.blocks.map((b) => `${b.id}:${b.name}:${b.language}`)).toEqual([
      'OB1:Main:LAD',
      'FB1:Main_Safety:LAD',
      'FB10:Motor_FB:LAD',
      'FB20:Pump_Ctrl:SCL',
      'FC30:Scale_FC:STL',
      'FC40:Alarm_FC:FBD',
      'DB1:Plant_Data:DB',
      'DB10:Motor_1_DB:DB',
      'DB900:Technician_Checksum:DB',
      'UDT:MotorData:MotorData:UDT',
    ]);
    expect(model.blocks.filter((b) => b.safety).map((b) => b.id)).toEqual(['FB1']);
    expect(block('DB10').instanceOf).toBe('Motor_FB');
  });

  it('builds the LAD graph of the motor latch network', () => {
    const body = block('FB10').networks[0]!.body as GraphBody;
    expect(body.kind).toBe('graph');
    expect(body.parts).toHaveLength(6);
    expect(body.wires).toHaveLength(11);
    expect(body.wires.filter((w) => w.from.kind === 'powerrail')).toHaveLength(1);
    const coilWire = body.wires.find((w) => w.to.some((e) => e.kind === 'pin' && e.part === '31' && e.pin === 'operand'))!;
    expect(coilWire.from).toMatchObject({ kind: 'operand', operand: { raw: '#Running' } });
  });

  it('classifies reads and writes for coils, box outputs and call parameters', () => {
    const all = model.blocks.flatMap((b) => b.networks.flatMap((n) => n.accesses.map((a) => ({ block: b.id, ...a }))));
    const writesOf = (name: string) => all.filter((a) => a.operand.name === name && (a.kind === 'write' || a.kind === 'readwrite')).map((a) => a.block);
    expect(writesOf('Running')).toEqual(['FB10']);
    expect(writesOf('Motor_Run')).toEqual(['OB1']);
    expect(writesOf('Drive_Speed')).toEqual(['FB10']);
    expect(writesOf('Alarm_Lamp')).toEqual(['FC40']);
    expect(writesOf('Safe_Enable')).toEqual(['FB1']);
    expect(writesOf('Start_PB')).toEqual([]);
    expect(all.find((a) => a.operand.name === 'StartCount')).toMatchObject({ kind: 'readwrite', operand: { kind: 'db-member', db: 'Plant_Data' } });
  });

  it('exposes the call tree through Call parts and call accesses', () => {
    const calls = block('OB1').networks.flatMap((n) => (n.body as GraphBody).parts.filter((p) => p.name === 'Call').map((p) => p.call!));
    expect(calls.map((c) => `${c.blockKind}:${c.block}:${c.instance?.raw ?? ''}`)).toEqual([
      'FB:Motor_FB:"Motor_1_DB"',
      'FB:Pump_Ctrl:"Pump_1_DB"',
      'FC:Scale_FC:',
      'FC:Alarm_FC:',
    ]);
    const callAccesses = block('OB1').networks.flatMap((n) => n.accesses.filter((a) => a.kind === 'call').map((a) => a.operand.name));
    expect(callAccesses).toEqual(['Motor_FB', 'Pump_Ctrl', 'Scale_FC', 'Alarm_FC']);
  });

  it('rebuilds SCL and STL network text', () => {
    expect((block('FB20').networks[0]!.body as TextBody).text).toContain('IF #Enable AND NOT "Level_Low" THEN');
    expect((block('FC30').networks[0]!.body as TextBody).text.split('\n')).toHaveLength(7);
  });

  it('reads tags with normalised addresses', () => {
    expect(model.tags).toHaveLength(14);
    expect(model.tags.find((t) => t.name === 'Level_Raw')).toMatchObject({ address: '%IW64', table: 'Machine IO' });
  });

  it('reads hardware and fills PLC info from the CPU', () => {
    expect(model.plc).toEqual({ cpuOrderNumber: '6ES7515-2AM02-0AB0', firmware: 'V2.9', name: 'PLC_1' });
    expect(model.hardware.filter((h) => h.type === 'io')).toHaveLength(5);
    expect(model.hardware.find((h) => h.type === 'im')!.orderNumber).toBe('6ES7155-6AU01-0BN0');
  });
});
