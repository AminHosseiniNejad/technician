import { describe, expect, it } from 'vitest';
import type { Access } from '@technician/program-model';
import { analyzeStl } from '../../src/text/stl.js';

/** Compact form: "line kind target [unresolved note]". */
function brief(acc: Access[]): string[] {
  return acc.map((a) => {
    const o = a.operand;
    const target = o.kind === 'address' ? o.address : o.kind === 'indirect' ? `?${o.raw}` : `${o.kind}:${o.name}`;
    return `${a.line} ${a.kind} ${target}${a.unresolved ? ` !${a.note}` : ''}`;
  });
}

describe('analyzeStl: bit logic and load/transfer', () => {
  it('reads English mnemonics with nesting, writes =/S/R and T', () => {
    const text = ['A(', 'O     I      0.0', 'O     #Running', ')', 'AN    "Stop_PB"', '=     Q      4.0', 'S     M     10.1', 'R     M     10.2', 'L     MW    10', 'T     DB3.DBW 2'].join('\n');
    expect(brief(analyzeStl(text))).toEqual([
      '2 read %I0.0',
      '3 read local:Running',
      '5 read symbol:Stop_PB',
      '6 write %Q4.0',
      '7 write %M10.1',
      '8 write %M10.2',
      '9 read %MW10',
      '10 write %DB3.DBW2',
    ]);
  });

  it('accepts German mnemonics and addresses', () => {
    const text = ['U     E      0.0', 'UN    M      0.1', 'O     A      4.1', '=     A      4.0', 'L     PEW  256', 'T     PAW  256'].join('\n');
    expect(brief(analyzeStl(text))).toEqual(['1 read %I0.0', '2 read %M0.1', '3 read %Q4.1', '4 write %Q4.0', '5 read %PIW256', '6 write %PQW256']);
  });

  it('ignores literals, accumulator instructions, comments and jump labels', () => {
    const text = [
      'L     100 // load a constant',
      'L     S5T#5S',
      'L     B#16#FF',
      'L     1.000000e+002',
      "L     'AB'",
      '+I',
      'TAK',
      'SPB   M001',
      'JCN   M002',
      'NOP   0',
      'M001: L     MW    2 // A I 9.9 is a comment',
      'M002: NOP   0',
    ].join('\n');
    expect(brief(analyzeStl(text))).toEqual(['11 read %MW2']);
  });

  it('handles edges, timers and counters', () => {
    const text = [
      'A     I      1.0',
      'FP    M     20.0',
      'L     S5T#2S',
      'SD    T      5',
      'SE    T      6',
      'SI    T      7',
      'FR    T      5',
      'A     T      5',
      'L     T      5',
      'LC    T      5',
      'R     T      5',
      'CU    C      3',
      'ZV    Z      4',
      'ZR    Z      4',
      'S     Z      4',
      'L     C      3',
    ].join('\n');
    expect(brief(analyzeStl(text))).toEqual([
      '1 read %I1.0',
      '2 readwrite %M20.0',
      '4 write %T5',
      '5 write %T6',
      '6 write %T7',
      '7 write %T5',
      '8 read %T5',
      '9 read %T5',
      '10 read %T5',
      '11 write %T5',
      '12 readwrite %C3',
      '13 readwrite %C4',
      '14 readwrite %C4',
      '15 write %C4',
      '16 read %C3',
    ]);
  });
});

describe('analyzeStl: DB registers', () => {
  it('resolves DBW after OPN DB and fully qualified access, forgets at labels and calls', () => {
    const text = [
      'OPN   DB    10',
      'L     DBW    2',
      'L     DB20.DBW 0',
      'T     DBW    4',
      'M1:   T     DBW    6',
      'OPN   DB    10',
      'CALL  FC     5',
      'T     DBX    0.0',
    ].join('\n');
    expect(brief(analyzeStl(text))).toEqual([
      '1 open block:DB10',
      '2 read %DB10.DBW2',
      '3 read %DB20.DBW0',
      '4 write %DB20.DBW4',
      '5 write %DBW6 !open DB unknown',
      '6 open block:DB10',
      '7 call block:FC5',
      '8 write %DBX0.0 !open DB unknown',
    ]);
  });

  it('resolves OPN "Symbol" through resolveBlock, and DI accesses through OPN DI', () => {
    const resolveBlock = (n: string) => (n === 'Recipes' ? { kind: 'DB' as const, number: 5 } : undefined);
    const text = ['OPN   "Recipes"', 'L     DBW    0', 'T     DIW    4', 'OPN   DI    11', 'T     DIW    4', 'CDB', 'T     DBW    8'].join('\n');
    expect(brief(analyzeStl(text, { resolveBlock }))).toEqual([
      '1 open block:Recipes',
      '2 read %DB5.DBW0',
      '3 write %DIW4 !instance DB (DI register)',
      '4 open block:DB11',
      '5 write %DB11.DBW4',
      '7 write %DB11.DBW8',
    ]);
  });
});

