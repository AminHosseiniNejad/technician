import type { Expr } from '@technician/api-contract';
import type { Access } from '@technician/program-model';
import { and, negate, opaque, or, render, simplify, TRUE } from './expr.js';
import { paramDirection } from './calls.js';
import { operandExpr, operandOnLine, type OperandCtx } from './operands.js';
import type { RawAssignment } from './graphNet.js';

const GERMAN: Record<string, string> = { U: 'A', UN: 'AN', AUF: 'OPN', ZV: 'CU', ZR: 'CD' };
const JUMPS = new Set([
  'JU', 'JC', 'JCN', 'JCB', 'JNB', 'JBI', 'JNBI', 'JO', 'JOS', 'JZ', 'JN', 'JP', 'JM', 'JPZ', 'JMZ', 'JUO', 'JL', 'LOOP',
  'SPA', 'SPB', 'SPBN', 'SPBB', 'SPBNB', 'SPBI', 'SPBIN', 'SPO', 'SPS', 'SPZ', 'SPN', 'SPP', 'SPM', 'SPPZ', 'SPMZ', 'SPU', 'SPL',
]);
const TIMER_START = new Set(['SP', 'SE', 'SD', 'SS', 'SF', 'SI', 'SV', 'SA']);
const ARITH: Record<string, string> = { '+': '+', '-': '-', '*': '*', '/': '/', MOD: 'MOD' };
const CMPS: Record<string, '==' | '<>' | '<' | '<=' | '>' | '>='> = { '==': '==', '<>': '<>', '<': '<', '<=': '<=', '>': '>', '>=': '>=' };
/** Instructions with no effect on RLO or the accumulators we track. */
const IGNORE = new Set(['NOP', 'BLD', 'OPN', 'CDB', 'BE', 'BEU', 'FR', 'LAR1', 'LAR2', 'TAR1', 'TAR2', 'SAVE', 'BEC', 'ENT', 'LEAVE', 'PUSH', 'POP']);

type LogicOp = 'A' | 'AN' | 'O' | 'ON' | 'X' | 'XN';

interface Chain {
  orTerms: Expr[];
  andTerm: Expr[];
}

interface Frame {
  chain: Chain;
  fc: boolean;
  cur: Expr;
  op: LogicOp;
}

function stripComment(line: string): string {
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"' || c === "'") q = !q;
    else if (!q && c === '/' && line[i + 1] === '/') return line.slice(0, i);
  }
  return line;
}

function accessVerb(kind: Access['kind']): string {
  switch (kind) {
    case 'read':
      return 'reads';
    case 'write':
      return 'writes';
    case 'readwrite':
      return 'reads/writes';
    case 'call':
      return 'calls';
    case 'open':
      return 'opens';
  }
}

/** Each source line with its accesses appended: `A "Start_PB"  // reads "Start_PB"`. */
export function annotateSource(text: string, accesses: Access[], ctx: OperandCtx): string {
  const byLine = new Map<number, Access[]>();
  for (const a of accesses) {
    if (a.line === undefined) continue;
    let l = byLine.get(a.line);
    if (!l) byLine.set(a.line, (l = []));
    l.push(a);
  }
  return text
    .split(/\r?\n/)
    .map((line, i) => {
      const accs = byLine.get(i + 1);
      if (!accs?.length) return line;
      const groups = new Map<string, string[]>();
      for (const a of accs) {
        const verb = accessVerb(a.kind) + (a.unresolved || a.operand.kind === 'indirect' ? ' (unresolved)' : '');
        const e = operandExpr(a.operand, ctx);
        const label = e.op === 'ref' ? e.label : a.operand.raw.replace(/\s+/g, ' ');
        let g = groups.get(verb);
        if (!g) groups.set(verb, (g = []));
        if (!g.includes(label)) g.push(label);
      }
      return `${line.replace(/\s+$/, '')}  // ${[...groups].map(([v, ls]) => `${v} ${ls.join(', ')}`).join('; ')}`;
    })
    .join('\n');
}

/**
 * STL network -> assignments by simulating the RLO for the common bit-logic patterns:
 * A/AN/O/ON/X/XN, nesting A( .. ), O alone, =, S, R, FP/FN, NOT, SET/CLR, L/T,
 * comparisons and simple arithmetic, timers/counters, CALL with parameters.
 * After a jump or a jump label the control flow is not followed: assignments become opaque.
 */
