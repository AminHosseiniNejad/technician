import type { Expr } from '@technician/api-contract';
import type { Access } from '@technician/program-model';
import { opaque, simplify, negate } from './expr.js';
import { operandExpr, operandOnLine, type OperandCtx } from './operands.js';
import type { RawAssignment } from './graphNet.js';

type TokKind = 'id' | 'num' | 'str' | 'op' | 'kw';
interface Tok {
  kind: TokKind;
  text: string;
  start: number;
  end: number;
  line: number;
}

const KEYWORDS = new Set([
  'IF', 'THEN', 'ELSIF', 'ELSE', 'END_IF', 'CASE', 'OF', 'END_CASE', 'FOR', 'TO', 'BY', 'DO', 'END_FOR', 'WHILE', 'END_WHILE',
  'REPEAT', 'UNTIL', 'END_REPEAT', 'AND', 'OR', 'XOR', 'NOT', 'MOD', 'RETURN', 'EXIT', 'CONTINUE', 'GOTO', 'REGION', 'END_REGION',
]);
const OPS = [':=', '=>', '<>', '<=', '>=', '**', '..', '=', '<', '>', '+', '-', '*', '/', '(', ')', '[', ']', ',', ';', '.', ':', '&'];

/** Blank out comments (keeping newlines and offsets) so tokens keep their lines. */
function blankComments(src: string): string {
  const out = src.split('');
  let i = 0;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  while (i < src.length) {
    const c = src[i]!;
    if (c === "'" || c === '"') {
      const end = src.indexOf(c, i + 1);
      i = end < 0 ? src.length : end + 1;
    } else if (c === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i);
      const e = end < 0 ? src.length : end;
      blank(i, e);
      i = e;
    } else if (c === '(' && src[i + 1] === '*') {
      const end = src.indexOf('*)', i + 2);
      const e = end < 0 ? src.length : end + 2;
      blank(i, e);
      i = e;
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const e = end < 0 ? src.length : end + 2;
      blank(i, e);
      i = e;
    } else i++;
  }
  return out.join('');
}

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let line = 1;
  let i = 0;
  const push = (kind: TokKind, len: number) => {
    const text = src.slice(i, i + len);
    toks.push({ kind, text, start: i, end: i + len, line });
    i += len;
  };
  while (i < src.length) {
    const c = src[i]!;
    if (c === '\n') {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const rest = src.slice(i, i + 64);
    let m: RegExpExecArray | null;
    if (c === '"') {
      const end = src.indexOf('"', i + 1);
      push('id', (end < 0 ? src.length : end + 1) - i);
      continue;
    }
    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      push('str', (end < 0 ? src.length : end + 1) - i);
      continue;
    }
    if ((m = /^[A-Za-z_]+#[A-Za-z0-9_.:+-]+/.exec(rest)) || (m = /^\d+#[0-9A-Fa-f_]+/.exec(rest)) || (m = /^\d[\d_]*(\.\d+)?([eE][+-]?\d+)?/.exec(rest))) {
      // "1..5" in CASE labels: do not eat the range dots.
      const t = m[0].endsWith('.') ? m[0].slice(0, -1) : m[0];
      push('num', t.length);
      continue;
    }
    if ((m = /^%?#?[A-Za-z_][A-Za-z0-9_]*/.exec(rest))) {
      const kw = m[0].toUpperCase();
      push(KEYWORDS.has(kw) || kw === 'TRUE' || kw === 'FALSE' ? (kw === 'TRUE' || kw === 'FALSE' ? 'num' : 'kw') : 'id', m[0].length);
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (op) {
      push('op', op.length);
      continue;
    }
    i++; // unknown character: skip
  }
  return toks;
}

const CMP: Record<string, '==' | '<>' | '<' | '<=' | '>' | '>='> = { '=': '==', '<>': '<>', '<': '<', '<=': '<=', '>': '>', '>=': '>=' };

class ParseError extends Error {}

/** Recursive-descent parser for SCL expressions over a token slice. */
class ExprParser {
  pos: number;
  constructor(
    private toks: Tok[],
    private src: string,
    private ctx: OperandCtx,
    private accesses: Access[],
    start: number,
    private end: number,
  ) {
    this.pos = start;
  }
  peek(): Tok | undefined {
    return this.pos < this.end ? this.toks[this.pos] : undefined;
  }
  is(text: string): boolean {
    const t = this.peek();
    return !!t && (t.kind === 'op' || t.kind === 'kw') && t.text.toUpperCase() === text;
  }
  take(text: string): void {
    if (!this.is(text)) throw new ParseError(`expected ${text}`);
    this.pos++;
  }
  expr(): Expr {
    return this.binary(0);
  }
  private static LEVELS: string[][] = [['OR'], ['XOR'], ['AND', '&'], ['=', '<>', '<', '<=', '>', '>='], ['+', '-'], ['*', '/', 'MOD'], ['**']];
  binary(level: number): Expr {
    if (level >= ExprParser.LEVELS.length) return this.unary();
    let left = this.binary(level + 1);
    for (;;) {
      const t = this.peek();
      const op = t && (t.kind === 'op' || t.kind === 'kw') ? t.text.toUpperCase() : undefined;
      if (!op || !ExprParser.LEVELS[level]!.includes(op)) return left;
      this.pos++;
      const right = this.binary(level + 1);
      if (op === 'OR') left = { op: 'or', args: [left, right] };
      else if (op === 'XOR') left = { op: 'xor', args: [left, right] };
      else if (op === 'AND' || op === '&') left = { op: 'and', args: [left, right] };
      else if (op in CMP) left = { op: 'cmp', cmp: CMP[op]!, left, right };
      else left = { op: 'call', name: op, args: [{ name: 'in1', value: left }, { name: 'in2', value: right }] };
    }
  }
  unary(): Expr {
    if (this.is('NOT')) {
      this.pos++;
      return negate(this.unary());
    }
    if (this.is('-')) {
      this.pos++;
      const e = this.unary();
      return e.op === 'const' ? { op: 'const', value: `-${e.value}` } : { op: 'call', name: '-', args: [{ name: 'in1', value: { op: 'const', value: '0' } }, { name: 'in2', value: e }] };
    }
    return this.primary();
  }
  primary(): Expr {
    const t = this.peek();
    if (!t) throw new ParseError('unexpected end');
    if (this.is('(')) {
      this.pos++;
      const e = this.expr();
      this.take(')');
      return e;
    }
    if (t.kind === 'num' || t.kind === 'str') {
      this.pos++;
      return { op: 'const', value: t.text };
    }
    if (t.kind === 'id') {
      const { raw, line, simple } = this.operandText();
      if (this.is('(') && simple) return this.call(raw.replace(/^"(.*)"$/, '$1'));
      return operandExpr(operandOnLine(raw, line, this.accesses, this.ctx), this.ctx);
    }
    throw new ParseError(`unexpected ${t.text}`);
  }
  /** `a.b."c"[i].x`, `M30.1`, `#x`: the raw source text of one operand. */
  operandText(): { raw: string; line: number; simple: boolean } {
    const first = this.toks[this.pos]!;
    this.pos++;
    let endPos = first.end;
    let simple = true;
    for (;;) {
      if (this.is('.')) {
        const nx = this.toks[this.pos + 1];
        if (nx && this.pos + 1 < this.end && (nx.kind === 'id' || nx.kind === 'num')) {
          this.pos += 2;
          endPos = nx.end;
          simple = false;
          continue;
        }
        return { raw: this.src.slice(first.start, endPos), line: first.line, simple };
      }
      if (this.is('[')) {
        let depth = 0;
        while (this.pos < this.end) {
          const tk = this.toks[this.pos]!;
          this.pos++;
          if (tk.text === '[') depth++;
          else if (tk.text === ']' && --depth === 0) {
            endPos = tk.end;
            break;
          }
        }
        simple = false;
        continue;
      }
      return { raw: this.src.slice(first.start, endPos), line: first.line, simple };
    }
  }
  /** Function / FB call arguments: `F(a, b)` or `F(x := a, y => b)`. Outputs are collected separately. */
  callArgs(): { ins: { name: string; value: Expr }[]; outs: { name: string; target: Expr }[] } {
    this.take('(');
    const ins: { name: string; value: Expr }[] = [];
    const outs: { name: string; target: Expr }[] = [];
    let n = 0;
    while (!this.is(')')) {
      const t = this.peek();
      const nx = this.toks[this.pos + 1];
      if (t?.kind === 'id' && nx && (nx.text === ':=' || nx.text === '=>')) {
        this.pos += 2;
        if (nx.text === '=>') outs.push({ name: t.text, target: this.primary() });
        else ins.push({ name: t.text, value: this.expr() });
      } else {
        ins.push({ name: `in${++n}`, value: this.expr() });
      }
      if (this.is(',')) this.pos++;
      else if (!this.is(')')) throw new ParseError('expected , or )');
    }
    this.take(')');
    if (n === 1 && ins.length === 1) ins[0]!.name = 'IN';
    return { ins, outs };
  }
  call(name: string): Expr {
    const { ins } = this.callArgs();
    return { op: 'call', name, args: ins };
  }
}

const OPENERS: Record<string, string> = { IF: 'END_IF', CASE: 'END_CASE', FOR: 'END_FOR', WHILE: 'END_WHILE', REPEAT: 'END_REPEAT' };
const CLOSERS = new Set(Object.values(OPENERS));

/**
 * SCL network -> simple assignments `x := expr;` and call outputs `F(a := x, b => y)`.
 * Statements inside IF / CASE / FOR / WHILE / REPEAT are conditional: shown as opaque with a note.
 */
export function sclAssignments(text: string, accesses: Access[], ctx: OperandCtx): { assignments: RawAssignment[]; notes: string[] } {
  const notes: string[] = [];
  const note = (s: string) => {
    if (!notes.includes(s)) notes.push(s);
  };
  const assignments: RawAssignment[] = [];
  const src = blankComments(text);
  const toks = tokenize(src);
  const control: { kw: string; line: number }[] = [];

  const kwAt = (i: number) => (toks[i]?.kind === 'kw' ? toks[i]!.text.toUpperCase() : undefined);
  /** Skip to (and past) the keyword `stop`, at bracket depth 0. */
  const skipTo = (i: number, stop: string[]): number => {
    while (i < toks.length && !stop.includes(kwAt(i) ?? '')) i++;
    return i + 1;
  };

  const push = (target: Expr, kind: RawAssignment['kind'], expr: Expr, stmt: string, line: number) => {
    if (target.op !== 'ref') {
      note(`Line ${line}: writes ${target.op === 'opaque' ? target.text : stmt}, which cannot be named statically.`);
      return;
    }
    let e = simplify(expr);
    if (control.length) {
      const c = control[control.length - 1]!;
      e = opaque(stmt);
      note(`Line ${c.line}: statements inside ${c.kw} are conditional; shown as opaque.`);
    }
    assignments.push({ target: { key: target.key, label: target.label }, kind, expr: e });
  };

  let i = 0;
  while (i < toks.length) {
    const t = toks[i]!;
    const kw = kwAt(i);
    if (kw) {
      if (kw in OPENERS) {
        control.push({ kw, line: t.line });
        i = kw === 'IF' ? skipTo(i + 1, ['THEN']) : kw === 'CASE' ? skipTo(i + 1, ['OF']) : kw === 'REPEAT' ? i + 1 : skipTo(i + 1, ['DO']);
      } else if (kw === 'ELSIF') i = skipTo(i + 1, ['THEN']);
      else if (kw === 'UNTIL') i = skipTo(i + 1, ['END_REPEAT']) - 1;
      else if (CLOSERS.has(kw)) {
        control.pop();
        i++;
      } else i++;
      continue;
    }
    if (t.text === ';') {
      i++;
      continue;
    }
    // Statement: up to ';' at paren depth 0, or a control keyword.
    let j = i;
    let depth = 0;
    while (j < toks.length) {
      const x = toks[j]!;
      if (x.text === '(' || x.text === '[') depth++;
      else if (x.text === ')' || x.text === ']') depth--;
      else if (depth <= 0 && (x.text === ';' || (x.kind === 'kw' && ['ELSE', 'ELSIF', 'UNTIL', ...CLOSERS].includes(x.text.toUpperCase())))) break;
      j++;
    }
    // CASE labels `1:`, `2, 3:`, `4..6:` in front of a statement.
    let k = i;
    while (k < j && toks[k]!.kind !== 'op' && toks[k]!.kind !== 'kw') {
      let m = k;
      while (m < j && (toks[m]!.kind === 'num' || toks[m]!.text === ',' || toks[m]!.text === '..')) m++;
      if (m > k && toks[m]?.text === ':') k = m + 1;
      else break;
    }
    const stmtStart = k;
    const stmt = src.slice(toks[stmtStart]?.start ?? 0, toks[j - 1]?.end ?? 0).replace(/\s+/g, ' ').trim();
    const line = toks[stmtStart]?.line ?? t.line;
    try {
      const p = new ExprParser(toks, src, ctx, accesses, stmtStart, j);
      const first = p.peek();
      if (first?.kind === 'id') {
        const { raw, simple } = p.operandText();
        if (p.is(':=')) {
          p.pos++;
          const rhs = p.expr();
          if (p.pos !== j) throw new ParseError('trailing tokens');
          push(operandExpr(operandOnLine(raw, line, accesses, ctx), ctx), '=', rhs, stmt, line);
        } else if (p.is('(') && simple) {
          const { ins, outs } = p.callArgs();
          const name = raw.replace(/^"(.*)"$/, '$1');
          for (const o of outs) push(o.target, 'call-out', { op: 'call', name: `${name}.${o.name}`, args: ins }, stmt, line);
        } else if (stmtStart < j) {
          note(`Line ${line}: statement not interpreted.`);
        }
      } else if (stmtStart < j) {
        note(`Line ${line}: statement not interpreted.`);
      }
    } catch {
      // Unreadable expression: keep the target if there is one, value opaque.
      const assign = toks.slice(stmtStart, j).findIndex((x) => x.text === ':=');
      if (assign > 0) {
        const raw = src.slice(toks[stmtStart]!.start, toks[stmtStart + assign - 1]!.end).trim();
        push(operandExpr(operandOnLine(raw, line, accesses, ctx), ctx), '=', opaque(stmt), stmt, line);
      }
      note(`Line ${line}: expression could not be read; shown as opaque.`);
    }
    i = j < toks.length && toks[j]!.text === ';' ? j + 1 : Math.max(j, i + 1);
  }
  return { assignments, notes };
}
