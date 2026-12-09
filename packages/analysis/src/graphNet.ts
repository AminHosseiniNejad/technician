import type { Expr } from '@technician/api-contract';
import type { GraphBody, Operand, Part } from '@technician/program-model';
import { and, negate, opaque, or, simplify, TRUE, isTrue } from './expr.js';
import { operandExpr, type OperandCtx } from './operands.js';

/** An assignment before rendering and block/network stamping. */
export interface RawAssignment {
  target: { key: string; label: string };
  kind: '=' | 'S' | 'R' | 'call-out';
  expr: Expr;
}

type Source = { kind: 'rail' } | { kind: 'pin'; part: string; pin: string } | { kind: 'operand'; operand: Operand };

const COIL_KIND: Record<string, '=' | 'S' | 'R'> = {
  coil: '=',
  pcoil: '=',
  ncoil: '=',
  scoil: 'S',
  setcoil: 'S',
  rcoil: 'R',
  resetcoil: 'R',
};
const LOGIC = new Set(['a', 'o', 'x', 'contact', 'pcontact', 'ncontact', 'not', 'notcontact', 'pbox', 'nbox', 'sr', 'rs', ...Object.keys(COIL_KIND)]);
const CMP: Record<string, '==' | '<>' | '<' | '<=' | '>' | '>='> = { eq: '==', ne: '<>', lt: '<', le: '<=', gt: '>', ge: '>=' };
const ARITH: Record<string, string> = { add: '+', sub: '-', mul: '*', div: '/', mod: 'MOD' };
/** Output pins that are "the" result of a box: rendered without a ".pin" suffix. */
const PRIMARY_OUT = new Set(['out', 'q', 'out1', 'ret_val']);

function inputRank(name: string): number {
  const l = name.toLowerCase();
  if (l === 'en' || l === 'pre') return -1;
  const m = /^in(\d+)$/.exec(l);
  if (m) return Number(m[1]);
  return 1000;
}

/**
 * LAD / FBD network -> assignments. Rebuilds the power / signal flow from the power rail
 * through contacts and boxes to coils and box outputs. Anything that cannot be followed
 * becomes an opaque expression plus a note.
 */
