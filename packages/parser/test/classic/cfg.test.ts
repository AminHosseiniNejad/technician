import { describe, expect, it } from 'vitest';
import { parseHardwareConfig } from '../../src/classic/cfg.js';
import { fixtureFile, newContext, textFile } from './fixture.js';

describe('parseHardwareConfig', () => {
  const ctx = newContext();
  parseHardwareConfig(ctx, fixtureFile('Hardware/Station.cfg', 'classic-hardware'));
  const hw = ctx.model.hardware;
  const bySlot = (slot: number, net?: string) => hw.find((h) => h.slot === slot && (net ? h.networkAddress === net : h.rack === 0))!;

  it('reads the central rack with types, order numbers and I/O addresses', () => {
    expect(bySlot(1)).toMatchObject({ type: 'ps', orderNumber: '6ES7307-1EA01-0AA0', name: 'PS 307 5A', station: 'Conveyor_PLC' });
    expect(bySlot(2)).toMatchObject({ type: 'cpu', orderNumber: '6ES7315-2AH14-0AB0', firmware: 'V3.3', rack: 0 });
    expect(bySlot(4)).toMatchObject({ type: 'io', addresses: [{ area: 'I', start: 0, length: 4 }] });
    expect(bySlot(5)).toMatchObject({ type: 'io', addresses: [{ area: 'Q', start: 4, length: 4 }] });
    expect(bySlot(6)).toMatchObject({ type: 'io', orderNumber: '6ES7331-7KF02-0AB0', addresses: [{ area: 'I', start: 256, length: 16 }] });
  });

  it('reads the ET 200M on PROFIBUS as head plus modules', () => {
    const head = hw.find((h) => h.type === 'im')!;
    expect(head).toMatchObject({ orderNumber: '6ES7153-1AA03-0XB0', networkAddress: '3' });
    expect(bySlot(4, '3')).toMatchObject({ parentId: head.id, type: 'io', addresses: [{ area: 'I', start: 10, length: 2 }] });
    expect(bySlot(5, '3')).toMatchObject({ parentId: head.id, addresses: [{ area: 'Q', start: 10, length: 2 }] });
    expect(new Set(hw.map((h) => h.id)).size).toBe(hw.length);
  });

  it('fills the PLC info from the CPU', () => {
    expect(ctx.model.plc).toEqual({ cpuOrderNumber: '6ES7315-2AH14-0AB0', firmware: 'V3.3', name: 'Conveyor_PLC' });
    expect(ctx.model.diagnostics).toEqual([]);
  });

  it('is forgiving with unknown content', () => {
    const c = newContext();
    parseHardwareConfig(c, textFile('x.cfg', 'classic-hardware', 'garbage\nRACK x\n"unterminated\n'));
    expect(c.model.hardware).toEqual([]);
    expect(c.model.diagnostics[0]!.code).toBe('no-hardware');
    const c2 = newContext();
    parseHardwareConfig(c2, textFile('y.cfg', 'classic-hardware', 'RACK 0, SLOT 3, "6GK7 343-1EX30-0XE0", "CP 343-1"\nIOSUBSYSTEM 100, IOADDRESS 1, "6ES7 155-6AU00-0BN0", "IM155-6PN ST"\n'));
    expect(c2.model.hardware.map((h) => h.type)).toEqual(['cp', 'im']);
  });
});
