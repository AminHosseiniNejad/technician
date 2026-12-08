import { describe, expect, it } from 'vitest';
import type { Access } from '@technician/program-model';
import { analyzeScl } from '../../src/text/scl.js';

function brief(acc: Access[]): string[] {
  return acc.map((a) => {
    const o = a.operand;
    const target = o.kind === 'address' ? o.address : o.kind === 'indirect' ? `?${o.raw}` : `${o.kind}:${o.db ? o.db + '.' : ''}${o.name}`;
    return `${a.line} ${a.kind} ${target}${a.unresolved ? ` !${a.note}` : ''}`;
  });
}

describe('analyzeScl: assignments and expressions', () => {
  it('writes the target and reads every operand of the expression', () => {
    const text = '#Out := #a AND NOT "Start_PB" OR %I0.1;\n"Data_DB".Motor.Speed := #Speed * 2.0 + 16#FF;';
    expect(brief(analyzeScl(text))).toEqual([
      '1 write local:Out',
      '1 read local:a',
      '1 read symbol:Start_PB',
      '1 read %I0.1',
      '2 write db-member:Data_DB.Motor.Speed',
      '2 read local:Speed',
    ]);
  });

  it('compound assignment is readwrite; array indices are read', () => {
    expect(brief(analyzeScl('#Count += 1;\n#Buf[#i + 1] := "DB".x.y[#j];'))).toEqual([
      '1 readwrite local:Count',
      '2 write local:Buf',
      '2 read local:i',
      '2 read db-member:DB.x.y',
      '2 read local:j',
    ]);
  });

  it('ignores comments, strings, typed literals and region names', () => {
    const text = [
      'REGION Motor #x control',
      "  #s := 'text with #y and \"z\"'; // #c := 1;",
      '  (* #d := 2; *) /* #e := 3; */',
      '  #t := T#5s + TIME#1s;',
      'END_REGION',
    ].join('\n');
    expect(brief(analyzeScl(text))).toEqual(['2 write local:s', '4 write local:t']);
  });

  it('reads conditions of IF/ELSIF/WHILE/REPEAT/CASE and writes the FOR variable', () => {
    const text = [
      'IF #a > 1 THEN #b := TRUE; ELSIF #c THEN #b := FALSE; END_IF;',
      'WHILE #w DO EXIT; END_WHILE;',
      'REPEAT #n := #n - 1; UNTIL #n <= 0 END_REPEAT;',
      'CASE #state OF 1: #x := 0; 2..5: #x := 1; ELSE #x := 2; END_CASE;',
      'FOR #i := #lo TO #hi BY 2 DO #sum := #sum + #i; END_FOR;',
    ].join('\n');
    expect(brief(analyzeScl(text))).toEqual([
      '1 read local:a',
      '1 write local:b',
      '1 read local:c',
      '1 write local:b',
      '2 read local:w',
      '3 write local:n',
      '3 read local:n',
      '3 read local:n',
      '4 read local:state',
      '4 write local:x',
      '4 write local:x',
      '4 write local:x',
      '5 write local:i',
      '5 read local:lo',
      '5 read local:hi',
      '5 write local:sum',
      '5 read local:sum',
      '5 read local:i',
    ]);
  });

  it('Classic SCL: bare locals via localNames, absolute addresses without %', () => {
    const localNames = new Set(['Run', 'Buf']);
    const text = 'M10.1 := Run;\nMW12 := Buf[1];\nDB10.DBW2 := IW4;\nGlobalSym := T5;';
    expect(brief(analyzeScl(text, { localNames }))).toEqual([
      '1 write %M10.1',
      '1 read local:Run',
      '2 write %MW12',
      '2 read local:Buf',
      '3 write %DB10.DBW2',
      '3 read %IW4',
      '4 write symbol:GlobalSym',
      '4 read %T5',
    ]);
  });
});

