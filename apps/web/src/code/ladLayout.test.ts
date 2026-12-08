import { describe, expect, it } from 'vitest';
import type { GraphBody } from '@technician/api-contract';
import { analyzeGraph, buildSpTree, layoutFbd, layoutLad, type SpNode } from './ladLayout';
import { GraphBuilder } from './graphBuilder';

function shape(n: SpNode): string {
  if (n.t === 'el') return n.uid;
  if (n.t === 'ser') return `S(${n.items.map(shape).join(',')})`;
  return `P${n.toEnd ? '!' : ''}(${n.items.map(shape).join(',')})`;
}

describe('analyzeGraph', () => {
  it('collects operands per pin and moves the operand pin to the label', () => {
    const g = new GraphBuilder();
    const a = g.contact('"Start"');
    const c = g.coil('"Run"');
    g.wire('rail', `${a}.in`).wire(`${a}.out`, `${c}.in`);
    const info = analyzeGraph(g.build());
    expect(info.parts.get(a)!.label?.raw).toBe('"Start"');
    expect(info.parts.get(a)!.ins.map((p) => p.name)).toEqual(['in']);
    expect(info.links).toHaveLength(2);
  });
});

describe('buildSpTree', () => {
  it('series contacts to a coil', () => {
    const g = new GraphBuilder();
    const a = g.contact('"A"');
    const b = g.contact('"B"', { negated: true });
    const c = g.coil('"Q"');
    g.wire('rail', `${a}.in`).wire(`${a}.out`, `${b}.in`).wire(`${b}.out`, `${c}.in`);
    const sp = buildSpTree(analyzeGraph(g.build()));
    expect(sp && shape(sp.tree)).toBe(`S(${a},${b},${c})`);
  });

  it('parallel branch via implicit join (two wires into one pin)', () => {
    const g = new GraphBuilder();
    const a = g.contact('"A"');
    const b = g.contact('"B"');
    const c = g.contact('"C"');
    const q = g.coil('"Q"');
    g.wire('rail', `${a}.in`, `${b}.in`).wire(`${a}.out`, `${c}.in`).wire(`${b}.out`, `${c}.in`).wire(`${c}.out`, `${q}.in`);
    const sp = buildSpTree(analyzeGraph(g.build()));
    expect(sp && shape(sp.tree)).toBe(`S(P(${a},${b}),${c},${q})`);
  });

  it('parallel branch via an explicit O junction part', () => {
    const g = new GraphBuilder();
    const a = g.contact('"A"');
    const b = g.contact('"B"');
    const o = g.part('O', { templateValues: { Card: '2' } });
    const q = g.coil('"Q"');
    g.wire('rail', `${a}.in`, `${b}.in`).wire(`${a}.out`, `${o}.in1`).wire(`${b}.out`, `${o}.in2`).wire(`${o}.out`, `${q}.in`);
    const sp = buildSpTree(analyzeGraph(g.build()));
    expect(sp && shape(sp.tree)).toBe(`S(P(${a},${b}),${q})`);
  });

  it('two rungs in one network become an open-ended parallel', () => {
    const g = new GraphBuilder();
    const a = g.contact('"A"');
    const s = g.coil('"F"', 'SCoil');
    const b = g.contact('"B"');
    const r = g.coil('"F"', 'RCoil');
    g.wire('rail', `${a}.in`, `${b}.in`).wire(`${a}.out`, `${s}.in`).wire(`${b}.out`, `${r}.in`);
    const sp = buildSpTree(analyzeGraph(g.build()));
    expect(sp && shape(sp.tree)).toBe(`P!(S(${a},${s}),S(${b},${r}))`);
  });

  it('returns null for a bridge (not series-parallel)', () => {
    const g = new GraphBuilder();
    const a = g.contact('"A"');
    const b = g.contact('"B"');
    const c = g.contact('"C"');
    const d = g.contact('"D"');
    const e = g.contact('"E"');
    const q = g.coil('"Q"');
    // rail -> a -> n1, rail -> b -> n2, n1 -> e -> n2 (bridge), n1 -> c -> q, n2 -> d -> q
    g.wire('rail', `${a}.in`, `${b}.in`)
      .wire(`${a}.out`, `${c}.in`, `${e}.in`)
      .wire(`${b}.out`, `${d}.in`)
      .wire(`${e}.out`, `${d}.in`)
      .wire(`${c}.out`, `${q}.in`)
      .wire(`${d}.out`, `${q}.in`);
    expect(buildSpTree(analyzeGraph(g.build()))).toBeNull();
  });
});

