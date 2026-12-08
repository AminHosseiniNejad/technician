import { describe, expect, it } from 'vitest';
import { parseExport } from '../../src/index.js';
import { loadFixture } from './fixture.js';

describe('parseExport on the Classic fixture project', () => {
  const model = parseExport(loadFixture());

  it('detects STEP 7 Classic and every file kind', () => {
    expect(model.source.tool).toBe('step7-classic');
    expect(model.source.files.map((f) => f.kind).sort()).toEqual(
      ['classic-hardware', 'classic-message-texts', 'classic-scl-source', 'classic-stl-source', 'classic-stl-source', 'classic-symbols'].sort(),
    );
  });

  it('has blocks with numbers and symbolic names from all sources', () => {
    expect(model.blocks.map((b) => `${b.id}=${b.name}`)).toEqual([
      'OB1=Main',
      'FB1=Line_FB',
      'FB10=Motor_FB',
      'FB20=Pump_FB',
      'FC2=Alarm_FC',
      'FC5=Scale_FC',
      'FC7=Recipe_FC',
      'FC9=FC9',
      'DB1=Line_DB',
      'DB3=Data_DB',
      'DB5=Recipes',
      'DB11=Motor_DB',
      'DB21=Pump_DB',
      'UDT1=MotorData',
    ]);
    const ob1 = model.blocks[0]!;
    const calls = ob1.networks.flatMap((n) => n.accesses.filter((a) => a.kind === 'call').map((a) => a.operand.name));
    expect(calls).toEqual(['FB1', 'DB1', 'Motor_FB', 'Motor_DB', 'Scale_FC', 'Pump_FB', 'Pump_DB', 'Alarm_FC', 'Recipe_FC', 'FC9']);
  });

  it('has tags with normalised addresses', () => {
    const addr = Object.fromEntries(model.tags.map((t) => [t.name, t.address]));
    expect(addr).toMatchObject({ Start_PB: '%I0.0', EStop: '%I0.2', Motor1_Run: '%Q4.0', Level_Raw: '%PIW256', Cycle_Count: '%C3', Recipe_No: '%MW10' });
  });

  it('has hardware and the CPU in model.plc', () => {
    expect(model.plc.cpuOrderNumber).toBe('6ES7315-2AH14-0AB0');
    expect(model.plc.firmware).toBe('V3.3');
    expect(model.hardware.filter((h) => h.type === 'io')).toHaveLength(5);
  });

  it('marks indirect accesses as unresolved', () => {
    const unresolved = model.blocks.flatMap((b) => b.networks.flatMap((n) => n.accesses.filter((a) => a.unresolved).map((a) => `${b.id} ${a.kind} ${a.note}`)));
    expect(unresolved).toContain('FC7 open OPN DB indirect');
    expect(unresolved).toContain('FC7 write register-indirect');
    expect(unresolved).toContain('FC7 write ANY pointer');
    expect(unresolved).toContain('FB20 write WORD_TO_BLOCK_DB');
    // Every unresolved access carries a note.
    expect(model.blocks.flatMap((b) => b.networks.flatMap((n) => n.accesses)).filter((a) => a.unresolved && !a.note)).toEqual([]);
  });

  it('has alarm texts and no error diagnostics', () => {
    expect(model.alarms.length).toBe(4);
    expect(model.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(model.diagnostics.filter((d) => d.severity === 'warning')).toEqual([]);
  });
});
