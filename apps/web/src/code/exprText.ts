/**
 * Code-to-text display helpers (R2): turn an Assignment / Expr into tokens so every operand
 * can be a button that opens the xref sheet. Pure, no React.
 */
import type { Assignment, Expr } from '@technician/api-contract';

export type ExprToken =
  | { t: 'ref'; text: string; key: string; label: string; target?: boolean }
  | { t: 'kw' | 'op' | 'punct' | 'const' | 'opaque' | 'text'; text: string };

/** Operator strength: OR < XOR < AND < NOT; atoms bind tightest. */
const PREC = { or: 1, xor: 2, and: 3, not: 4, atom: 5 } as const;

function precOf(e: Expr): number {
  switch (e.op) {
    case 'or':
      return PREC.or;
    case 'xor':
      return PREC.xor;
    case 'and':
      return PREC.and;
    case 'not':
      return PREC.not;
    case 'ref':
      return e.negated ? PREC.not : PREC.atom;
    case 'cmp':
      // A comparison inside AND/OR is bracketed for readability.
      return PREC.not;
    default:
      return PREC.atom;
  }
}

const KW: Record<'and' | 'or' | 'xor', string> = { and: 'AND', or: 'OR', xor: 'XOR' };

/**
 * Tokens of an expression, Siemens-style: quotes kept in labels, AND/OR/XOR/NOT, parentheses
 * only where the operator order needs them (`("Start_PB" OR "Motor_Run") AND NOT "Stop_PB"`).
 */
export function exprTokens(e: Expr): ExprToken[] {
  const out: ExprToken[] = [];
  const sp = () => out.push({ t: 'text', text: ' ' });
  const sub = (x: Expr, minPrec: number) => {
    const paren = precOf(x) < minPrec;
    if (paren) out.push({ t: 'punct', text: '(' });
    walk(x);
    if (paren) out.push({ t: 'punct', text: ')' });
  };
  const walk = (x: Expr): void => {
    switch (x.op) {
      case 'ref':
        if (x.negated) {
          out.push({ t: 'kw', text: 'NOT' });
          sp();
        }
        out.push({ t: 'ref', text: x.label, key: x.key, label: x.label });
        return;
      case 'const':
        out.push({ t: 'const', text: x.value });
        return;
      case 'and':
      case 'or':
      case 'xor': {
        const p = PREC[x.op];
        x.args.forEach((a, i) => {
          if (i > 0) {
            sp();
            out.push({ t: 'kw', text: KW[x.op as 'and' | 'or' | 'xor'] });
            sp();
          }
          // Same operator on the right needs no brackets (associative); a weaker one does.
          sub(a, p);
        });
        return;
      }
      case 'not':
        out.push({ t: 'kw', text: 'NOT' });
        sp();
        sub(x.arg, PREC.not);
        return;
      case 'edge':
        out.push({ t: 'kw', text: x.kind === 'pos' ? 'P_TRIG' : 'N_TRIG' }, { t: 'punct', text: '(' });
        walk(x.arg);
        out.push({ t: 'punct', text: ')' });
        return;
      case 'cmp':
        sub(x.left, PREC.atom);
        sp();
        out.push({ t: 'op', text: x.cmp });
        sp();
        sub(x.right, PREC.atom);
        return;
      case 'call':
        out.push({ t: 'kw', text: x.name }, { t: 'punct', text: '(' });
        x.args.forEach((a, i) => {
          if (i > 0) out.push({ t: 'punct', text: ', ' });
          out.push({ t: 'text', text: `${a.name} ` }, { t: 'op', text: ':=' });
          sp();
          walk(a.value);
        });
        out.push({ t: 'punct', text: ')' });
        return;
      case 'opaque':
        out.push({ t: 'opaque', text: `[${x.text}]` });
        return;
    }
  };
  walk(e);
  return out;
}

/** Plain text of tokens. */
export const tokensText = (tokens: ExprToken[]) => tokens.map((x) => x.text).join('');

/** Every operand of an expression (with duplicates removed, in order). */
export function exprRefs(e: Expr): { key: string; label: string }[] {
  const out: { key: string; label: string }[] = [];
  const seen = new Set<string>();
  const walk = (x: Expr): void => {
    switch (x.op) {
      case 'ref':
        if (!seen.has(x.key + '\u0000' + x.label)) {
          seen.add(x.key + '\u0000' + x.label);
          out.push({ key: x.key, label: x.label });
        }
        return;
      case 'and':
      case 'or':
      case 'xor':
        x.args.forEach(walk);
        return;
      case 'not':
      case 'edge':
        walk(x.arg);
        return;
      case 'cmp':
        walk(x.left);
        walk(x.right);
        return;
      case 'call':
        x.args.forEach((a) => walk(a.value));
        return;
      default:
        return;
    }
  };
  walk(e);
  return out;
}

