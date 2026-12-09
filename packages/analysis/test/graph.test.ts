import { describe, expect, it } from 'vitest';
import { networkText } from '../src/index.js';
import { block, graphNet, model, opIn, opOut, pin, rail } from './build.js';
import { tiaModel } from './fixtures.js';

const C = (uid: string, negated = false) => ({ uid, name: 'Contact', ...(negated ? { negated } : {}) });
const coil = (uid: string, name = 'Coil', negated = false) => ({ uid, name, ...(negated ? { negated } : {}) });

function texts(net: ReturnType<typeof graphNet>, members: string[] = []) {
  const m = model([block('FC1', [net], net.language, members)]);
  return networkText(m, 'FC1')[0]!;
}

describe('LAD / FBD to text', () => {
  it('seal-in from parallel branches joined on one pin: (Start OR Run) AND NOT Stop', () => {
    const nt = texts(
      graphNet('LAD', [C('1'), C('2'), C('3', true), coil('4')], [
        rail(['1', 'in'], ['2', 'in']),
        opIn('Start_PB', '1'),
        opIn('Motor_Run', '2'),
        opIn('Stop_PB', '3'),
        opIn('Motor_Run', '4'),
        pin('1', 'out', ['3', 'in']),
        pin('2', 'out', ['3', 'in']),
        pin('3', 'out', ['4', 'in']),
      ]),
    );
    expect(nt.assignments).toHaveLength(1);
    const a = nt.assignments[0]!;
    expect(a.text).toBe('"Motor_Run" := ("Start_PB" OR "Motor_Run") AND NOT "Stop_PB"');
    expect(a.kind).toBe('=');
    expect(a.target).toEqual({ key: 'tag:Motor_Run', label: '"Motor_Run"' });
    expect(a.expr).toEqual({
      op: 'and',
      args: [
        { op: 'or', args: [{ op: 'ref', key: 'tag:Start_PB', label: '"Start_PB"' }, { op: 'ref', key: 'tag:Motor_Run', label: '"Motor_Run"' }] },
        { op: 'ref', key: 'tag:Stop_PB', label: '"Stop_PB"', negated: true },
      ],
    });
    expect(nt.notes).toEqual([]);
  });

  it('TIA seal-in with an O junction (fixture FB10 network 1)', () => {
    const m = tiaModel();
    const nt = networkText(m, 'FB10')[0]!;
    expect(nt.language).toBe('LAD');
    expect(nt.assignments.map((a) => a.text)).toEqual(['#Running := (#Start OR #Running) AND NOT #Stop AND NOT #Fault']);
    expect(nt.assignments[0]!.target.key).toBe('local:FB10.Running');
    expect(nt.network).toBe(1);
    expect(nt.assignments[0]!.network).toBe(1);
    const third = networkText(m, 'FB10', 3);
    expect(third.map((n) => n.network)).toEqual([3]);
    expect(third[0]!.assignments[0]!.text).toContain('"Drive_Speed"');
  });

  it('parallel branch with a series contact: A AND C OR B (no redundant parentheses)', () => {
    const nt = texts(
      graphNet('LAD', [C('a'), C('b'), C('c'), { uid: 'o', name: 'O', templateValues: { Card: '2' } }, coil('q')], [
        rail(['a', 'in'], ['b', 'in']),
        opIn('A', 'a'),
        opIn('B', 'b'),
        opIn('C', 'c'),
        opIn('Q', 'q'),
        pin('a', 'out', ['c', 'in']),
        pin('c', 'out', ['o', 'in1']),
        pin('b', 'out', ['o', 'in2']),
        pin('o', 'out', ['q', 'in']),
      ]),
    );
    expect(nt.assignments[0]!.text).toBe('"Q" := "A" AND "C" OR "B"');
  });

  it('negated contacts, negated coil, P contact and coils in series', () => {
    const nt = texts(
      graphNet('LAD', [C('1', true), { uid: '2', name: 'PContact' }, coil('3', 'Coil', true), coil('4')], [
        rail(['1', 'in']),
        opIn('A', '1'),
        opIn('B', '2'),
        opIn('M', '2', 'bit'),
        opIn('Q1', '3'),
        opIn('Q2', '4'),
        pin('1', 'out', ['2', 'in']),
        pin('2', 'out', ['3', 'in']),
        pin('3', 'out', ['4', 'in']),
      ]),
    );
    expect(nt.assignments.map((a) => a.text)).toEqual(['"Q1" := NOT (NOT "A" AND P_TRIG("B"))', '"Q2" := NOT "A" AND P_TRIG("B")']);
  });

  it('S and R coils, TON call and its outputs (fixture FB10 network 2)', () => {
    const nt = networkText(tiaModel(), 'FB10')[1]!;
    const byKind = Object.fromEntries(nt.assignments.map((a) => [a.kind + ':' + a.target.label, a.text]));
    expect(byKind['S:#Fault']).toBe('SET #Fault IF TON(IN := #Running, PT := T#5S) AND NOT #Feedback');
    expect(byKind['R:#Fault']).toBe('RESET #Fault IF #Reset');
    expect(byKind['call-out:#Run_Time']).toBe('#Run_Time := TON.ET(IN := #Running, PT := T#5S)');
    const s = nt.assignments.find((a) => a.kind === 'S')!;
    expect(s.expr).toMatchObject({ op: 'and', args: [{ op: 'call', name: 'TON', args: [{ name: 'IN' }, { name: 'PT' }] }, { op: 'ref', negated: true }] });
  });

  it('FB call outputs become call-out assignments with named arguments (fixture OB1)', () => {
    const nt = networkText(tiaModel(), 'OB1')[0]!;
    const run = nt.assignments.find((a) => a.target.key === 'tag:Motor_Run')!;
    expect(run.kind).toBe('call-out');
    expect(run.expr).toMatchObject({ op: 'call', name: 'Motor_FB.Run' });
    expect(run.text).toContain('Start := "Start_PB"');
  });

  it('MOVE with EN, ADD with an edge on EN', () => {
    const nts = networkText(tiaModel(), 'FB10');
    expect(nts[2]!.assignments[0]!.text).toBe('"Drive_Speed" := MOVE(EN := #Running, in := #Speed_SP)');
    expect(nts[3]!.assignments.map((a) => a.text)).toEqual([
      '#Start_Count := ADD(EN := P_TRIG(#Start), in1 := #Start_Count, in2 := 1)',
      '"Plant_Data".StartPulse := P_TRIG(#Start)',
    ]);
  });

  it('FBD AND / OR / XOR boxes with an inverted input', () => {
    const nt = texts(
      graphNet('FBD', [{ uid: 'a', name: 'A' }, { uid: 'o', name: 'O', negatedPins: ['in2'] }, { uid: 'x', name: 'X' }, coil('q'), coil('r')], [
        opIn('Fault', 'a', 'in1'),
        pin('o', 'out', ['a', 'in2']),
        opIn('X1', 'o', 'in1'),
        opIn('Y1', 'o', 'in2'),
        pin('a', 'out', ['q', 'in']),
        opIn('Lamp', 'q'),
        opIn('P', 'x', 'in1'),
        opIn('R', 'x', 'in2'),
        pin('x', 'out', ['r', 'in']),
        opIn('Diff', 'r'),
      ]),
    );
    expect(nt.assignments.map((a) => a.text)).toEqual(['"Lamp" := "Fault" AND ("X1" OR NOT "Y1")', '"Diff" := "P" XOR "R"']);
    expect(nt.language).toBe('FBD');
  });

  it('FBD fixture: alarm lamp', () => {
    const nt = networkText(tiaModel(), 'FC40')[0]!;
    expect(nt.assignments[0]!.text).toBe('"Alarm_Lamp" := "Motor_Fault" AND NOT "Ack_PB"');
  });

  it('comparator in series: Enable AND #Level > 80', () => {
    const nt = texts(
      graphNet('LAD', [C('1'), { uid: '2', name: 'Gt', templateValues: { SrcType: 'Int' } }, coil('3')], [
        rail(['1', 'in']),
        opIn('Enable', '1'),
        pin('1', 'out', ['2', 'pre']),
        opIn('#Level', '2', 'in1'),
        opIn('80', '2', 'in2'),
        pin('2', 'out', ['3', 'in']),
        opIn('High', '3'),
      ]),
      ['Level'],
    );
    const a = nt.assignments[0]!;
    expect(a.text).toBe('"High" := "Enable" AND #Level > 80');
    expect(a.expr).toMatchObject({ op: 'and', args: [{ op: 'ref' }, { op: 'cmp', cmp: '>', left: { key: 'local:FC1.Level' }, right: { op: 'const', value: '80' } }] });
  });

  it('wire from an unknown part: opaque plus a note, never throws', () => {
    const nt = texts(graphNet('LAD', [coil('1')], [pin('ghost', 'out', ['1', 'in']), opIn('Q', '1')]));
    expect(nt.assignments[0]!.expr.op).toBe('opaque');
    expect(nt.notes.join(' ')).toMatch(/unknown part ghost/);
    const broken = model([block('FC2', [{ index: 1, language: 'LAD', body: { kind: 'graph', parts: null as never, wires: [null as never] }, accesses: [] }])]);
    expect(() => networkText(broken, 'FC2')).not.toThrow();
  });

  it('GRAPH networks: notes only', () => {
    const m = model([block('FB5', [{ index: 1, language: 'GRAPH', body: { kind: 'text', text: 'STEP S1' }, accesses: [] }], 'GRAPH')]);
    const nt = networkText(m, 'FB5')[0]!;
    expect(nt.assignments).toEqual([]);
    expect(nt.notes.length).toBe(1);
  });
});
