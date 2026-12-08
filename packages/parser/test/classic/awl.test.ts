import { describe, expect, it } from 'vitest';
import { parseStlSource } from '../../src/classic/awl.js';
import { parseSymbolTable } from '../../src/classic/sdf.js';
import { fixtureFile, newContext, textFile } from './fixture.js';

function parseFixture() {
  const ctx = newContext();
  parseSymbolTable(ctx, fixtureFile('Symbols.sdf', 'classic-symbols'));
  parseStlSource(ctx, fixtureFile('Sources/Blocks.awl', 'classic-stl-source'));
  return ctx;
}

describe('parseStlSource (fixture Blocks.awl)', () => {
  const ctx = parseFixture();
  const byId = (id: string) => ctx.model.blocks.find((b) => b.id === id)!;

  it('reads every block with numbers from the symbol table and symbolic names', () => {
    expect(ctx.model.blocks.map((b) => b.id).sort()).toEqual(
      ['DB1', 'DB11', 'DB3', 'DB5', 'FB1', 'FB10', 'FC7', 'FC9', 'OB1', 'UDT1'].sort(),
    );
    expect(byId('FB10').name).toBe('Motor_FB');
    expect(byId('FB1').name).toBe('Line_FB'); // numeric header, name from the symbol table
    expect(byId('FC9').name).toBe('FC9'); // no symbol
    expect(ctx.model.diagnostics.filter((d) => d.severity !== 'info')).toEqual([]);
  });

  it('reads header fields', () => {
    const fb = byId('FB10');
    expect(fb).toMatchObject({ kind: 'FB', number: 10, title: 'Motor control', author: 'LP', family: 'Motors', version: '1.2', language: 'STL', protected: false, safety: false });
    expect(fb.comment).toBe('Start/stop of one conveyor motor with run-on timer.');
  });

  it('reads the interface with comments, initial values, UDT and FB types', () => {
    const fb = byId('FB10');
    const input = fb.interface.find((s) => s.section === 'Input')!;
    expect(input.members.map((m) => m.name)).toEqual(['Start', 'Stop', 'RunOn']);
    expect(input.members[2]).toMatchObject({ datatype: 'TIME', initial: 'T#5S', comment: 'Run-on time' });
    const stat = fb.interface.find((s) => s.section === 'Static')!;
    expect(stat.members.map((m) => `${m.name}:${m.datatype}`)).toEqual(['Data:"MotorData"', 'RunOnTimer:SFB 4']);
    expect(fb.interface.find((s) => s.section === 'Temp')!.members[0]!.name).toBe('tmpStop');
  });

  it('reads global DB structure, nested STRUCT, ARRAY and actual values', () => {
    const db = byId('DB3');
    expect(db).toMatchObject({ name: 'Data_DB', language: 'DB', title: 'Shared data' });
    const m = db.interface[0]!;
    expect(m.section).toBe('None');
    expect(m.members.map((x) => `${x.name}:${x.datatype}`)).toEqual(['Count:INT', 'Setpoints:ARRAY[0..9] OF REAL', 'Motor:"MotorData"', 'Line:STRUCT']);
    expect(m.members[0]).toMatchObject({ initial: '5', comment: 'Parts counted' });
    expect(m.members[3]!.members!.map((x) => x.name)).toEqual(['Enabled', 'Mode']);
    expect(m.members[3]!.members![1]!.initial).toBe('2');
  });

  it('links instance DBs to their FB and copies the interface', () => {
    expect(byId('DB11')).toMatchObject({ name: 'Motor_DB', instanceOf: 'FB10' });
    expect(byId('DB1').instanceOf).toBe('FB1');
    const sections = byId('DB11').interface.map((s) => s.section);
    expect(sections).toEqual(['Input', 'Output', 'Static']);
    expect(byId('DB11').interface[0]!.members[2]!.initial).toBe('T#10S');
  });

  it('reads UDTs', () => {
    expect(byId('UDT1')).toMatchObject({ name: 'MotorData', language: 'UDT' });
    expect(byId('UDT1').interface[0]!.members.map((m) => m.name)).toEqual(['Speed', 'Running', 'Faults']);
  });

  it('splits networks with title, comment, text body and accesses', () => {
    const fb = byId('FB10');
    expect(fb.networks).toHaveLength(3);
    const n1 = fb.networks[0]!;
    expect(n1).toMatchObject({ index: 1, title: 'Start/stop latch', comment: 'Latch the motor while Stop is healthy.', language: 'STL' });
    expect(n1.body).toEqual({ kind: 'text', text: 'A(    ;\nO     #Start;\nO     #Running;\n) ;\nA     #Stop;\n=     #Running;' });
    expect(n1.accesses.find((a) => a.kind === 'write')).toMatchObject({ operand: { kind: 'local', name: 'Running' }, line: 6 });
  });

  it('uses callee interfaces for parameter directions (multi-instance and SFB)', () => {
    const timer = byId('FB10').networks[1]!.accesses;
    expect(timer.map((a) => `${a.kind} ${a.operand.name}`)).toEqual(['call RunOnTimer', 'read Running', 'read RunOn', 'write Data.Running']);
    const line = byId('FB1').networks[0]!.accesses;
    expect(line.map((a) => `${a.kind} ${a.operand.name}`)).toEqual(['call Motor1', 'read Start_PB', 'read Stop_PB', 'write Motor1_Run']);
  });

  it('marks indirect addressing unresolved', () => {
    const fc = byId('FC7');
    const unresolved = fc.networks.flatMap((n) => n.accesses.filter((a) => a.unresolved));
    expect(unresolved.map((a) => `${a.kind} ${a.note}`)).toEqual([
      'open OPN DB indirect',
      'read register-indirect',
      'write register-indirect',
      'read memory-indirect',
      'readwrite pointer (P#)',
      'read ANY pointer',
      'write ANY pointer',
    ]);
  });

  it('keeps the interface of KNOW_HOW_PROTECT blocks but no networks', () => {
    const fc = byId('FC9');
    expect(fc.protected).toBe(true);
    expect(fc.networks).toEqual([]);
    expect(fc.interface[0]!.members[0]!.name).toBe('In1');
  });
});

