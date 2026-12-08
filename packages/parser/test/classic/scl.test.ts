import { describe, expect, it } from 'vitest';
import { parseSclSource } from '../../src/classic/scl.js';
import { parseSymbolTable } from '../../src/classic/sdf.js';
import { fixtureFile, newContext, textFile } from './fixture.js';

describe('parseSclSource (fixture Pump.scl)', () => {
  const ctx = newContext();
  parseSymbolTable(ctx, fixtureFile('Symbols.sdf', 'classic-symbols'));
  parseSclSource(ctx, fixtureFile('Sources/Pump.scl', 'classic-scl-source'));
  const byId = (id: string) => ctx.model.blocks.find((b) => b.id === id)!;

  it('reads FC, FB and instance DB', () => {
    expect(ctx.model.blocks.map((b) => b.id)).toEqual(['FC5', 'FB20', 'DB21']);
    expect(byId('FC5')).toMatchObject({ name: 'Scale_FC', title: 'Scale raw value', version: '1.0', language: 'SCL' });
    expect(byId('FB20')).toMatchObject({ name: 'Pump_FB', title: 'Pump control' });
    expect(byId('DB21')).toMatchObject({ name: 'Pump_DB', instanceOf: 'FB20', language: 'DB' });
    expect(ctx.model.diagnostics).toEqual([]);
  });

  it('reads CONST, return type and (* *) / // comments in declarations', () => {
    const fc = byId('FC5');
    expect(fc.interface.map((s) => s.section)).toEqual(['Input', 'Temp', 'Constant', 'Return']);
    expect(fc.interface[0]!.members[0]).toMatchObject({ name: 'Raw', datatype: 'INT', comment: 'Raw analog value' });
    expect(fc.interface[2]!.members[0]).toMatchObject({ name: 'RAW_MAX', initial: '27648' });
  });

  it('puts the code in one SCL network with accesses using bare local names', () => {
    const fb = byId('FB20');
    expect(fb.networks).toHaveLength(1);
    const n = fb.networks[0]!;
    expect(n).toMatchObject({ index: 1, language: 'SCL' });
    expect(n.body.kind === 'text' && n.body.text.startsWith('Delay(IN := Level > 80.0')).toBe(true);
    const acc = n.accesses.map((a) => `${a.line} ${a.kind} ${a.operand.kind}:${a.operand.address ?? a.operand.name ?? a.operand.raw}${a.unresolved ? '!' : ''}`);
    expect(acc).toContain('1 call local:Delay');
    expect(acc).toContain('1 read local:Level'); // SFB4 IN is an input
    expect(acc).toContain('2 write local:Run');
    expect(acc).toContain('9 write symbol:Pump_Speed');
    expect(acc).toContain('11 write address:%M30.1');
    expect(acc).toContain('12 write address:%MW32');
    expect(acc).toContain('7 read indirect:DB5.DW[i]!');
    expect(acc).toContain('10 write indirect:WORD_TO_BLOCK_DB(Recipe_No).DW[0]!');
  });

  it('assigning the FC name writes the return value', () => {
    const acc = byId('FC5').networks[0]!.accesses;
    expect(acc.find((a) => a.kind === 'write' && a.operand.name === 'Scale_FC')).toMatchObject({ operand: { kind: 'local' }, line: 5 });
  });
});

describe('parseSclSource (inline)', () => {
  it('handles symbolic block names, UDT TYPE, global DB and FB.DB calls', () => {
    const ctx = newContext();
    ctx.blockSymbols.set('Motor_FB', { kind: 'FB', number: 10 });
    const src = [
      'TYPE UDT 7',
      '  STRUCT',
      '    a : INT;',
      '  END_STRUCT',
      'END_TYPE',
      'DATA_BLOCK DB 30',
      '  STRUCT x : BOOL := TRUE; END_STRUCT',
      'BEGIN',
      '  x := FALSE;',
      'END_DATA_BLOCK',
      'FUNCTION_BLOCK "Motor_FB"',
      'VAR_INPUT Start : BOOL; END_VAR',
      'BEGIN',
      'END_FUNCTION_BLOCK',
      'ORGANIZATION_BLOCK OB1',
      'VAR_TEMP info : ARRAY[0..19] OF BYTE; END_VAR',
      'BEGIN',
      '  "Motor_FB".DB11(Start := DB30.x);',
      'END_ORGANIZATION_BLOCK',
    ].join('\n');
    parseSclSource(ctx, textFile('a.scl', 'classic-scl-source', src));
    expect(ctx.model.blocks.map((b) => b.id)).toEqual(['UDT7', 'DB30', 'FB10', 'OB1']);
    expect(ctx.model.blocks[1]!.interface[0]!.members[0]!.initial).toBe('FALSE');
    const ob = ctx.model.blocks[3]!;
    expect(ob.networks[0]!.accesses.map((a) => `${a.kind} ${a.operand.kind}:${a.operand.db ?? ''}${a.operand.name}`)).toEqual([
      'call block:Motor_FB',
      'call block:DB11',
      'read db-member:DB30x',
    ]);
  });
});