describe('analyzeStl: indirect addressing', () => {
  it('marks memory- and register-indirect accesses unresolved, stores as writes', () => {
    const text = [
      'L     MW [MD 10]',
      'T     DBW [AR1,P#0.0]',
      'A     I [#ptr]',
      'L     W [AR2,P#2.0]',
      '=     M [MD 30]',
    ].join('\n');
    expect(brief(analyzeStl(text))).toEqual([
      '1 read %MD10',
      '1 read ?MW [MD 10] !memory-indirect',
      '2 write ?DBW [AR1,P#0.0] !register-indirect',
      '3 read local:ptr',
      '3 read ?I [#ptr] !memory-indirect',
      '4 read ?W [AR2,P#2.0] !register-indirect',
      '5 read %MD30',
      '5 write ?M [MD 30] !memory-indirect',
    ]);
  });

  it('marks OPN DB indirect, pointers and address register loads', () => {
    const text = ['OPN   DB [MW 10]', 'L     DBW    0', 'LAR1  P#M 100.0', 'L     P##Data', 'LAR2  MD    20', 'TAR1  MD    24', '+AR1  P#2.0', 'L     P#4.0'].join('\n');
    expect(brief(analyzeStl(text))).toEqual([
      '1 read %MW10',
      '1 open ?DB [MW 10] !OPN DB indirect',
      '2 read %DBW0 !open DB unknown',
      '3 readwrite ?P#M 100.0 !pointer (P#)',
      '4 readwrite ?P##Data !pointer (P#)',
      '5 read %MD20',
      '6 write %MD24',
    ]);
  });

  it('marks indirect calls', () => {
    expect(brief(analyzeStl('UC    FC [MW 12]'))).toEqual(['1 read %MW12', '1 call ?FC [MW 12] !indirect call']);
  });
});

describe('analyzeStl: calls', () => {
  it('CALL FB with instance DB and parameters (source format)', () => {
    const text = ['CALL FB    10 , DB    11 (', '     Start                    := E      0.0,', '     RunOn                    := T#5S,', '     Running                  := A      4.0);', 'A     M      1.0'].join('\n');
    expect(brief(analyzeStl(text))).toEqual([
      '1 call block:FB10',
      '1 call block:DB11',
      '2 readwrite %I0.0',
      '4 readwrite %Q4.0',
      '5 read %M1.0',
    ]);
  });

  it('uses paramDirection for symbolic and multi-instance calls', () => {
    const dirs: Record<string, 'in' | 'out'> = { Start: 'in', Running: 'out' };
    const seen: string[] = [];
    const paramDirection = (callee: string, p: string) => {
      seen.push(callee);
      return dirs[p];
    };
    const text = [
      'CALL "Motor_FB" , "Motor_1_DB"',
      'Start := "Start_PB"',
      'Running := "Motor_Run"',
      'CALL #Motor2 (',
      '     Start := #Motor1.Running,',
      '     Running := Q 4.1);',
    ].join('\n');
    expect(brief(analyzeStl(text, { paramDirection }))).toEqual([
      '1 call block:Motor_FB',
      '1 call block:Motor_1_DB',
      '2 read symbol:Start_PB',
      '3 write symbol:Motor_Run',
      '4 call local:Motor2',
      '5 read local:Motor1.Running',
      '6 write %Q4.1',
    ]);
    expect(seen).toContain('Motor_FB');
    expect(seen).toContain('#Motor2');
  });

  it('SFC 20 BLKMOV with ANY pointers: unresolved, destination written', () => {
    const text = ['CALL  SFC   20 (', '     SRCBLK := P#DB5.DBX 0.0 BYTE 20,', '     RET_VAL := MW 18,', '     DSTBLK := P#DB3.DBX 2.0 BYTE 20);'].join('\n');
    expect(brief(analyzeStl(text))).toEqual([
      '1 call block:SFC20',
      '2 read ?P#DB5.DBX 0.0 BYTE 20 !ANY pointer',
      '3 write %MW18',
      '4 write ?P#DB3.DBX 2.0 BYTE 20 !ANY pointer',
    ]);
  });

  it('UC/CC calls and CALL without parameters', () => {
    expect(brief(analyzeStl(['UC    FC     3', 'CC    FB     4', 'CALL  "Alarm_FC"', 'A     I 0.0'].join('\n')))).toEqual([
      '1 call block:FC3',
      '2 call block:FB4',
      '3 call block:Alarm_FC',
      '4 read %I0.0',
    ]);
  });
});
