import type { Expr } from '@technician/api-contract';
import { normalizeAddress, parseBlockRef, type Access, type Block, type Operand } from '@technician/program-model';
import type { XrefIndex } from '@technician/xref';
import { opaque } from './expr.js';

/** Per-block context for turning operands into refs with cross-reference keys. */
export interface OperandCtx {
  index: XrefIndex;
  block: Block;
  localNames: Set<string>;
}

export function makeCtx(index: XrefIndex, block: Block): OperandCtx {
  const localNames = new Set<string>();
  for (const s of block.interface) for (const m of s.members) localNames.add(m.name);
  return { index, block, localNames };
}

/** Display label for a cross-reference key, Siemens style: "Tag", %I0.0, "DB".member, #local. */
export function labelForKey(key: string): string {
  const sep = key.indexOf(':');
  const kind = key.slice(0, sep);
  const rest = key.slice(sep + 1);
  switch (kind) {
    case 'tag':
      return `"${rest}"`;
    case 'addr':
      return rest;
    case 'db': {
      const dot = rest.indexOf('.');
      return dot < 0 ? `"${rest}"` : `"${rest.slice(0, dot)}".${rest.slice(dot + 1)}`;
    }
    case 'local': {
      const dot = rest.indexOf('.');
      return `#${rest.slice(dot + 1)}`;
    }
    case 'block':
      return `"${rest}"`;
    default:
      return key;
  }
}

export function operandExpr(op: Operand | undefined, ctx: OperandCtx): Expr {
  if (!op) return opaque('?');
  if (op.kind === 'literal') return { op: 'const', value: op.raw };
  if (op.kind === 'indirect') return opaque(op.raw);
  const key = ctx.index.keyFor(op, ctx.block.id);
  if (!key) return opaque(op.raw);
  if (key.startsWith('block:')) {
    const b = ctx.index.blocksById.get(key.slice(6));
    return { op: 'ref', key, label: `"${b?.name ?? key.slice(6)}"` };
  }
  return { op: 'ref', key, label: labelForKey(key) };
}

const LITERAL =
  /^(TRUE|FALSE|[+-]?\d+(\.\d+)?([eE][+-]?\d+)?|(B|W|DW|L|LW)?#?16#[0-9A-F_]+|(B|W|DW)?#?2#[01_]+|(L|B|W|DW)#[+-]?\d+|(S5T|S5TIME|T|TIME|LT|D|DATE|TOD|TIME_OF_DAY|DT|DATE_AND_TIME|C)#[^\s]+|'.*'|(INT|DINT|REAL|BYTE|WORD|DWORD|BOOL|USINT|UINT|UDINT|SINT|LREAL|CHAR)#.+)$/i;

function unquotePath(p: string): string {
  return p
    .split('.')
    .map((seg) => seg.trim().replace(/^"(.*)"$/, '$1'))
    .join('.');
}

/** Small operand classifier (same rules as the parser's), used when no access matches the text. */
export function classify(rawInput: string, localNames?: Set<string>): Operand {
  const raw = rawInput.trim();
  if (!raw) return { raw, kind: 'indirect' };
  if (raw.includes('[') || /^P#/i.test(raw)) return { raw, kind: 'indirect' };
  if (raw.startsWith('#')) return { raw, kind: 'local', name: unquotePath(raw.slice(1)) };
  if (LITERAL.test(raw)) return { raw, kind: 'literal' };
  const address = normalizeAddress(raw);
  if (address) return { raw, kind: 'address', address };
  const br = parseBlockRef(raw);
  if (br) return { raw, kind: 'block', name: `${br.kind}${br.number}` };
  let head = raw;
  let rest: string | undefined;
  if (raw.startsWith('"')) {
    const end = raw.indexOf('"', 1);
    if (end > 0) {
      head = raw.slice(0, end + 1);
      const tail = raw.slice(end + 1);
      if (tail.startsWith('.')) rest = tail.slice(1);
    }
  } else {
    const dot = raw.indexOf('.');
    if (dot >= 0) {
      head = raw.slice(0, dot);
      rest = raw.slice(dot + 1);
    }
  }
  const headName = head.replace(/^"(.*)"$/, '$1');
  const dbRef = parseBlockRef(head);
  if (rest !== undefined && (head.startsWith('"') || dbRef?.kind === 'DB')) {
    return { raw, kind: 'db-member', db: dbRef ? `DB${dbRef.number}` : headName, name: unquotePath(rest) };
  }
  if (head.startsWith('"')) return { raw, kind: 'symbol', name: rest !== undefined ? `${headName}.${unquotePath(rest)}` : headName };
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(headName)) {
    const name = rest !== undefined ? `${headName}.${unquotePath(rest)}` : headName;
    return { raw, kind: localNames?.has(headName) ? 'local' : 'symbol', name };
  }
  return { raw, kind: 'indirect' };
}

function squash(s: string): string {
  return s.replace(/\s+/g, '');
}

/**
 * Operand for source text on one line: the parser's access when it recorded the same text
 * (keeps its classification), otherwise the local classifier.
 */
export function operandOnLine(raw: string, line: number | undefined, accesses: Access[], ctx: OperandCtx): Operand {
  const want = squash(raw);
  let fallback: Operand | undefined;
  for (const a of accesses) {
    if (squash(a.operand.raw) !== want) continue;
    if (a.line === line) return a.operand;
    fallback ??= a.operand;
  }
  return fallback ?? classify(raw, ctx.localNames);
}
