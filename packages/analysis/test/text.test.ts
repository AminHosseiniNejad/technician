import { describe, expect, it } from 'vitest';
import { networkText } from '../src/index.js';
import { block, model, textNet } from './build.js';
import { classicModel, tiaModel } from './fixtures.js';

function stl(src: string, members: string[] = []) {
  const m = model([block('FC1', [textNet('STL', src)], 'STL', members)]);
  return networkText(m, 'FC1')[0]!;
}
const lines = (...l: string[]) => l.join('\n');
const textsOf = (nt: ReturnType<typeof stl>) => nt.assignments.map((a) => a.text);

describe('STL: RLO simulation', () => {
  it('A / AN chain and several assignments from one RLO', () => {
    expect(textsOf(stl(lines('A "A"', 'AN "B"', '= "Q1"', '= "Q2"')))).toEqual(['"Q1" := "A" AND NOT "B"', '"Q2" := "A" AND NOT "B"']);
  });

  it('O binds weaker than A: A a, O b, A c = a OR (b AND c)', () => {
    expect(textsOf(stl(lines('A "A"', 'O "B"', 'A "C"', '= "Q"')))).toEqual(['"Q" := "A" OR "B" AND "C"']);
  });

  it('O alone splits AND groups', () => {
    expect(textsOf(stl(lines('A "A"', 'A "B"', 'O', 'A "C"', 'AN "D"', '= "Q"')))).toEqual(['"Q" := "A" AND "B" OR "C" AND NOT "D"']);
  });

  it('A( O O ) AN: classic seal-in', () => {
    const nt = stl(lines('A(', 'O "Start"', 'O "Run"', ')', 'AN "Stop"', '= "Run"'));
    expect(textsOf(nt)).toEqual(['"Run" := ("Start" OR "Run") AND NOT "Stop"']);
    expect(nt.notes).toEqual([]);
  });

  it('O( ) and AN( ) nesting', () => {
    expect(textsOf(stl(lines('A "A"', 'O(', 'A "B"', 'A "C"', ')', '= "Q"')))).toEqual(['"Q" := "A" OR "B" AND "C"']);
    expect(textsOf(stl(lines('A "A"', 'AN(', 'O "B"', 'O "C"', ')', '= "Q"')))).toEqual(['"Q" := "A" AND NOT ("B" OR "C")']);
  });

  it('S / R, FP, NOT, SET', () => {
    const nt = stl(lines('A "A"', 'S "Q"', 'A "B"', 'FP "M"', 'R "Q"', 'A "C"', 'O "D"', 'NOT', '= "N"', 'SET', '= "One"'));
    expect(nt.assignments.map((a) => [a.kind, a.text])).toEqual([
      ['S', 'SET "Q" IF "A"'],
      ['R', 'RESET "Q" IF P_TRIG("B")'],
      ['=', '"N" := NOT ("C" OR "D")'],
      ['=', '"One" := TRUE'],
    ]);
  });

  it('X / XN and comparisons', () => {
    expect(textsOf(stl(lines('A "A"', 'X "B"', '= "Q"')))).toEqual(['"Q" := "A" XOR "B"']);
    expect(textsOf(stl(lines('L #Level', 'L 80', '>I', 'A "Enable"', '= "High"'), ['Level']))).toEqual(['"High" := #Level > 80 AND "Enable"']);
  });

  it('German mnemonics (U, UN) and addresses from the parser (Classic fixture FC2)', () => {
    const nts = networkText(classicModel(), 'FC2');
    expect(textsOf(nts[0]!)).toEqual(['%Q4.3 := NOT "EStop" AND "Clock_1Hz"']);
    expect(nts[1]!.assignments.map((a) => a.text)).toEqual([
      '"Delay_T" := SE(IN := %I1.3, TV := S5T#2S)',
      'SET %M60.0 IF "Delay_T"',
      '"Cycle_Count" := CU(CU := %I1.4)',
    ]);
  });

  it('jumps make following assignments opaque with a note', () => {
    const nt = stl(lines('A "A"', 'JC M1', 'A "B"', '= "Q"', 'M1: NOP 0'));
    expect(nt.assignments[0]!.expr.op).toBe('opaque');
    expect(nt.notes.join(' ')).toMatch(/jump/i);
  });

  it('CALL parameters: outputs become call-outs (Classic FB10 timer, OB1 motor)', () => {
    const c = classicModel();
    expect(textsOf(networkText(c, 'FB10')[1]!)).toEqual(['#Data.Running := #RunOnTimer.Q(IN := #Running, PT := #RunOn)']);
    expect(textsOf(networkText(c, 'OB1')[1]!)).toEqual(['%Q4.4 := Motor_FB.Running(Start := %I1.0, Stop := %I1.1)']);
  });

  it('source carries per-line access annotations', () => {
    const nt = networkText(tiaModel(), 'FC30')[0]!;
    expect(nt.source).toContain('A "Level_Low"  // reads "Level_Low"');
    expect(nt.source).toContain('writes "Low_Level_Flag"');
    expect(textsOf(nt)).toEqual(['#Out := #In * 10', '"Low_Level_Flag" := "Level_Low"']);
  });
});

function scl(src: string, members: string[] = []) {
  const m = model([block('FC1', [textNet('SCL', src)], 'SCL', members)]);
  return networkText(m, 'FC1')[0]!;
}

describe('SCL', () => {
  it('parses simple assignments with AND / OR / XOR / NOT, comparisons and parentheses', () => {
    const nt = scl(lines('#Q := (#A OR #B) AND NOT "Stop"; // seal-in', '#H := #Level >= 80.0 AND #A XOR #B;', '"Out" := NOT (#A & #B);'));
    expect(textsOf(nt)).toEqual(['#Q := (#A OR #B) AND NOT "Stop"', '#H := #Level >= 80.0 AND #A XOR #B', '"Out" := NOT (#A AND #B)']);
    expect(nt.source).toContain('// seal-in');
    expect(nt.assignments[0]!.expr).toMatchObject({ op: 'and', args: [{ op: 'or' }, { op: 'ref', key: 'tag:Stop', negated: true }] });
  });

  it('IF bodies are opaque with a note; call outputs become call-outs (TIA fixture)', () => {
    const nt = networkText(tiaModel(), 'FB20')[0]!;
    expect(nt.assignments.map((a) => [a.target.label, a.kind, a.expr.op])).toEqual([
      ['#Run', '=', 'opaque'],
      ['#Run', '=', 'opaque'],
      ['#Scaled', 'call-out', 'call'],
      ['"Plant_Data".Pump_Speed', '=', 'call'],
    ]);
    expect(nt.assignments[3]!.text).toBe('"Plant_Data".Pump_Speed := #Speed_SP * 2.0');
    expect(nt.notes.join(' ')).toMatch(/inside IF/);
  });

  it('Classic SCL: bare locals, function calls, addresses', () => {
    const nt = networkText(classicModel(), 'FB20')[0]!;
    const t = textsOf(nt);
    expect(t).toContain('#Run := #Delay.Q');
    expect(t).toContain('%M30.1 := #Run');
    expect(t).toContain('"Pump_Speed" := REAL_TO_INT(IN := #Level * 10.0)');
  });

  it('unreadable expression: opaque with a note, never throws', () => {
    const nt = scl('#Q := #A AND ;');
    expect(nt.assignments[0]!.expr.op).toBe('opaque');
    expect(nt.notes.join(' ')).toMatch(/could not be read/);
  });
});
