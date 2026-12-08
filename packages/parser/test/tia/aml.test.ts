import { describe, expect, it } from 'vitest';
import { classifyHardware, parseAml } from '../../src/tia/aml.js';
import { fixtureFile, inlineFile, newCtx } from './helpers.js';

describe('parseAml', () => {
  const ctx = newCtx();
  const file = fixtureFile('Hardware/conveyor-pump-line.aml');
  parseAml(ctx, file);
  const hw = ctx.model.hardware;
  const byName = (n: string) => hw.find((h) => h.name === n)!;

  it('detects the file and produces no diagnostics', () => {
    expect(file.kind).toBe('aml-hardware');
    expect(ctx.model.diagnostics).toEqual([]);
    expect(ctx.model.source.toolVersion).toBe('TIA Portal V18');
  });

  it('lists stations and modules with parent, slot and type', () => {
    expect(hw.map((h) => `${h.name}|${h.type}|${h.slot ?? '-'}`)).toEqual([
      'S71500/ET200MP station_1|other|-',
      'PLC_1|cpu|1',
      'DI 32x24VDC HF_1|io|2',
      'DQ 32x24VDC/0.5A ST_1|io|3',
      'ET200SP station_1|other|-',
      'IO device_1|im|0',
      'DI 8x24VDC ST_1|io|1',
      'AI 4xI 2-/4-wire ST_1|io|2',
      'F-DI 8x24VDC HF_1|io|3',
      'Server module_1|other|4',
    ]);
    const station = byName('ET200SP station_1');
    expect(byName('DI 8x24VDC ST_1')).toMatchObject({ parentId: station.id, station: 'ET200SP station_1', rack: 0 });
  });

  it('reads the CPU order number, firmware and PROFINET name', () => {
    expect(byName('PLC_1')).toMatchObject({
      orderNumber: '6ES7515-2AM02-0AB0',
      firmware: 'V2.9',
      networkAddress: 'plc-1',
      comment: 'Line controller',
      station: 'S71500/ET200MP station_1',
    });
    expect(byName('IO device_1').networkAddress).toBe('et200sp-1');
    expect(ctx.model.plc).toEqual({ cpuOrderNumber: '6ES7515-2AM02-0AB0', firmware: 'V2.9', name: 'PLC_1' });
  });

  it('reads I/O address ranges (length in bits -> bytes)', () => {
    expect(byName('DI 32x24VDC HF_1').addresses).toEqual([{ area: 'I', start: 0, length: 4 }]);
    expect(byName('AI 4xI 2-/4-wire ST_1').addresses).toEqual([{ area: 'I', start: 64, length: 8 }]);
    expect(byName('F-DI 8x24VDC HF_1').addresses).toEqual([
      { area: 'I', start: 10, length: 6 },
      { area: 'Q', start: 10, length: 4 },
    ]);
  });

  it('classifies order numbers', () => {
    expect(classifyHardware('6ES7214-1AG40-0XB0', '')).toBe('cpu');
    expect(classifyHardware('6ES7315-2AH14-0AB0', '')).toBe('cpu');
    expect(classifyHardware('6ES7321-1BL00-0AA0', '')).toBe('io');
    expect(classifyHardware('6ES7153-1AA03-0XB0', '')).toBe('im');
    expect(classifyHardware('6EP1333-4BA00', '')).toBe('ps');
    expect(classifyHardware('6ES7505-0KA00-0AB0', '')).toBe('ps');
    expect(classifyHardware('6GK7543-1AX00-0XE0', '')).toBe('cp');
    expect(classifyHardware('6SL3210-1KE18-8UF1', '')).toBe('drive');
    expect(classifyHardware('6AV2124-0GC01-0AX0', '')).toBe('hmi');
    expect(classifyHardware('6ES7350-2AH01-0AE0', '')).toBe('fm');
    expect(classifyHardware(undefined, 'CPU 1516')).toBe('cpu');
  });

  it('is forgiving with unknown structures and bad XML', () => {
    const c1 = newCtx();
    parseAml(c1, inlineFile('x.aml', '<CAEXFile><InstanceHierarchy><InternalElement Name="Thing"><Attribute Name="Foo" /></InternalElement></InstanceHierarchy></CAEXFile>'));
    expect(c1.model.hardware).toEqual([]);
    expect(c1.model.diagnostics[0]).toMatchObject({ severity: 'warning', code: 'no-hardware' });
    const c2 = newCtx();
    parseAml(c2, inlineFile('x.aml', '<CAEXFile><InstanceHierarchy>'));
    expect(c2.model.diagnostics[0]).toMatchObject({ severity: 'error', code: 'bad-xml' });
  });

  it('reads CAEX 3.0 with a default namespace and RoleRequirements', () => {
    const c = newCtx();
    parseAml(
      c,
      inlineFile(
        'x.aml',
        `<CAEXFile SchemaVersion="3.0" xmlns="http://www.dke.de/CAEX"><InstanceHierarchy Name="P">
          <InternalElement ID="s" Name="Station"><RoleRequirements RefBaseRoleClassPath="AutomationProjectConfigurationRoleClassLib/Device" />
            <InternalElement ID="c" Name="CPU"><Attribute Name="TypeIdentifier"><Value>OrderNumber:6ES7 511-1AK02-0AB0/V2.8</Value></Attribute>
              <Attribute Name="PositionNumber"><Value>1</Value></Attribute></InternalElement>
          </InternalElement></InstanceHierarchy></CAEXFile>`,
      ),
    );
    expect(c.model.hardware[1]).toMatchObject({ id: 'c', type: 'cpu', orderNumber: '6ES7511-1AK02-0AB0', firmware: 'V2.8', slot: 1, parentId: 's' });
  });
});