const KEYWORDS = /(\b(?:AND|OR|XOR|NOT|SET|RESET|IF|THEN|P_TRIG|N_TRIG)\b|:=|<>|<=|>=|==)/;
const IDENT = /[A-Za-z0-9_]/;

/** Split plain text into keyword / operator / text tokens. */
function plainTokens(text: string): ExprToken[] {
  const out: ExprToken[] = [];
  for (const part of text.split(KEYWORDS)) {
    if (!part) continue;
    if (/^[A-Z_]+$/.test(part) && KEYWORDS.test(part)) out.push({ t: 'kw', text: part });
    else if (/^(:=|<>|<=|>=|==)$/.test(part)) out.push({ t: 'op', text: part });
    else out.push({ t: 'text', text: part });
  }
  return out;
}

/**
 * Tokens of a rendered line, keeping the server's exact text: each known operand label
 * (longest first, on identifier boundaries) becomes a ref token. Text in `[...]` (opaque parts)
 * is never searched for operands.
 */
export function tokenizeText(text: string, refs: { key: string; label: string }[], targetKey?: string): ExprToken[] {
  const labels = [...refs].filter((r) => r.label).sort((a, b) => b.label.length - a.label.length);
  const out: ExprToken[] = [];
  let plain = '';
  let targetDone = false;
  const flush = () => {
    if (plain) out.push(...plainTokens(plain));
    plain = '';
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '[') {
      // Opaque part: kept whole, up to the matching bracket.
      let depth = 0;
      let j = i;
      for (; j < text.length; j++) {
        if (text[j] === '[') depth++;
        else if (text[j] === ']' && --depth === 0) break;
      }
      flush();
      out.push({ t: 'opaque', text: text.slice(i, j + 1) });
      i = j + 1;
      continue;
    }
    {
      const prev = i > 0 ? text[i - 1]! : '';
      const hit = labels.find((r) => {
        if (!text.startsWith(r.label, i)) return false;
        const next = text[i + r.label.length] ?? '';
        const first = r.label[0]!;
        // Bare identifiers (#Run, Start_PB) need boundaries on both sides; quoted labels only after.
        if (IDENT.test(first) || first === '#') {
          if (prev && (IDENT.test(prev) || prev === '#' || prev === '.')) return false;
        }
        return !(next && IDENT.test(next));
      });
      if (hit) {
        flush();
        const isTarget = !targetDone && hit.key === targetKey;
        if (isTarget) targetDone = true;
        out.push({ t: 'ref', text: hit.label, key: hit.key, label: hit.label, ...(isTarget ? { target: true } : {}) });
        i += hit.label.length;
        continue;
      }
    }
    plain += ch;
    i++;
  }
  flush();
  return out;
}

/**
 * Tokens of one assignment: the server's `text` with clickable operands (target first).
 * Falls back to rendering the expression when the text is empty.
 */
export function assignmentTokens(a: Assignment): ExprToken[] {
  const refs = [a.target, ...exprRefs(a.expr)];
  if (a.text.trim()) return tokenizeText(a.text, refs, a.target.key);
  const head: ExprToken[] =
    a.kind === 'S' || a.kind === 'R'
      ? [{ t: 'kw', text: a.kind === 'S' ? 'SET' : 'RESET' }, { t: 'text', text: ' ' }, { t: 'ref', text: a.target.label, key: a.target.key, label: a.target.label, target: true }, { t: 'text', text: ' ' }, { t: 'kw', text: 'IF' }, { t: 'text', text: ' ' }]
      : [{ t: 'ref', text: a.target.label, key: a.target.key, label: a.target.label, target: true }, { t: 'text', text: ' ' }, { t: 'op', text: ':=' }, { t: 'text', text: ' ' }];
  return [...head, ...exprTokens(a.expr)];
}

/** One STL/SCL source line with its trailing `// reads X` / `// writes X` annotation split off. */
export function splitAnnotation(line: string): { code: string; note?: string } {
  const m = /^(.*?)\s*\/\/\s*((?:reads|writes|opens|calls|läser|skriver)\b.*)$/i.exec(line);
  if (!m) return { code: line };
  return { code: m[1]!, note: m[2]! };
}