export function stlAssignments(text: string, accesses: Access[], ctx: OperandCtx): { assignments: RawAssignment[]; notes: string[] } {
  const notes: string[] = [];
  const note = (s: string) => {
    if (!notes.includes(s)) notes.push(s);
  };
  const assignments: RawAssignment[] = [];

  let chain: Chain = { orTerms: [], andTerm: [] };
  let fc = false;
  let cur: Expr = opaque('RLO at network start');
  const stack: Frame[] = [];
  let accu1: Expr | undefined;
  let accu2: Expr | undefined;
  let jumpLine: number | undefined;
  let call: { callee: string; ins: { name: string; value: Expr }[]; outs: { name: string; target: Expr }[] } | undefined;

  const rlo = (): Expr => {
    if (!fc) return cur;
    const terms = [...chain.orTerms];
    if (chain.andTerm.length) terms.push(and(chain.andTerm));
    return terms.length ? or(terms) : TRUE;
  };
  const combine = (op: LogicOp, operand: Expr) => {
    const lit = op.endsWith('N') ? negate(operand) : operand;
    const base = op[0] as 'A' | 'O' | 'X';
    if (!fc) {
      chain = { orTerms: [], andTerm: [lit] };
      fc = true;
      return;
    }
    if (base === 'A') chain.andTerm.push(lit);
    else if (base === 'O') {
      if (chain.andTerm.length) chain.orTerms.push(and(chain.andTerm));
      chain.andTerm = [lit];
    } else {
      chain = { orTerms: [], andTerm: [{ op: 'xor', args: [rlo(), lit] }] };
    }
  };
  const endChain = () => {
    cur = rlo();
    fc = false;
  };
  const emit = (operandText: string, line: number, kind: RawAssignment['kind'], expr: Expr) => {
    const t = operandExpr(operandOnLine(operandText, line, accesses, ctx), ctx);
    if (t.op !== 'ref') {
      note(`Line ${line}: writes ${operandText.replace(/\s+/g, ' ')}, which cannot be named statically.`);
      return;
    }
    let e = simplify(expr);
    if (jumpLine !== undefined) {
      e = opaque(render(e));
      note(`Line ${jumpLine}: jumps are not followed; assignments after it are shown as opaque.`);
    }
    assignments.push({ target: { key: t.key, label: t.label }, kind, expr: e });
  };
  const flushCall = () => {
    if (!call) return;
    const c = call;
    call = undefined;
    for (const o of c.outs) {
      if (o.target.op !== 'ref') continue;
      let e: Expr = { op: 'call', name: `${c.callee}.${o.name}`, args: c.ins };
      if (jumpLine !== undefined) e = opaque(render(e));
      assignments.push({ target: { key: o.target.key, label: o.target.label }, kind: 'call-out', expr: e });
    }
  };

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    let s = stripComment(lines[i]!).trim().replace(/;\s*$/, '').trim();
    if (!s) continue;

    if (call) {
      const pm = /^\(?\s*([A-Za-z_]\w*)\s*:=\s*(.*?)\s*\)?\s*$/.exec(s);
      if (pm) {
        const name = pm[1]!;
        const raw = pm[2]!.replace(/[,)]\s*$/, '').trim();
        const op = operandOnLine(raw, lineNo, accesses, ctx);
        const value = operandExpr(op, ctx);
        let dir = paramDirection(ctx, call.callee, name);
        if (!dir) {
          const acc = accesses.find((a) => a.line === lineNo);
          dir = acc?.kind === 'write' ? 'out' : 'in';
        }
        if (dir === 'in' || dir === 'inout') call.ins.push({ name, value });
        if (dir === 'out' || dir === 'inout') call.outs.push({ name, target: value });
        if (/\)\s*$/.test(s)) flushCall();
        continue;
      }
      flushCall();
    }

    const label = /^([A-Za-z_]\w*)\s*:(?!=)\s*(.*)$/.exec(s);
    if (label) {
      jumpLine ??= lineNo;
      fc = false;
      cur = opaque(`RLO at label ${label[1]}`);
      s = label[2]!.trim();
      if (!s) continue;
    }

    // Nesting: A( AN( O( ON( X( XN( (German U( UN().
    const nest = /^(A|AN|O|ON|X|XN|U|UN)\s*\($/i.exec(s);
    if (nest) {
      const op = (GERMAN[nest[1]!.toUpperCase()] ?? nest[1]!.toUpperCase()) as LogicOp;
      stack.push({ chain, fc, cur, op });
      chain = { orTerms: [], andTerm: [] };
      fc = false;
      continue;
    }
    if (s === ')') {
      const inner = rlo();
      const f = stack.pop();
      if (!f) {
        note(`Line ${lineNo}: ")" without an open bracket.`);
        continue;
      }
      chain = f.chain;
      fc = f.fc;
      cur = f.cur;
      combine(f.op, inner);
      continue;
    }

    const m = /^(\S+?)(?:\s+(.*))?$/.exec(s);
    if (!m) continue;
    const mn0 = m[1]!.toUpperCase();
    const mn = GERMAN[mn0] ?? mn0;
    const arg = (m[2] ?? '').trim();
    const operand = () => operandExpr(operandOnLine(arg, lineNo, accesses, ctx), ctx);

    if (JUMPS.has(mn)) {
      jumpLine ??= lineNo;
      endChain();
      continue;
    }
    if (mn === 'CALL') {
      endChain();
      const callee = arg.split(',')[0]!.replace(/\($/, '').trim();
      const calleeName = callee.replace(/\s+/g, '').replace(/^"(.*)"$/, '$1');
      call = { callee: calleeName, ins: [], outs: [] };
      if (!/\($/.test(arg)) flushCall();
      cur = opaque('RLO after CALL');
      continue;
    }
    if (mn === 'UC' || mn === 'CC') {
      endChain();
      continue;
    }
    if (IGNORE.has(mn)) continue;

    switch (mn) {
      case 'A':
      case 'AN':
      case 'O':
      case 'ON':
      case 'X':
      case 'XN':
        if (!arg) {
          if (mn === 'O' && fc) {
            if (chain.andTerm.length) chain.orTerms.push(and(chain.andTerm));
            chain.andTerm = [];
          } else note(`Line ${lineNo}: ${mn0} without operand is not interpreted.`);
          continue;
        }
        combine(mn, operand());
        continue;
      case 'NOT': {
        const e = negate(rlo());
        if (fc) chain = { orTerms: [], andTerm: [e] };
        else cur = e;
        continue;
      }
      case 'SET':
      case 'CLR':
        fc = false;
        cur = mn === 'SET' ? TRUE : { op: 'const', value: 'FALSE' };
        continue;
      case 'FP':
      case 'FN': {
        const e: Expr = { op: 'edge', kind: mn === 'FP' ? 'pos' : 'neg', arg: rlo() };
        chain = { orTerms: [], andTerm: [e] };
        fc = true;
        continue;
      }
      case '=':
        emit(arg, lineNo, '=', rlo());
        endChain();
        continue;
      case 'S':
      case 'R':
        emit(arg, lineNo, mn, rlo());
        endChain();
        continue;
      case 'L':
        accu2 = accu1;
        accu1 = operand();
        continue;
      case 'T':
        emit(arg, lineNo, '=', accu1 ?? opaque('ACCU 1'));
        continue;
      case 'TAK':
        [accu1, accu2] = [accu2, accu1];
        continue;
      case 'CU':
      case 'CD':
        emit(arg, lineNo, 'call-out', { op: 'call', name: mn, args: [{ name: mn, value: rlo() }] });
        endChain();
        continue;
    }
    if (TIMER_START.has(mn) && arg) {
      emit(arg, lineNo, 'call-out', { op: 'call', name: mn0, args: [{ name: 'IN', value: rlo() }, { name: 'TV', value: accu1 ?? opaque('ACCU 1') }] });
      endChain();
      continue;
    }
    const cmp = /^(==|<>|>=|<=|>|<)([IDR])$/.exec(mn);
    if (cmp) {
      combine('A', { op: 'cmp', cmp: CMPS[cmp[1]!]!, left: accu2 ?? opaque('ACCU 2'), right: accu1 ?? opaque('ACCU 1') });
      continue;
    }
    const ar = /^([+\-*/]|MOD)([IDR])?$/.exec(mn);
    if (ar) {
      if (arg) {
        // `+ 1`: add a constant to ACCU 1.
        accu1 = { op: 'call', name: ARITH[ar[1]!]!, args: [{ name: 'in1', value: accu1 ?? opaque('ACCU 1') }, { name: 'in2', value: { op: 'const', value: arg } }] };
      } else {
        accu1 = { op: 'call', name: ARITH[ar[1]!]!, args: [{ name: 'in1', value: accu2 ?? opaque('ACCU 2') }, { name: 'in2', value: accu1 ?? opaque('ACCU 1') }] };
      }
      continue;
    }
    // Conversions, shifts, word logic and anything else: ACCU 1 becomes opaque.
    note(`Line ${lineNo}: ${mn0} is not interpreted.`);
    accu1 = opaque(s.replace(/\s+/g, ' '));
  }
  flushCall();
  if (stack.length) note('Unclosed bracket at the end of the network.');
  return { assignments, notes };
}
