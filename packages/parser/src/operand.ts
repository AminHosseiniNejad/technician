import { normalizeAddress, parseBlockRef, type Operand } from '@technician/program-model';

const LITERAL =
  /^(TRUE|FALSE|[+-]?\d+(\.\d+)?([eE][+-]?\d+)?|(B|W|DW|L|LW)?#?16#[0-9A-F_]+|(B|W|DW)?#?2#[01_]+|(L|B|W|DW)#[+-]?\d+|(S5T|S5TIME|T|TIME|LT|D|DATE|TOD|TIME_OF_DAY|DT|DATE_AND_TIME|C)#[^\s]+|'.*'|".*"\s*#.*|(INT|DINT|REAL|BYTE|WORD|DWORD|BOOL|USINT|UINT|UDINT|SINT|LREAL|CHAR)#.+)$/i;

/** Splits `"DB_Motor".Speed` / `DB10."Motor".x` into head and member path. */
function splitHead(s: string): { head: string; rest?: string } {
  if (s.startsWith('"')) {
    const end = s.indexOf('"', 1);
    if (end < 0) return { head: s };
    const head = s.slice(0, end + 1);
    const tail = s.slice(end + 1);
    return tail.startsWith('.') ? { head, rest: tail.slice(1) } : { head };
  }
  const dot = s.indexOf('.');
  return dot < 0 ? { head: s } : { head: s.slice(0, dot), rest: s.slice(dot + 1) };
}

/** Strip quotes from each segment of a member path: Motor."Run".x -> Motor.Run.x */
export function unquotePath(p: string): string {
  return p
    .split('.')
    .map((seg) => seg.trim().replace(/^"(.*)"$/, '$1'))
    .join('.');
}

export interface ClassifyOptions {
  /**
   * Names declared in the block interface. Bare identifiers found here are
   * locals (Classic SCL writes locals without #).
   */
  localNames?: Set<string>;
}

/**
 * Classify one operand as written in STL, SCL, LAD or FBD source.
 * Never throws; anything it cannot read becomes kind 'indirect'.
 */
export function classifyOperand(rawInput: string, opts: ClassifyOptions = {}): Operand {
  const raw = rawInput.trim();
  if (raw === '') return { raw, kind: 'indirect' };

  // Indirect addressing: memory-indirect, register-indirect, DB[...], pointers.
  if (/\[/.test(raw) || /^P#/i.test(raw)) {
    return { raw, kind: 'indirect' };
  }

  if (raw.startsWith('#')) {
    return { raw, kind: 'local', name: unquotePath(raw.slice(1)) };
  }

  if (LITERAL.test(raw)) return { raw, kind: 'literal' };

  const address = normalizeAddress(raw);
  if (address) return { raw, kind: 'address', address };

  const block = parseBlockRef(raw);
  if (block) return { raw, kind: 'block', name: `${block.kind}${block.number}` };

  const { head, rest } = splitHead(raw);
  const headName = head.replace(/^"(.*)"$/, '$1');

  // DB10.DBX0.0 handled above; DB10.Member / "DB".Member here.
  const dbRef = parseBlockRef(head);
  if (rest !== undefined && (head.startsWith('"') || dbRef?.kind === 'DB')) {
    return { raw, kind: 'db-member', db: dbRef ? `DB${dbRef.number}` : headName, name: unquotePath(rest) };
  }

  if (head.startsWith('"')) {
    return { raw, kind: 'symbol', name: rest !== undefined ? `${headName}.${unquotePath(rest)}` : headName };
  }

  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(headName)) {
    const name = rest !== undefined ? `${headName}.${unquotePath(rest)}` : headName;
    if (opts.localNames?.has(headName)) return { raw, kind: 'local', name };
    return { raw, kind: 'symbol', name };
  }

  return { raw, kind: 'indirect' };
}
