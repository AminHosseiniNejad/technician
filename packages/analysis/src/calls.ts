import type { Block, Member } from '@technician/program-model';
import type { OperandCtx } from './operands.js';

export type Dir = 'in' | 'out' | 'inout';

const TIMER: Record<string, Dir> = { IN: 'in', PT: 'in', Q: 'out', ET: 'out' };
const SYSTEM: Record<string, Record<string, Dir>> = {
  TON: TIMER,
  TOF: TIMER,
  TP: TIMER,
  TONR: { ...TIMER, R: 'in' },
  SFB3: TIMER,
  SFB4: TIMER,
  SFB5: TIMER,
  CTU: { CU: 'in', R: 'in', PV: 'in', Q: 'out', CV: 'out' },
  CTD: { CD: 'in', LD: 'in', LOAD: 'in', PV: 'in', Q: 'out', CV: 'out' },
  CTUD: { CU: 'in', CD: 'in', R: 'in', LD: 'in', LOAD: 'in', PV: 'in', QU: 'out', QD: 'out', CV: 'out' },
  R_TRIG: { CLK: 'in', Q: 'out' },
  F_TRIG: { CLK: 'in', Q: 'out' },
  BLKMOV: { SRCBLK: 'in', RET_VAL: 'out', DSTBLK: 'out' },
  SFC20: { SRCBLK: 'in', RET_VAL: 'out', DSTBLK: 'out' },
};

function blockOfType(ctx: OperandCtx, datatype: string): Block | undefined {
  const t = datatype.replace(/^"(.*)"$/, '$1').trim();
  return ctx.index.findBlock(t);
}

function findLocal(block: Block, name: string): Member | undefined {
  const head = name.split('.')[0]!.toLowerCase();
  for (const s of block.interface) for (const m of s.members) if (m.name.toLowerCase() === head) return m;
  return undefined;
}

/** Direction of a parameter of a called block (block name, FB10, or #instance), when knowable. */
export function paramDirection(ctx: OperandCtx, callee: string, param: string): Dir | undefined {
  const c = callee.trim().replace(/^"(.*)"$/, '$1');
  const p = param.toUpperCase();
  let target: Block | undefined;
  let typeName = c;
  if (c.startsWith('#') || ctx.localNames.has(c)) {
    const m = findLocal(ctx.block, c.replace(/^#/, ''));
    if (m) {
      typeName = m.datatype.replace(/^"(.*)"$/, '$1');
      target = blockOfType(ctx, m.datatype);
    }
  } else {
    target = ctx.index.findBlock(c);
  }
  if (target) {
    for (const s of target.interface) {
      if (!['Input', 'Output', 'InOut', 'Return'].includes(s.section)) continue;
      if (s.members.some((m) => m.name.toUpperCase() === p)) {
        return s.section === 'Input' ? 'in' : s.section === 'InOut' ? 'inout' : 'out';
      }
    }
  }
  const sys = SYSTEM[typeName.toUpperCase().replace(/\s+/g, '')]?.[p];
  if (sys) return sys;
  if (p === 'RET_VAL') return 'out';
  return undefined;
}
