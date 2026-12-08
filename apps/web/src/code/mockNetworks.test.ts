import { describe, expect, it } from 'vitest';
import type { GraphBody } from '@technician/api-contract';
import { buildProgram } from '../api/mock/program';
import * as an from '../api/mock/analysis';
import { layoutFbd, layoutLad } from './ladLayout';
import { lineSegments } from './syntax';

const model = buildProgram(2);
const graphNets = model.blocks.flatMap((b) => b.networks.filter((n) => n.body.kind === 'graph').map((n) => ({ b, n })));

describe('demo program renders', () => {
  it.each(graphNets.map(({ b, n }) => [`${b.id} NW${n.index}`, n] as const))('%s', (_name, n) => {
    const body = n.body as GraphBody;
    const l = n.language === 'FBD' ? layoutFbd(body) : layoutLad(body);
    expect(l.parts).toHaveLength(body.parts.length - body.parts.filter((p) => n.language === 'LAD' && p.name === 'O').length);
    if (n.language === 'LAD') expect(l.mode).toBe('series-parallel');
    for (const p of l.parts) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
      expect(p.x + p.geom.w).toBeLessThanOrEqual(l.width);
      expect(p.y + p.geom.h).toBeLessThanOrEqual(l.height);
    }
  });
});

describe('text operands', () => {
  it('turns every STL access into a token on its line', () => {
    const fc30 = model.blocks.find((b) => b.id === 'FC30')!;
    const n = fc30.networks[0]!;
    if (n.body.kind !== 'text') throw new Error('expected text');
    const lines = n.body.text.split('\n');
    for (const a of n.accesses) {
      const segs = lineSegments(lines[a.line! - 1]!, 'STL', n.accesses.filter((x) => x.line === a.line));
      expect(segs.some((s) => s.access === a)).toBe(true);
    }
  });
});

describe('mock xref', () => {
  it('finds writes, reads, overlap and unresolved places for a memory tag', () => {
    const r = an.xref(model, 'tag:System_Running')!;
    expect(r.target.label).toBe('System_Running (%M10.0)');
    expect(r.locations.some((l) => l.kind === 'write' && l.blockId === 'OB1')).toBe(true);
    expect(r.locations.some((l) => l.overlap && l.raw === '%MW10')).toBe(true);
    expect(r.locations.some((l) => l.unresolved)).toBe(true);
  });
  it('resolves operands in block context', () => {
    expect(an.resolve(model, '#Fault', 'FB10')?.key).toBe('local:FB10.Fault');
    expect(an.resolve(model, 'T#5s', 'OB1')).toBeNull();
    expect(an.resolve(model, '"Motor_FB"', 'OB1')?.key).toBe('block:FB10');
  });
  it('builds a call tree and a diff', () => {
    const ob1 = an.callTree(model).find((n) => n.blockId === 'OB1')!;
    expect(ob1.children.map((c) => c.blockId)).toEqual(expect.arrayContaining(['FB10', 'FB50', 'FC20', 'FC30']));
    const d = an.diffBlocks(model, buildProgram(1));
    expect(d.find((x) => x.blockId === 'FC20')?.status).toBe('added');
    expect(d.find((x) => x.blockId === 'FC40')?.status).toBe('removed');
    expect(d.find((x) => x.blockId === 'FB10')).toMatchObject({ status: 'changed', interfaceChanged: true, networksChanged: [2] });
  });
});