export function graphAssignments(body: GraphBody, ctx: OperandCtx): { assignments: RawAssignment[]; notes: string[] } {
  const notes: string[] = [];
  const note = (s: string) => {
    if (!notes.includes(s)) notes.push(s);
  };
  const parts = new Map<string, Part>();
  for (const p of body.parts ?? []) if (p && typeof p.uid === 'string' && !parts.has(p.uid)) parts.set(p.uid, p);

  const inSources = new Map<string, Source[]>();
  const inPins = new Map<string, string[]>();
  const outTargets = new Map<string, Operand[]>();
  const outPins = new Map<string, string[]>();
  const addPin = (m: Map<string, string[]>, part: string, pin: string) => {
    let l = m.get(part);
    if (!l) m.set(part, (l = []));
    if (!l.includes(pin)) l.push(pin);
  };
  const addSource = (part: string, pin: string, s: Source) => {
    if (!parts.has(part)) {
      note(`A wire refers to an unknown part ${part}.`);
      return;
    }
    const k = `${part}.${pin}`;
    let l = inSources.get(k);
    if (!l) inSources.set(k, (l = []));
    l.push(s);
    addPin(inPins, part, pin);
  };

  for (const w of body.wires ?? []) {
    if (!w || !w.from || !Array.isArray(w.to)) continue;
    const from = w.from;
    for (const t of w.to) {
      if (from.kind === 'powerrail') {
        if (t.kind === 'pin') addSource(t.part, t.pin, { kind: 'rail' });
      } else if (from.kind === 'pin') {
        addPin(outPins, from.part, from.pin);
        if (t.kind === 'pin') addSource(t.part, t.pin, { kind: 'pin', part: from.part, pin: from.pin });
        else if (t.kind === 'operand') {
          const k = `${from.part}.${from.pin}`;
          let l = outTargets.get(k);
          if (!l) outTargets.set(k, (l = []));
          l.push(t.operand);
        }
      } else if (from.kind === 'operand') {
        if (t.kind === 'pin') addSource(t.part, t.pin, { kind: 'operand', operand: from.operand });
      }
    }
  }

  const labelOf = (p: Part): Operand | undefined => {
    const s = inSources.get(`${p.uid}.operand`)?.find((x) => x.kind === 'operand');
    return s?.kind === 'operand' ? s.operand : undefined;
  };

  const memo = new Map<string, Expr>();
  const visiting = new Set<string>();

  function sourceExpr(s: Source): Expr {
    if (s.kind === 'rail') return TRUE;
    if (s.kind === 'operand') return operandExpr(s.operand, ctx);
    return outExpr(s.part, s.pin);
  }

  /** Expression arriving at an input pin, or undefined when nothing is wired to it. */
  function inExpr(part: Part, pin: string): Expr | undefined {
    const srcs = inSources.get(`${part.uid}.${pin}`);
    if (!srcs?.length) return undefined;
    const e = srcs.length === 1 ? sourceExpr(srcs[0]!) : or(srcs.map(sourceExpr));
    return part.negatedPins?.includes(pin) ? negate(e) : e;
  }

  function flowIn(part: Part, pin = 'in'): Expr {
    return inExpr(part, pin) ?? TRUE;
  }

  function outExpr(uid: string, pin: string): Expr {
    const k = `${uid}.${pin}`;
    const hit = memo.get(k);
    if (hit) return hit;
    if (visiting.has(k)) {
      note('The network has a loop between parts; part of it is shown as opaque.');
      return opaque(`loop at ${k}`);
    }
    visiting.add(k);
    const part = parts.get(uid);
    if (!part) note(`A wire starts at an unknown part ${uid}; its signal is shown as opaque.`);
    const e = part ? simplify(computeOut(part, pin)) : opaque(`part ${uid}`);
    visiting.delete(k);
    memo.set(k, e);
    return e;
  }

  function lit(part: Part): Expr {
    const op = labelOf(part);
    if (!op) {
      note(`${part.name} ${part.uid} has no operand.`);
      return opaque(`${part.name} without operand`);
    }
    const e = operandExpr(op, ctx);
    return part.negated ? negate(e) : e;
  }

  function boxInputs(part: Part): { name: string; value: Expr }[] {
    const pins = (inPins.get(part.uid) ?? []).filter((p) => p.toLowerCase() !== 'en' && p.toLowerCase() !== 'operand');
    pins.sort((a, b) => inputRank(a) - inputRank(b));
    return pins.map((p) => ({ name: p, value: inExpr(part, p) ?? opaque('?') }));
  }

  function computeOut(part: Part, pin: string): Expr {
    const n = part.name.toLowerCase();
    if (n === 'contact') return and([flowIn(part), lit(part)]);
    if (n === 'pcontact' || n === 'ncontact') {
      const op = labelOf(part);
      const base: Expr = op ? operandExpr(op, ctx) : opaque('?');
      const edge: Expr = { op: 'edge', kind: n === 'pcontact' ? 'pos' : 'neg', arg: base };
      return and([flowIn(part), part.negated ? negate(edge) : edge]);
    }
    if (n === 'not' || n === 'notcontact') return negate(flowIn(part));
    if (n in COIL_KIND) return flowIn(part);
    if (n === 'pbox' || n === 'nbox') return { op: 'edge', kind: n === 'pbox' ? 'pos' : 'neg', arg: flowIn(part) };
    if (n === 'r_trig' || n === 'f_trig') return { op: 'edge', kind: n === 'r_trig' ? 'pos' : 'neg', arg: inExpr(part, 'CLK') ?? flowIn(part) };
    if (n === 'a' || n === 'o' || n === 'x') {
      const args = boxInputs(part).map((a) => a.value);
      if (args.length === 0) return opaque(`${part.name} without inputs`);
      const e: Expr = { op: n === 'a' ? 'and' : n === 'o' ? 'or' : 'xor', args };
      return part.negated ? negate(e) : e;
    }
    if (n in CMP) {
      const pre = inExpr(part, 'pre') ?? inExpr(part, 'en') ?? TRUE;
      const c: Expr = { op: 'cmp', cmp: CMP[n]!, left: inExpr(part, 'in1') ?? opaque('?'), right: inExpr(part, 'in2') ?? opaque('?') };
      return and([pre, c]);
    }
    if (n === 'sr' || n === 'rs') {
      const op = labelOf(part);
      return op ? operandExpr(op, ctx) : opaque(`${part.name} without operand`);
    }
    // Any other box: timers, counters, MOVE, arithmetic, block calls.
    const en = inExpr(part, 'en');
    if (pin.toLowerCase() === 'eno') return en ?? TRUE;
    const args = boxInputs(part);
    const enExpr = en && !isTrue(simplify(en)) ? simplify(en) : undefined;
    const arith = ARITH[n];
    if (arith && !enExpr && args.length === 2 && PRIMARY_OUT.has(pin.toLowerCase())) return { op: 'call', name: arith, args };
    const callee = part.name === 'Call' && part.call ? part.call.block.replace(/^"(.*)"$/, '$1') : part.name.toUpperCase();
    const name = part.name !== 'Call' && PRIMARY_OUT.has(pin.toLowerCase()) ? callee : `${callee}.${pin}`;
    return { op: 'call', name, args: enExpr ? [{ name: 'EN', value: enExpr }, ...args] : args };
  }

  const assignments: RawAssignment[] = [];
  const emit = (op: Operand, kind: RawAssignment['kind'], expr: Expr) => {
    const t = operandExpr(op, ctx);
    if (t.op !== 'ref') {
      note(`Writes to ${op.raw}, which cannot be named statically.`);
      return;
    }
    assignments.push({ target: { key: t.key, label: t.label }, kind, expr: simplify(expr) });
  };

  for (const part of parts.values()) {
    const n = part.name.toLowerCase();
    if (n in COIL_KIND) {
      const op = labelOf(part);
      if (!op) {
        note(`${part.name} ${part.uid} has no operand.`);
        continue;
      }
      let e = flowIn(part);
      if (n === 'pcoil' || n === 'ncoil') e = { op: 'edge', kind: n === 'pcoil' ? 'pos' : 'neg', arg: e };
      if (part.negated) e = negate(e);
      emit(op, COIL_KIND[n]!, e);
    } else if (n === 'sr' || n === 'rs') {
      const op = labelOf(part);
      if (!op) continue;
      const s = inExpr(part, n === 'sr' ? 'S' : 'S1') ?? inExpr(part, 's') ?? inExpr(part, 's1');
      const r = inExpr(part, n === 'sr' ? 'R1' : 'R') ?? inExpr(part, 'r1') ?? inExpr(part, 'r');
      if (s) emit(op, 'S', s);
      if (r) emit(op, 'R', r);
    }
    for (const pin of outPins.get(part.uid) ?? []) {
      const targets = outTargets.get(`${part.uid}.${pin}`);
      if (!targets?.length) continue;
      const e = outExpr(part.uid, pin);
      const kind = LOGIC.has(n) || pin.toLowerCase() === 'eno' ? '=' : 'call-out';
      for (const op of targets) emit(op, kind, e);
    }
  }
  if (assignments.length === 0 && parts.size > 0) note('No coil or wired output found in this network.');
  return { assignments, notes };
}