describe('layoutLad', () => {
  it('places a series rung left to right on one flow line', () => {
    const g = new GraphBuilder();
    const a = g.contact('"A"');
    const t = g.instanceBox('TON', '"T1"', { time_type: 'Time' });
    const q = g.coil('"Q"');
    g.wire('rail', `${a}.in`).wire(`${a}.out`, `${t}.IN`).wire('T#5s', `${t}.PT`).wire(`${t}.Q`, `${q}.in`);
    const l = layoutLad(g.build());
    expect(l.mode).toBe('series-parallel');
    const [pa, pt, pq] = [a, t, q].map((u) => l.parts.find((p) => p.uid === u)!);
    expect(pa!.x).toBeLessThan(pt!.x);
    expect(pt!.x).toBeLessThan(pq!.x);
    expect(pa!.y + pa!.geom.flowY).toBe(pt!.y + pt!.geom.flowY);
    expect(pt!.y + pt!.geom.flowY).toBe(pq!.y + pq!.geom.flowY);
    // the PT literal is written next to its pin
    expect(pt!.geom.prims.some((p) => p.t === 'text' && p.text === 'T#5s')).toBe(true);
  });

  it('stacks parallel branches and right-aligns end coils', () => {
    const g = new GraphBuilder();
    const a = g.contact('"A_long_operand_name"');
    const s = g.coil('"F"', 'SCoil');
    const b = g.contact('"B"');
    const r = g.coil('"F"', 'RCoil');
    g.wire('rail', `${a}.in`, `${b}.in`).wire(`${a}.out`, `${s}.in`).wire(`${b}.out`, `${r}.in`);
    const l = layoutLad(g.build());
    const ps = l.parts.find((p) => p.uid === s)!;
    const pr = l.parts.find((p) => p.uid === r)!;
    expect(pr.y).toBeGreaterThan(ps.y);
    expect(pr.x + pr.geom.w).toBe(ps.x + ps.geom.w);
  });

  it('falls back to the layered layout for irregular graphs and still places every part', () => {
    const g = new GraphBuilder();
    const a = g.contact('"A"');
    const b = g.contact('"B"');
    const call = g.call('"Pump_FC"');
    // two power inputs into one box: not a two-terminal element
    g.wire('rail', `${a}.in`, `${b}.in`).wire(`${a}.out`, `${call}.en`).wire(`${b}.out`, `${call}.Start`);
    const l = layoutLad(g.build());
    expect(l.mode).toBe('layered');
    expect(l.parts).toHaveLength(3);
    const pc = l.parts.find((p) => p.uid === call)!;
    expect(pc.x).toBeGreaterThan(l.parts.find((p) => p.uid === a)!.x);
    expect(l.wires.length).toBeGreaterThan(0);
  });

  it('never throws on broken input', () => {
    const broken = {
      kind: 'graph',
      parts: [{ uid: '1', name: 'Contact' }, { uid: '2', name: 'Coil' }],
      wires: [
        { uid: 'w1', from: { kind: 'pin', part: '1', pin: 'out' }, to: [{ kind: 'pin', part: '2', pin: 'in' }] },
        { uid: 'w2', from: { kind: 'pin', part: '2', pin: 'out' }, to: [{ kind: 'pin', part: '1', pin: 'in' }] }, // loop
        { uid: 'w3', from: { kind: 'pin', part: '99', pin: 'out' }, to: [{ kind: 'pin', part: '1', pin: 'in' }] }, // unknown part
      ],
    } as GraphBody;
    const l = layoutLad(broken);
    expect(l.parts.length).toBe(2);
    expect(layoutLad({ kind: 'graph', parts: [], wires: [] }).mode).toBe('empty');
    expect(() => layoutLad(null as unknown as GraphBody)).not.toThrow();
  });
});

describe('layoutFbd', () => {
  it('lays out & -> >=1 -> = left to right with a negated input', () => {
    const g = new GraphBuilder();
    const and = g.part('A', { negatedPins: ['in2'] });
    const or = g.part('O');
    const asg = g.coil('"Valve"');
    g.wire('"Level_High"', `${and}.in1`)
      .wire('"Running"', `${and}.in2`)
      .wire(`${and}.out`, `${or}.in1`)
      .wire('"Jog"', `${or}.in2`)
      .wire(`${or}.out`, `${asg}.in`);
    const l = layoutFbd(g.build());
    expect(l.mode).toBe('layered');
    const [pa, po, pq] = [and, or, asg].map((u) => l.parts.find((p) => p.uid === u)!);
    expect(pa!.x).toBeLessThan(po!.x);
    expect(po!.x).toBeLessThan(pq!.x);
    expect(pa!.geom.prims.some((p) => p.t === 'circle')).toBe(true);
    expect(pq!.geom.prims.some((p) => p.t === 'text' && p.cls === 'operand' && p.text === '"Valve"')).toBe(true);
  });
});
