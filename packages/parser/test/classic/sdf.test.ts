import { describe, expect, it } from 'vitest';
import { parseSymbolTable } from '../../src/classic/sdf.js';
import { fixtureFile, newContext, textFile } from './fixture.js';

describe('parseSymbolTable', () => {
  it('reads the .sdf fixture: block symbols, tags with normalised addresses, Windows-1252 comments', () => {
    const ctx = newContext();
    parseSymbolTable(ctx, fixtureFile('Symbols.sdf', 'classic-symbols'));
    expect(ctx.blockSymbols.get('Motor_FB')).toEqual({ kind: 'FB', number: 10 });
    expect(ctx.blockSymbols.get('MotorData')).toEqual({ kind: 'UDT', number: 1 });
    expect(ctx.blockSymbols.get('BLKMOV')).toEqual({ kind: 'SFC', number: 20 });
    expect(ctx.blockSymbols.has('Test_VAT')).toBe(false);
    const tag = (n: string) => ctx.model.tags.find((t) => t.name === n);
    expect(tag('Start_PB')).toEqual({ name: 'Start_PB', address: '%I0.0', datatype: 'BOOL', comment: 'Start button', table: 'Symbols' });
    expect(tag('Motor1_Run')!.address).toBe('%Q4.0');
    expect(tag('Level_Raw')!.address).toBe('%PIW256');
    expect(tag('Pump_Speed')!.address).toBe('%PQW256');
    expect(tag('Cycle_Count')).toMatchObject({ address: '%C3', datatype: 'COUNTER' });
    expect(tag('Delay_T')).toMatchObject({ address: '%T5', datatype: 'TIMER' });
    expect(tag('EStop')!.comment).toBe('Nödstopp, öppnande kontakt');
    expect(ctx.model.tags).toHaveLength(13);
    expect(ctx.model.diagnostics).toEqual([]);
  });

  it('reads the fixed-width ASCII (.asc) format', () => {
    const row = (s: string, a: string, t: string, c: string) => `126,${s.padEnd(24)}${a.padEnd(12)}${t.padEnd(10)}${c.padEnd(80)}`;
    const ctx = newContext();
    parseSymbolTable(ctx, textFile('s.asc', 'classic-symbols', [row('Valve', 'A       5.0', 'BOOL', 'Valve open'), row('Pump_FB', 'FB     20', 'FB     20', '')].join('\r\n')));
    expect(ctx.model.tags).toEqual([{ name: 'Valve', address: '%Q5.0', datatype: 'BOOL', comment: 'Valve open', table: 'Symbols' }]);
    expect(ctx.blockSymbols.get('Pump_FB')).toEqual({ kind: 'FB', number: 20 });
  });

  it('reports unreadable files and bad addresses without throwing', () => {
    const ctx = newContext();
    parseSymbolTable(ctx, textFile('s.seq', 'classic-symbols', 'E 0.0\tStart\tcomment\n'));
    expect(ctx.model.diagnostics.map((d) => [d.severity, d.code])).toEqual([['info', 'symbols-format-unknown']]);
    const ctx2 = newContext();
    parseSymbolTable(ctx2, textFile('s.sdf', 'classic-symbols', '"Odd","XYZ 1","BOOL",""'));
    expect(ctx2.model.tags[0]).toMatchObject({ name: 'Odd', datatype: 'BOOL' });
    expect(ctx2.model.tags[0]!.address).toBeUndefined();
    expect(ctx2.model.diagnostics[0]!.code).toBe('bad-address');
  });
});
