import { parseBlockRef, type Access, type AccessKind, type Operand } from '@technician/program-model';
import { classifyOperand, unquotePath } from '../operand.js';
import { directionToKind, resolveParamDirection, type CallAnalyzeOptions } from './stl.js';

export type SclOptions = CallAnalyzeOptions;

// ---------------------------------------------------------------- tokenizer

type TokType = 'id' | 'hash' | 'q' | 'addr' | 'num' | 'lit' | 'str' | 'op';

interface Tok {
  t: TokType;
  v: string;
  s: number;
  e: number;
  line: number;
}

const OPS = [':=', '=>', '+=', '-=', '*=', '/=', '?=', '<>', '<=', '>=', '**', '..'];

/** Tokenise SCL; line comments, (* block *) and C-style block comments, and {pragmas} are dropped. Never throws. */
function tokenize(text: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  let line = 1;
  const n = text.length;
  const push = (t: TokType, s: number, e: number) => toks.push({ t, v: text.slice(s, e), s, e, line });
  const skipTo = (end: string, from: number): number => {
    const k = text.indexOf(end, from);
    const stop = k < 0 ? n : k + end.length;
    for (let j = i; j < stop; j++) if (text[j] === '\n') line++;
    return stop;
  };

  while (i < n) {
    const c = text[i]!;
    const c2 = text.slice(i, i + 2);
    if (c === '\n') {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c2 === '//') {
      while (i < n && text[i] !== '\n') i++;
      continue;
    }
    if (c2 === '(*') {
      i = skipTo('*)', i + 2);
      continue;
    }
    if (c2 === '/*') {
      i = skipTo('*/', i + 2);
      continue;
    }
    if (c === '{') {
      i = skipTo('}', i + 1);
      continue;
    }
    const start = i;
    if (c === "'") {
      i++;
      while (i < n && !(text[i] === "'" && text[i - 1] !== '$') && text[i] !== '\n') i++;
      i = Math.min(n, i + 1);
      push('str', start, i);
      continue;
    }
    if (c === '"') {
      const k = text.indexOf('"', i + 1);
      i = k < 0 ? n : k + 1;
      if (text.slice(i, i + 2).toUpperCase() === ':P' && !/\w/.test(text[i + 2] ?? '')) i += 2; // TIA peripheral suffix
      push('q', start, i);
      continue;
    }
    if (c === '#') {
      if (text[i + 1] === '"') {
        const k = text.indexOf('"', i + 2);
        i = k < 0 ? n : k + 1;
      } else {
        i++;
        while (i < n && /\w/.test(text[i]!)) i++;
      }
      push('hash', start, i);
      continue;
    }
    if (c === '%') {
      const m = /%(?:DB\d+\.DB[XBWD]\d+(?:\.\d+)?|[A-Za-z]+\d+(?:\.\d+)?)(?::P\b)?/y;
      m.lastIndex = i;
      const r = m.exec(text);
      i = r ? i + r[0].length : i + 1;
      push(r ? 'addr' : 'op', start, i);
      continue;
    }
    if (/\d/.test(c)) {
      const based = /\d+#[0-9A-Fa-f_]+/y;
      based.lastIndex = i;
      const num = /\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
      num.lastIndex = i;
      const r = based.exec(text) ?? num.exec(text);
      i += r ? r[0].length : 1;
      push(r && r[0].includes('#') ? 'lit' : 'num', start, i);
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      while (i < n && /\w/.test(text[i]!)) i++;
      if (text[i] === '#') {
        // Typed literal: T#5s, DW#16#FF, TOD#12:00:00, STRING#'x'
        i++;
        if (text[i] === "'") {
          const k = text.indexOf("'", i + 1);
          i = k < 0 ? n : k + 1;
        } else while (i < n && /[\w.:+\-#]/.test(text[i]!)) i++;
        push('lit', start, i);
        continue;
      }
      push('id', start, i);
      continue;
    }
    const op = OPS.find((o) => text.startsWith(o, i)) ?? c;
    i += op.length;
    push('op', start, i);
  }
  return toks;
}

// ---------------------------------------------------------------- vocabulary

const KEYWORDS = new Set([
  'IF', 'THEN', 'ELSE', 'ELSIF', 'END_IF', 'CASE', 'OF', 'END_CASE', 'FOR', 'TO', 'BY', 'DO', 'END_FOR',
  'WHILE', 'END_WHILE', 'REPEAT', 'UNTIL', 'END_REPEAT', 'EXIT', 'CONTINUE', 'RETURN', 'GOTO', 'AND', 'OR',
  'XOR', 'NOT', 'MOD', 'TRUE', 'FALSE', 'REGION', 'END_REGION', 'BEGIN', 'ENO', 'OK', 'NULL',
  'END_FUNCTION', 'END_FUNCTION_BLOCK', 'END_ORGANIZATION_BLOCK', 'END_DATA_BLOCK',
]);

/** Built-in functions and instructions: not block calls. */
const BUILTINS = new Set([
  'ABS', 'SQR', 'SQRT', 'EXP', 'EXPD', 'LN', 'LOG', 'SIN', 'COS', 'TAN', 'ASIN', 'ACOS', 'ATAN', 'MIN', 'MAX',
  'LIMIT', 'SEL', 'MUX', 'MOVE', 'MOVE_BLK', 'UMOVE_BLK', 'FILL_BLK', 'UFILL_BLK', 'MOVE_BLK_VARIANT', 'NORM_X',
  'SCALE_X', 'ROUND', 'TRUNC', 'CEIL', 'FLOOR', 'FRAC', 'SHL', 'SHR', 'ROL', 'ROR', 'LEN', 'CONCAT', 'LEFT',
  'RIGHT', 'MID', 'FIND', 'INSERT', 'DELETE', 'REPLACE', 'SWAP', 'TON', 'TOF', 'TP', 'TONR', 'CTU', 'CTD',
  'CTUD', 'R_TRIG', 'F_TRIG', 'S_ODT', 'S_ODTS', 'S_PULSE', 'S_PEXT', 'S_OFFDT', 'S_CU', 'S_CD', 'S_CUD',
  'BLKMOV', 'FILL', 'PEEK', 'PEEK_BOOL', 'PEEK_BYTE', 'PEEK_WORD', 'PEEK_DWORD', 'POKE', 'POKE_BOOL', 'POKE_BLK',
  'VARIANTGET', 'VARIANTPUT', 'REF', 'TYPEOF', 'WORD_TO_BLOCK_DB', 'BLOCK_DB_TO_WORD', 'T_CONV', 'CONVERT',
  'DECO', 'ENCO', 'IS_ARRAY', 'COUNTOFELEMENTS', 'LOWER_BOUND', 'UPPER_BOUND', 'SERIALIZE', 'DESERIALIZE',
  'GET_ERROR', 'GET_ERR_ID', 'RUNTIME', 'ODD',
]);
const CONVERSION = /^(?:\w+_TO_\w+|TO_\w+)$/i;
/** IEC FB types called as `"Inst_DB".TON(...)` (TIA single instance). */
const BUILTIN_FB_TYPES = new Set(['TON', 'TOF', 'TP', 'TONR', 'CTU', 'CTD', 'CTUD', 'R_TRIG', 'F_TRIG']);
/** Built-in parameters that are written when assigned with `:=` (Classic SCL style). */
const BUILTIN_OUT_PARAMS = new Set(['OUT', 'DSTBLK', 'BLK', 'DEST', 'DST', 'Q', 'ET', 'CV', 'QU', 'QD', 'RET_VAL', 'BI', 'BCD']);
/** Indirect built-ins: what they access is computed at runtime. */
const INDIRECT_FNS: Record<string, { kind: AccessKind; note: string }> = {
  PEEK: { kind: 'read', note: 'PEEK' },
  PEEK_BOOL: { kind: 'read', note: 'PEEK' },
  PEEK_BYTE: { kind: 'read', note: 'PEEK' },
  PEEK_WORD: { kind: 'read', note: 'PEEK' },
  PEEK_DWORD: { kind: 'read', note: 'PEEK' },
  POKE: { kind: 'write', note: 'POKE' },
  POKE_BOOL: { kind: 'write', note: 'POKE' },
  POKE_BLK: { kind: 'write', note: 'POKE' },
  VARIANTPUT: { kind: 'write', note: 'VARIANT' },
  MOVE_BLK_VARIANT: { kind: 'write', note: 'VARIANT' },
  DESERIALIZE: { kind: 'write', note: 'VARIANT' },
  VARIANTGET: { kind: 'read', note: 'VARIANT' },
  REF: { kind: 'readwrite', note: 'REF (pointer)' },
};
/** Classic SCL indexed absolute addressing: MW[i], M[i,0], IB[i] ... */
const AREA_INDEX = /^(PI|PE|PQ|PA|I|E|Q|A|M)[XBWD]?$/i;
/** Classic SCL indexed DB access: DB10.DW[i], WORD_TO_BLOCK_DB(n).DW(i), #dbParam.DX[i,0] */
const DB_INDEX = /^D[XBWD]$/i;

interface Primary {
  i: number;
  end: number;
  segs: Tok[];
  /** Index ranges [from, to) inside [] brackets. */
  idx: [number, number][];
  /** For each seg: has a [] index directly after it. */
  segIndexed: boolean[];
  deref: boolean;
}

/**
 * Analyse SCL text (a whole block body or one region) and return every
 * operand access and call. Used for Classic .scl sources and TIA SCL networks.
 */
export function analyzeScl(text: string, opts: SclOptions = {}): Access[] {
  const sc = new SclScanner(tokenize(text), text, opts);
  sc.scan(0, sc.toks.length);
  return sc.out;
}

class SclScanner {
  readonly out: Access[] = [];
  constructor(
    readonly toks: Tok[],
    private readonly text: string,
    private readonly opts: SclOptions,
  ) {}

  scan(from: number, to: number): void {
    let i = from;
    while (i < to) i = Math.max(i + 1, this.step(i, to));
  }

  private isOp(i: number, v: string): boolean {
    const t = this.toks[i];
    return t !== undefined && t.t === 'op' && t.v === v;
  }

  private isLocalName(t: Tok): boolean {
    return t.t === 'hash' || (t.t === 'id' && !!this.opts.localNames?.has(t.v));
  }

  private step(i: number, to: number): number {
    const t = this.toks[i]!;
    if (t.t === 'id') {
      const up = t.v.toUpperCase();
      if (up === 'REGION' || up === 'END_REGION') {
        let j = i + 1;
        while (j < to && this.toks[j]!.line === t.line) j++; // region name is free text
        return j;
      }
      if (up === 'GOTO') return i + 2;
      if (KEYWORDS.has(up)) return i + 1;
      if (this.isOp(i + 1, ':')) return i + 2; // jump label or CASE constant
    }
    if (t.t === 'id' || t.t === 'hash' || t.t === 'q' || t.t === 'addr') return this.primary(i, to);
    return i + 1;
  }

  /** Matching close bracket index (or `to` when unbalanced). */
  private match(open: number, to: number): number {
    const o = this.toks[open]!.v;
    const c = o === '(' ? ')' : ']';
    let depth = 0;
    for (let j = open; j < to; j++) {
      const t = this.toks[j]!;
      if (t.t !== 'op') continue;
      if (t.v === o) depth++;
      else if (t.v === c && --depth === 0) return j;
    }
    return to;
  }

  private parsePrimary(i: number, to: number): Primary {
    const p: Primary = { i, end: i + 1, segs: [this.toks[i]!], idx: [], segIndexed: [false], deref: false };
    let j = i + 1;
    while (j < to) {
      if (this.isOp(j, '[')) {
        const close = this.match(j, to);
        p.idx.push([j + 1, close]);
        p.segIndexed[p.segs.length - 1] = true;
        j = close + 1;
      } else if (this.isOp(j, '^')) {
        p.deref = true;
        j++;
      } else if (this.isOp(j, '.') && j + 1 < to && ['id', 'q', 'num', 'addr'].includes(this.toks[j + 1]!.t)) {
        p.segs.push(this.toks[j + 1]!);
        p.segIndexed.push(false);
        j += 2;
      } else break;
    }
    p.end = Math.min(j, to);
    return p;
  }

  /** Kind of a primary from the token after it: `:=` write, `+=` etc readwrite, else read. */
  private kindAfter(j: number): AccessKind {
    const t = this.toks[j];
    if (t?.t === 'op' && t.v === ':=') return 'write';
    if (t?.t === 'op' && ['+=', '-=', '*=', '/='].includes(t.v)) return 'readwrite';
    return 'read';
  }

  private raw(from: number, toExcl: number): string {
    return this.text.slice(this.toks[from]!.s, this.toks[toExcl - 1]!.e);
  }

  private primary(i: number, to: number): number {
    const p = this.parsePrimary(i, to);
    const last = p.segs[p.segs.length - 1]!;
    if (this.isOp(p.end, '(')) {
      const close = this.match(p.end, to);
      if (p.segs.length >= 2 && DB_INDEX.test(last.v)) {
        // DB10.DW(i): parentheses are an index.
        const kind = this.kindAfter(close + 1);
        this.pushIndirect(this.raw(i, Math.min(close + 1, to)), kind, this.toks[i]!.line, 'indexed DB address');
        this.scanIndexes(p);
        this.scan(p.end + 1, close);
        return close + 1;
      }
      return this.call(p, p.end, close, to);
    }
    this.emitPrimary(p, this.kindAfter(p.end));
    return p.end;
  }

  private scanIndexes(p: Primary): void {
    for (const [a, b] of p.idx) this.scan(a, b);
  }

  private pushIndirect(raw: string, kind: AccessKind, line: number, note: string, name?: string): void {
    const operand: Operand = { raw, kind: 'indirect' };
    if (name) operand.name = name;
    this.out.push({ operand, kind, line, unresolved: true, note });
  }

  /** Emit one access for a variable reference, plus reads of its index expressions. */
  private emitPrimary(p: Primary, kind: AccessKind): void {
    const raw = this.raw(p.i, p.end);
    const line = this.toks[p.i]!.line;
    const head = p.segs[0]!;
    const note = p.deref
      ? 'pointer deref'
      : head.t === 'id' && !this.isLocalName(head) && p.segIndexed[0] && AREA_INDEX.test(head.v)
        ? 'indexed absolute address'
        : p.segs.some((s, k) => k > 0 && p.segIndexed[k] && DB_INDEX.test(s.v))
          ? 'indexed DB address'
          : undefined;
    if (note) this.pushIndirect(raw, kind, line, note);
    else {
      const operand = classifyOperand(p.segs.map((s) => s.v).join('.'), this.opts);
      if (operand.kind !== 'literal') this.out.push({ operand: { ...operand, raw }, kind, line });
    }
    this.scanIndexes(p);
  }

  private blockOperand(t: Tok): Operand {
    const ref = parseBlockRef(t.v);
    return { raw: t.v, kind: 'block', name: ref ? `${ref.kind}${ref.number}` : unquotePath(t.v) };
  }

  /** A call `x(...)`; returns the index after the closing parenthesis (and any `.DW(i)` tail). */
  private call(p: Primary, open: number, close: number, to: number): number {
    const line = this.toks[p.i]!.line;
    const segs = p.segs;
    const head = segs[0]!;
    const last = segs[segs.length - 1]!;
    const instRaw = this.raw(p.i, p.end);
    let callee = '';
    let builtin: string | undefined;

    if (segs.length === 1) {
      if (this.isLocalName(head)) {
        this.out.push({ operand: { ...classifyOperand(head.v, this.opts), raw: instRaw }, kind: 'call', line });
        callee = head.t === 'hash' ? head.v : `#${head.v}`;
      } else if (head.t === 'id' && (BUILTINS.has(head.v.toUpperCase()) || CONVERSION.test(head.v))) {
        builtin = head.v.toUpperCase();
        callee = builtin;
      } else {
        const op = this.blockOperand(head);
        this.out.push({ operand: op, kind: 'call', line });
        callee = op.name!;
      }
    } else if (last.t === 'id' && BUILTIN_FB_TYPES.has(last.v.toUpperCase())) {
      // TIA "IEC_Timer_DB".TON(...): call on the instance; the type is built in.
      const instEnd = p.end - 2;
      const instOp =
        segs.length === 2 && !this.isLocalName(head)
          ? this.blockOperand(head)
          : { ...classifyOperand(segs.slice(0, -1).map((s) => s.v).join('.'), this.opts), raw: this.raw(p.i, instEnd) };
      this.out.push({ operand: instOp, kind: 'call', line });
      builtin = last.v.toUpperCase();
      callee = builtin;
    } else if (this.isLocalName(head)) {
      const op = classifyOperand(segs.map((s) => s.v).join('.'), this.opts);
      this.out.push({ operand: { ...op, raw: instRaw }, kind: 'call', line });
      callee = `#${op.name}`;
    } else if (segs.length === 2) {
      // Classic SCL FB10.DB11(...) / "Motor_FB"."Motor_1_DB"(...): block, then instance DB.
      const blk = this.blockOperand(head);
      this.out.push({ operand: blk, kind: 'call', line });
      this.out.push({ operand: this.blockOperand(segs[1]!), kind: 'call', line });
      callee = blk.name!;
    } else {
      this.out.push({ operand: { ...classifyOperand(segs.map((s) => s.v).join('.'), this.opts), raw: instRaw }, kind: 'call', line });
      callee = instRaw;
    }
    this.scanIndexes(p);
    this.args(open + 1, close, callee, builtin);

    let next = close + 1;
    if (builtin === 'WORD_TO_BLOCK_DB' || builtin === 'BLOCK_DB') {
      // WORD_TO_BLOCK_DB(n).DW(i): DB chosen at runtime.
      let j = next;
      while (this.isOp(j, '.') && this.toks[j + 1]?.t === 'id') j += 2;
      if (this.isOp(j, '(') || this.isOp(j, '[')) {
        const c = this.match(j, to);
        this.scan(j + 1, c);
        j = c + 1;
      }
      this.pushIndirect(this.raw(p.i, Math.min(j, to)), this.kindAfter(j), line, 'WORD_TO_BLOCK_DB');
      next = j;
    } else if (builtin && INDIRECT_FNS[builtin]) {
      const f = INDIRECT_FNS[builtin]!;
      this.pushIndirect(this.raw(p.i, Math.min(close + 1, to)), f.kind, line, f.note, builtin);
    }
    return next;
  }

  /** Call arguments: `p := expr` (inputs, or InOut), `p => var` (outputs), positional. */
  private args(from: number, to: number, callee: string, builtin: string | undefined): void {
    let start = from;
    let depth = 0;
    for (let j = from; j <= to; j++) {
      const t = this.toks[j];
      if (j < to && t?.t === 'op' && (t.v === '(' || t.v === '[')) depth++;
      else if (j < to && t?.t === 'op' && (t.v === ')' || t.v === ']')) depth--;
      else if (j === to || (depth === 0 && t?.t === 'op' && t.v === ',')) {
        if (j > start) this.arg(start, j, callee, builtin);
        start = j + 1;
      }
    }
  }

  private arg(a: number, b: number, callee: string, builtin: string | undefined): void {
    const name = this.toks[a]!;
    const assign = this.toks[a + 1];
    if (b - a >= 3 && (name.t === 'id' || name.t === 'q') && assign?.t === 'op' && (assign.v === ':=' || assign.v === '=>')) {
      const param = unquotePath(name.v);
      let kind: AccessKind;
      if (assign.v === '=>') kind = 'write';
      else if (builtin) {
        const up = param.toUpperCase();
        kind = up === 'T_NO' || up === 'C_NO' ? 'readwrite' : BUILTIN_OUT_PARAMS.has(up) ? 'write' : 'read';
      } else kind = directionToKind(resolveParamDirection(this.opts, callee, param));
      this.value(a + 2, b, kind);
    } else this.scan(a, b);
  }

  /** A parameter value: a single variable gets `kind`; an expression is read. */
  private value(a: number, b: number, kind: AccessKind): void {
    const t = this.toks[a]!;
    if (kind !== 'read' && (t.t === 'id' || t.t === 'hash' || t.t === 'q' || t.t === 'addr') && !KEYWORDS.has(t.v.toUpperCase())) {
      const p = this.parsePrimary(a, b);
      if (p.end === b) {
        this.emitPrimary(p, kind);
        return;
      }
    }
    this.scan(a, b);
  }
}
