import type { Expr } from '@technician/api-contract';

/** Arithmetic boxes / SCL operators kept as calls but rendered infix. */
const INFIX = new Set(['+', '-', '*', '/', 'MOD', '**']);

export const TRUE: Expr = { op: 'const', value: 'TRUE' };

export function isTrue(e: Expr): boolean {
  return e.op === 'const' && e.value.toUpperCase() === 'TRUE';
}

export function opaque(text: string): Expr {
  return { op: 'opaque', text: text.trim() };
}

/** NOT e, folded into refs (negated flag) and double negations. */
export function negate(e: Expr): Expr {
  if (e.op === 'ref') return e.negated ? { op: 'ref', key: e.key, label: e.label } : { ...e, negated: true };
  if (e.op === 'not') return e.arg;
  if (e.op === 'const') {
    const v = e.value.toUpperCase();
    if (v === 'TRUE') return { op: 'const', value: 'FALSE' };
    if (v === 'FALSE') return TRUE;
  }
  return { op: 'not', arg: e };
}

export function and(args: Expr[]): Expr {
  return simplify({ op: 'and', args });
}

export function or(args: Expr[]): Expr {
  return simplify({ op: 'or', args });
}

/** Flatten nested AND/OR, drop TRUE from AND, unwrap single-argument groups. */
export function simplify(e: Expr): Expr {
  switch (e.op) {
    case 'and':
    case 'or':
    case 'xor': {
      const out: Expr[] = [];
      for (const a0 of e.args) {
        const a = simplify(a0);
        if (a.op === e.op && e.op !== 'xor') out.push(...(a as { args: Expr[] }).args);
        else out.push(a);
      }
      let args = out;
      if (e.op === 'and') {
        args = out.filter((a) => !isTrue(a));
        if (args.length === 0) return TRUE;
      }
      if (e.op === 'or' && out.some(isTrue)) return TRUE;
      if (args.length === 1) return args[0]!;
      if (args.length === 0) return TRUE;
      return { op: e.op, args };
    }
    case 'not':
      return negate(simplify(e.arg));
    case 'edge':
      return { ...e, arg: simplify(e.arg) };
    case 'cmp':
      return { ...e, left: simplify(e.left), right: simplify(e.right) };
    case 'call':
      return { ...e, args: e.args.map((a) => ({ name: a.name, value: simplify(a.value) })) };
    default:
      return e;
  }
}

const PREC: Record<string, number> = { or: 1, xor: 2, and: 3, cmp: 4, arith: 5, not: 6, atom: 7 };

function precOf(e: Expr): number {
  switch (e.op) {
    case 'or':
      return PREC.or!;
    case 'xor':
      return PREC.xor!;
    case 'and':
      return PREC.and!;
    case 'cmp':
      return PREC.cmp!;
    case 'not':
      return PREC.not!;
    case 'ref':
      return e.negated ? PREC.not! : PREC.atom!;
    case 'call':
      return INFIX.has(e.name) && e.args.length === 2 ? PREC.arith! : PREC.atom!;
    default:
      return PREC.atom!;
  }
}

/** Siemens-style text: AND / OR / XOR / NOT, parentheses only where needed. */
export function render(e: Expr): string {
  const sub = (x: Expr, parent: number, strict = false): string => {
    const p = precOf(x);
    const s = render(x);
    return p < parent || (strict && p === parent) ? `(${s})` : s;
  };
  switch (e.op) {
    case 'ref':
      return e.negated ? `NOT ${e.label}` : e.label;
    case 'const':
      return e.value;
    case 'opaque':
      return `[${e.text}]`;
    case 'and':
      return e.args.map((a) => sub(a, PREC.and!)).join(' AND ');
    case 'or':
      return e.args.map((a) => sub(a, PREC.or!)).join(' OR ');
    case 'xor':
      return e.args.map((a) => sub(a, PREC.xor!, true)).join(' XOR ');
    case 'not':
      return `NOT ${sub(e.arg, PREC.not!)}`;
    case 'edge':
      return `${e.kind === 'pos' ? 'P_TRIG' : 'N_TRIG'}(${render(e.arg)})`;
    case 'cmp':
      return `${sub(e.left, PREC.arith!)} ${e.cmp} ${sub(e.right, PREC.arith!)}`;
    case 'call': {
      if (INFIX.has(e.name) && e.args.length === 2) {
        return `${sub(e.args[0]!.value, PREC.arith!)} ${e.name} ${sub(e.args[1]!.value, PREC.arith!, true)}`;
      }
      return `${e.name}(${e.args.map((a) => `${a.name} := ${render(a.value)}`).join(', ')})`;
    }
  }
}

/** Refs in expression order (left to right, outer to inner), with their effective negation. */
export function refsOf(e: Expr, out: { key: string; label: string; negated: boolean }[] = [], neg = false): { key: string; label: string; negated: boolean }[] {
  switch (e.op) {
    case 'ref':
      out.push({ key: e.key, label: e.label, negated: !!e.negated !== neg });
      break;
    case 'not':
      refsOf(e.arg, out, !neg);
      break;
    case 'and':
    case 'or':
    case 'xor':
      for (const a of e.args) refsOf(a, out, neg);
      break;
    case 'edge':
      refsOf(e.arg, out, neg);
      break;
    case 'cmp':
      refsOf(e.left, out, false);
      refsOf(e.right, out, false);
      break;
    case 'call':
      for (const a of e.args) refsOf(a.value, out, false);
      break;
  }
  return out;
}