describe('analyzeScl: calls', () => {
  it('instance calls: inputs read (when known), outputs written', () => {
    const paramDirection = (_c: string, p: string) => (p === 'IN' ? ('in' as const) : undefined);
    const text = '#Timer(IN := #start, PT := T#5s, Q => #done);\n"Motor_1_DB"(Start := "Start_PB", Running => "Run");';
    expect(brief(analyzeScl(text, { paramDirection }))).toEqual([
      '1 call local:Timer',
      '1 read local:start',
      '1 write local:done',
      '2 call block:Motor_1_DB',
      '2 readwrite symbol:Start_PB',
      '2 write symbol:Run',
    ]);
  });

  it('Classic FB.DB call form and TIA "DB".TON form', () => {
    const text = '"Motor_FB"."Motor_1_DB"(Start := TRUE);\nFB10.DB11();\n"IEC_Timer_0_DB".TON(IN := #x > 2, PT := T#1s);';
    expect(brief(analyzeScl(text))).toEqual([
      '1 call block:Motor_FB',
      '1 call block:Motor_1_DB',
      '2 call block:FB10',
      '2 call block:DB11',
      '3 call block:IEC_Timer_0_DB',
      '3 read local:x',
    ]);
  });

  it('function calls with return value; built-ins are not block calls', () => {
    const text = '#r := "Scale"(x := #raw + 1) + ABS(#d);\n#y := FC5(IN := 3);\n#z := INT_TO_REAL(#k) + LIMIT(MN := 0, IN := #v, MX := 10);';
    expect(brief(analyzeScl(text))).toEqual([
      '1 write local:r',
      '1 call block:Scale',
      '1 read local:raw',
      '1 read local:d',
      '2 write local:y',
      '2 call block:FC5',
      '3 write local:z',
      '3 read local:k',
      '3 read local:v',
    ]);
  });

  it('Classic SCL FC outputs assigned with := are written when the direction says so, readwrite otherwise', () => {
    const paramDirection = (c: string, p: string) => (c === 'Calc' && p === 'Result' ? ('out' as const) : undefined);
    const text = 'Calc(In1 := MW10, Result := MW12);\nOther(Value := MW14);\nBLKMOV(SRCBLK := #a, DSTBLK := #b);';
    expect(brief(analyzeScl(text, { paramDirection }))).toEqual([
      '1 call block:Calc',
      '1 readwrite %MW10',
      '1 write %MW12',
      '2 call block:Other',
      '2 readwrite %MW14',
      '3 read local:a',
      '3 write local:b',
    ]);
  });

  it('local function name in localNames is a local instance call', () => {
    expect(brief(analyzeScl('Delay(IN := Level);', { localNames: new Set(['Delay', 'Level']) }))).toEqual([
      '1 call local:Delay',
      '1 readwrite local:Level',
    ]);
  });
});

describe('analyzeScl: indirect access', () => {
  it('PEEK reads and POKE writes are unresolved', () => {
    const text = '#v := PEEK(area := 16#84, dbNumber := #db, byteOffset := #off);\nPOKE(area := 16#84, dbNumber := 10, byteOffset := #off, value := #v);';
    expect(brief(analyzeScl(text))).toEqual([
      '1 write local:v',
      '1 read local:db',
      '1 read local:off',
      '1 read ?PEEK(area := 16#84, dbNumber := #db, byteOffset := #off) !PEEK',
      '2 read local:off',
      '2 read local:v',
      '2 write ?POKE(area := 16#84, dbNumber := 10, byteOffset := #off, value := #v) !POKE',
    ]);
  });

  it('WORD_TO_BLOCK_DB, indexed DB/area access and pointer deref are unresolved', () => {
    const text = [
      'WORD_TO_BLOCK_DB(#n).DW(#i) := 0;',
      '#x := DB10.DW[#i];',
      'MW[#i] := 1;',
      '#p^ := 5;',
      '#q := #p^.Value;',
    ].join('\n');
    expect(brief(analyzeScl(text))).toEqual([
      '1 read local:n',
      '1 read local:i',
      '1 write ?WORD_TO_BLOCK_DB(#n).DW(#i) !WORD_TO_BLOCK_DB',
      '2 write local:x',
      '2 read ?DB10.DW[#i] !indexed DB address',
      '2 read local:i',
      '3 write ?MW[#i] !indexed absolute address',
      '3 read local:i',
      '4 write ?#p^ !pointer deref',
      '5 write local:q',
      '5 read ?#p^.Value !pointer deref',
    ]);
  });

  it('VariantPut writes through a VARIANT', () => {
    const acc = analyzeScl('VariantPut(SRC := #x, DST := #v);');
    expect(acc.some((a) => a.unresolved && a.kind === 'write' && a.note === 'VARIANT')).toBe(true);
  });
});