describe('parseStlSource (inline sources)', () => {
  it('decodes Windows-1252 with CRLF (German mnemonics, Swedish comments)', () => {
    const ctx = newContext();
    parseSymbolTable(ctx, fixtureFile('Symbols.sdf', 'classic-symbols'));
    parseStlSource(ctx, fixtureFile('Sources/Alarm_DE.awl', 'classic-stl-source'));
    const fc = ctx.model.blocks[0]!;
    expect(fc).toMatchObject({ id: 'FC2', name: 'Alarm_FC', comment: 'Nödstopp och larm (å/ä/ö), deutsche Mnemonik' });
    expect(fc.networks[0]!.title).toBe('Nödstopp');
    expect(fc.networks[0]!.body.kind === 'text' && fc.networks[0]!.body.text.includes('\r')).toBe(false);
    const all = fc.networks.flatMap((n) => n.accesses.map((a) => `${a.kind} ${a.operand.address ?? a.operand.name}`));
    expect(all).toEqual([
      'read EStop',
      'read Clock_1Hz',
      'write %Q4.3',
      'read %I1.3',
      'write %T5',
      'read %T5',
      'write %M60.0',
      'read %I1.4',
      'readwrite %C3',
      'read %M60.0',
      'read %PIW256',
      'write %PQW256',
    ]);
  });

  it('handles FC return types, F-blocks, unknown symbols and code without NETWORK', () => {
    const ctx = newContext();
    const src = [
      'FUNCTION FC 3 : INT',
      'VAR_INPUT',
      '  a, b : INT ;',
      'END_VAR',
      'BEGIN',
      '      L     #a;',
      '      T     #RET_VAL;',
      'END_FUNCTION',
      'FUNCTION_BLOCK "F_Guard"',
      'BEGIN',
      'NETWORK',
      'TITLE =',
      '      A     I 0.0;',
      'END_FUNCTION_BLOCK',
    ].join('\r\n');
    // Without any symbol table (TIA sources) a missing block number is normal: no note.
    const bare = newContext();
    parseStlSource(bare, textFile('x.awl', 'classic-stl-source', src));
    expect(bare.model.diagnostics).toEqual([]);

    ctx.blockSymbols.set('Other_FB', { kind: 'FB', number: 1 });
    parseStlSource(ctx, textFile('x.awl', 'classic-stl-source', src));
    const [fc, fb] = ctx.model.blocks;
    expect(fc!.interface).toEqual([
      { section: 'Input', members: [{ name: 'a', datatype: 'INT' }, { name: 'b', datatype: 'INT' }] },
      { section: 'Return', members: [{ name: 'RET_VAL', datatype: 'INT' }] },
    ]);
    expect(fc!.networks).toHaveLength(1);
    expect(fb).toMatchObject({ id: 'FB:F_Guard', safety: true });
    expect(fb!.networks[0]!.title).toBeUndefined();
    expect(ctx.model.diagnostics.map((d) => d.code)).toEqual(['symbol-not-found']);
  });

  it('never throws on garbage and reports it', () => {
    const ctx = newContext();
    parseStlSource(ctx, textFile('bad.awl', 'classic-stl-source', 'FUNCTION_BLOCK FB 1\nVAR_INPUT\n  x : ;\n ??? \nBEGIN\nNETWORK\n  A I [\n'));
    expect(ctx.model.blocks).toHaveLength(1);
    expect(ctx.model.diagnostics.some((d) => d.code === 'unterminated-block')).toBe(true);
    const ctx2 = newContext();
    parseStlSource(ctx2, textFile('empty.awl', 'classic-stl-source', 'just text'));
    expect(ctx2.model.diagnostics[0]!.code).toBe('no-blocks');
  });
});
