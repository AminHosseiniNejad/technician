import {
  blockId,
  parseBlockRef,
  type Block,
  type BlockKind,
  type InterfaceSection,
  type Language,
  type Member,
  type SectionName,
} from '@technician/program-model';
import type { DecodedFile, ParseContext } from '../types.js';
import { analyzeStl, systemParamDirection, type CallAnalyzeOptions, type ParamDirection } from '../text/stl.js';

/**
 * STEP 7 Classic source files (.awl, and the shared parts of .scl).
 *
 * A source holds any number of blocks, each framed by a start keyword and its
 * END_ keyword:
 *   ORGANIZATION_BLOCK OB 1 ... END_ORGANIZATION_BLOCK
 *   FUNCTION_BLOCK "Motor_FB" ... END_FUNCTION_BLOCK
 *   FUNCTION FC 5 : VOID ... END_FUNCTION
 *   DATA_BLOCK DB 3 ... END_DATA_BLOCK   (instance DB: a line `FB 10` before BEGIN)
 *   TYPE UDT 1 ... END_TYPE
 * Inside: header lines (TITLE =, // comment, AUTHOR :, ... KNOW_HOW_PROTECT),
 * declarations (VAR_* ... END_VAR or STRUCT ... END_STRUCT), BEGIN, then code
 * (or DB actual values).
 */

const START = /^\s*(ORGANIZATION_BLOCK|FUNCTION_BLOCK|FUNCTION|DATA_BLOCK|TYPE)\s+(\S.*)$/i;
const KIND_OF: Record<string, BlockKind> = {
  ORGANIZATION_BLOCK: 'OB',
  FUNCTION_BLOCK: 'FB',
  FUNCTION: 'FC',
  DATA_BLOCK: 'DB',
  TYPE: 'UDT',
};

export interface SourceBlock {
  block: Block;
  file: string;
  /** Code lines after BEGIN (code blocks only). */
  code: string[];
  /** 1-based file line of code[0]. */
  codeStartLine: number;
  /** DB actual values after BEGIN: `Count := 5;`. */
  dbValues: { path: string; value: string }[];
  /** Instance DB type as written: `FB 10`, `"Motor_FB"`, `UDT 1`. */
  instanceRaw?: string;
  /** FC return type as written, e.g. VOID, INT. */
  returnType?: string;
}

// ---------------------------------------------------------------- entry

export function parseStlSource(ctx: ParseContext, file: DecodedFile): void {
  const blocks = readSourceBlocks(ctx, file, 'STL');
  finishSourceBlocks(ctx, blocks, (sb, opts) => {
    sb.block.networks = splitStlNetworks(sb.code).map((n, k) => ({
      index: k + 1,
      ...(n.title ? { title: n.title } : {}),
      ...(n.comment ? { comment: n.comment } : {}),
      language: 'STL' as Language,
      body: { kind: 'text' as const, text: n.body },
      accesses: analyzeStl(n.body, opts),
    }));
  });
}

// ---------------------------------------------------------------- block framing

/** Split a source file into blocks with header, interface and raw code. */
export function readSourceBlocks(ctx: ParseContext, file: DecodedFile, codeLanguage: 'STL' | 'SCL'): SourceBlock[] {
  const lines = file.text.split(/\r?\n/);
  const result: SourceBlock[] = [];
  const reverse = reverseSymbols(ctx);
  let i = 0;
  while (i < lines.length) {
    const m = START.exec(lines[i]!);
    if (!m) {
      i++;
      continue;
    }
    const keyword = m[1]!.toUpperCase();
    const endRe = new RegExp(`^\\s*END_${keyword}\\b`, 'i');
    let end = i + 1;
    while (end < lines.length && !endRe.test(lines[end]!) && !START.test(lines[end]!)) end++;
    if (end >= lines.length || !endRe.test(lines[end]!)) {
      ctx.diag({ severity: 'warning', code: 'unterminated-block', message: `${keyword} without END_${keyword}`, file: file.path, line: i + 1 });
    }
    try {
      result.push(readBlock(ctx, file, lines, i, end, KIND_OF[keyword]!, m[2]!, codeLanguage, reverse));
    } catch (err) {
      ctx.diag({ severity: 'warning', code: 'bad-block', message: `Block skipped: ${(err as Error).message}`, file: file.path, line: i + 1 });
    }
    i = endRe.test(lines[end] ?? '') ? end + 1 : end;
  }
  if (result.length === 0) {
    ctx.diag({ severity: 'warning', code: 'no-blocks', message: 'No block found in source file', file: file.path });
  }
  return result;
}

function reverseSymbols(ctx: ParseContext): Map<string, string> {
  const r = new Map<string, string>();
  for (const [name, ref] of ctx.blockSymbols) r.set(`${ref.kind}${ref.number}`, name);
  return r;
}

function unquote(s: string): string {
  return s.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
}

function readBlock(
  ctx: ParseContext,
  file: DecodedFile,
  lines: string[],
  start: number,
  end: number,
  kind: BlockKind,
  headRest: string,
  codeLanguage: 'STL' | 'SCL',
  reverse: Map<string, string>,
): SourceBlock {
  // Name: FB 10 | "Motor_FB" | Motor_FB ; then `: VOID` (FC return) or an instance type (SCL `DATA_BLOCK DB21 FB20`).
  const nm = /^("[^"]*"|[A-Za-z]+\s*\d+(?!\w)|[A-Za-z_]\w*)\s*(.*)$/.exec(headRest.trim());
  const nameRaw = nm?.[1] ?? headRest.trim();
  let rest = (nm?.[2] ?? '').trim();
  let returnType: string | undefined;
  if (rest.startsWith(':')) {
    returnType = rest.slice(1).replace(/;$/, '').trim();
    rest = '';
  }

  const ident = identify(ctx, file, kind, nameRaw, reverse, start + 1);
  const language: Language = kind === 'DB' ? 'DB' : kind === 'UDT' ? 'UDT' : codeLanguage;
  const block: Block = {
    id: blockId(kind, ident.number, ident.name),
    kind,
    ...(ident.number !== undefined ? { number: ident.number } : {}),
    name: ident.name,
    language,
    protected: false,
    safety: /^F_/i.test(ident.name),
    interface: [],
    networks: [],
  };

  // Header lines.
  let i = start + 1;
  const comment: string[] = [];
  for (; i < end; i++) {
    const l = lines[i]!.trim();
    if (l === '') continue;
    let m: RegExpExecArray | null;
    if ((m = /^TITLE\s*=\s*(.*)$/i.exec(l))) {
      const t = unquote(m[1]!.replace(/;$/, ''));
      if (t) block.title = t;
    } else if ((m = /^\/\/(.*)$/.exec(l))) comment.push(m[1]!.trim());
    else if ((m = /^(AUTHOR|FAMILY|NAME|VERSION)\s*:\s*(.*)$/i.exec(l))) {
      const v = unquote(m[2]!.replace(/;$/, ''));
      const key = m[1]!.toUpperCase();
      if (key === 'AUTHOR') block.author = v;
      else if (key === 'FAMILY') block.family = v;
      else if (key === 'VERSION') block.version = v;
    } else if (/^KNOW_HOW_PROTECT\b/i.test(l)) block.protected = true;
    else if (/^(CODE_VERSION1|NON_RETAIN|READ_ONLY|UNLINKED|STANDARD)\b/i.test(l) || /^\{.*\}\s*$/.test(l)) continue;
    else break;
  }
  if (comment.length) block.comment = comment.join('\n');

  // Declarations up to BEGIN (UDTs have none).
  let begin = i;
  while (begin < end && !/^\s*BEGIN\b/i.test(lines[begin]!)) begin++;
  const declText = [rest, ...lines.slice(i, begin)].join('\n');
  const decl = parseDeclarations(declText, kind, (line, message) =>
    ctx.diag({ severity: 'warning', code: 'bad-declaration', message, file: file.path, line: i + line - 1, block: block.id }),
  );
  block.interface = decl.sections;
  if (returnType && !/^VOID$/i.test(returnType)) {
    block.interface.push({ section: 'Return', members: [{ name: 'RET_VAL', datatype: returnType }] });
  }

  const sb: SourceBlock = { block, file: file.path, code: [], codeStartLine: begin + 2, dbValues: [], returnType };
  if (decl.instanceRaw) sb.instanceRaw = decl.instanceRaw;
  if (begin < end) {
    // Code may start on the BEGIN line itself in SCL ("BEGIN x := 1;"), rarely.
    const after = lines[begin]!.replace(/^\s*BEGIN\b/i, '');
    const body = lines.slice(begin + 1, end);
    if (after.trim()) {
      body.unshift(after);
      sb.codeStartLine = begin + 1;
    }
    if (kind === 'DB') sb.dbValues = readDbValues(body.join('\n'));
    else if (kind !== 'UDT') sb.code = body;
  }
  return sb;
}

function identify(
  ctx: ParseContext,
  file: DecodedFile,
  kind: BlockKind,
  nameRaw: string,
  reverse: Map<string, string>,
  line: number,
): { number?: number; name: string } {
  const ref = parseBlockRef(nameRaw);
  if (ref) return { number: ref.number, name: reverse.get(`${ref.kind}${ref.number}`) ?? `${ref.kind}${ref.number}` };
  const name = unquote(nameRaw);
  const sym = ctx.blockSymbols.get(name);
  if (sym && sym.kind === kind) return { number: sym.number, name };
  // TIA sources (Version Control Interface .scl) carry names only and there is no
  // symbol table to look numbers up in: that is normal, not worth a note.
  if (ctx.blockSymbols.size === 0) return { name };
  ctx.diag({
    severity: 'info',
    code: 'symbol-not-found',
    message: `Block "${name}" is not in the symbol table; its number is unknown`,
    file: file.path,
    line,
  });
  return { name };
}

// ---------------------------------------------------------------- declarations

interface DTok {
  t: 'w' | 'p' | 'c' | 's';
  v: string;
  line: number;
  s: number;
  e: number;
}

/** Tokenise declarations: words, punctuation (: ; , [ ] ( ) := ..), // comments, 'strings'. */
function declTokens(text: string): DTok[] {
  const toks: DTok[] = [];
  let line = 1;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i]!;
    if (c === '\n') {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const s = i;
    if (text.startsWith('//', i)) {
      while (i < n && text[i] !== '\n') i++;
      toks.push({ t: 'c', v: text.slice(s + 2, i).trim(), line, s, e: i });
      continue;
    }
    const block = text.startsWith('(*', i) ? '*)' : text.startsWith('/*', i) ? '*/' : c === '{' ? '}' : undefined;
    if (block) {
      const k = text.indexOf(block, i + 1);
      const stop = k < 0 ? n : k + block.length;
      for (; i < stop; i++) if (text[i] === '\n') line++;
      continue;
    }
    if (c === "'" || c === '"') {
      const k = text.indexOf(c, i + 1);
      i = k < 0 ? n : k + 1;
      toks.push({ t: c === "'" ? 's' : 'w', v: text.slice(s, i), line, s, e: i });
      continue;
    }
    if (text.startsWith(':=', i) || text.startsWith('..', i)) {
      i += 2;
      toks.push({ t: 'p', v: text.slice(s, i), line, s, e: i });
      continue;
    }
    if (':;,[]()'.includes(c)) {
      i++;
      toks.push({ t: 'p', v: c, line, s, e: i });
      continue;
    }
    // Word: identifiers, numbers, typed constants (T#5S, TOD#12:00:00 keeps its colons).
    while (i < n && !/[\s;,\[\]()'"]/.test(text[i]!) && !(text[i] === ':' && !/#/.test(text.slice(s, i)))) {
      if (text.startsWith('..', i)) break;
      i++;
    }
    if (i === s) i++;
    toks.push({ t: 'w', v: text.slice(s, i), line, s, e: i });
  }
  return toks;
}

const SECTION_OF: Record<string, SectionName> = {
  VAR_INPUT: 'Input',
  VAR_OUTPUT: 'Output',
  VAR_IN_OUT: 'InOut',
  VAR_TEMP: 'Temp',
  VAR_STAT: 'Static',
};

/**
 * Parse VAR_* sections (code blocks) or one STRUCT (DB, UDT). For a DB, a bare
 * type before BEGIN (`FB 10`, `"Motor_FB"`, `UDT 1`) is returned as instanceRaw.
 */
export function parseDeclarations(
  text: string,
  kind: BlockKind,
  warn: (line: number, message: string) => void,
): { sections: InterfaceSection[]; instanceRaw?: string } {
  const p = new DeclParser(declTokens(text), text, warn);
  const sections: InterfaceSection[] = [];
  let instanceRaw: string | undefined;
  const add = (section: SectionName, members: Member[]) => {
    const existing = sections.find((s) => s.section === section);
    if (existing) existing.members.push(...members);
    else sections.push({ section, members });
  };

  while (p.peek()) {
    const t = p.next()!;
    const up = t.v.toUpperCase();
    if (t.t !== 'w') continue;
    if (SECTION_OF[up] || up === 'VAR') {
      let section: SectionName = SECTION_OF[up] ?? (kind === 'FB' ? 'Static' : 'Temp');
      // VAR CONSTANT / VAR RETAIN / VAR NON_RETAIN / VAR_TEMP ... modifiers
      while (p.peek()?.t === 'w' && /^(CONSTANT|RETAIN|NON_RETAIN|DB_SPECIFIC)$/i.test(p.peek()!.v)) {
        if (p.next()!.v.toUpperCase() === 'CONSTANT') section = 'Constant';
      }
      add(section, p.members(['END_VAR']));
      p.expectWord('END_VAR');
    } else if (up === 'CONST') {
      add('Constant', p.members(['END_CONST'], true));
      p.expectWord('END_CONST');
    } else if (up === 'LABEL') {
      p.skipTo('END_LABEL');
    } else if (up === 'STRUCT') {
      add('None', p.members(['END_STRUCT']));
      p.expectWord('END_STRUCT');
    } else if (kind === 'DB' && instanceRaw === undefined && sections.length === 0) {
      // Instance type: `FB 10` (two words) or `"Motor_FB"` / `FB10` / `UDT 1`.
      const nxt = p.peek();
      instanceRaw = nxt?.t === 'w' && /^\d+$/.test(nxt.v) ? `${t.v} ${p.next()!.v}` : t.v;
    } else if (!/^END_/.test(up)) {
      warn(t.line, `Unexpected "${t.v}" in declarations`);
    }
  }
  return { sections, ...(instanceRaw ? { instanceRaw } : {}) };
}

class DeclParser {
  private i = 0;
  constructor(
    private readonly toks: DTok[],
    private readonly text: string,
    private readonly warn: (line: number, message: string) => void,
  ) {}

  peek(): DTok | undefined {
    return this.toks[this.i];
  }
  next(): DTok | undefined {
    return this.toks[this.i++];
  }
  private isP(v: string): boolean {
    const t = this.peek();
    return t?.t === 'p' && t.v === v;
  }
  expectWord(w: string): void {
    if (this.peek()?.v.toUpperCase() === w) this.i++;
    if (this.isP(';')) this.i++;
  }
  skipTo(w: string): void {
    while (this.peek() && this.peek()!.v.toUpperCase() !== w) this.i++;
    this.expectWord(w);
  }
  private skipStatement(): void {
    while (this.peek() && !this.isP(';')) this.i++;
    if (this.isP(';')) this.i++;
  }

  /** Member list until one of `stops` (not consumed). `constants`: `NAME := value;` without type. */
  members(stops: string[], constants = false): Member[] {
    const out: Member[] = [];
    let last: Member[] = [];
    let lastLine = -1;
    while (this.peek()) {
      const t = this.peek()!;
      if (t.t === 'w' && stops.includes(t.v.toUpperCase())) break;
      if (t.t === 'w' && /^(END_VAR|END_STRUCT|END_TYPE|BEGIN|VAR\w*|END_CONST)$/i.test(t.v) && !stops.includes(t.v.toUpperCase())) {
        this.warn(t.line, `Missing ${stops[0]}`);
        break;
      }
      if (t.t === 'c') {
        // A `//` comment on the line of the previous member's `;` belongs to it.
        if (t.line === lastLine) for (const m of last) m.comment = t.v;
        this.i++;
        continue;
      }
      if (t.t === 'p') {
        this.i++;
        continue;
      }
      const names: string[] = [];
      while (this.peek()?.t === 'w') {
        names.push(unquote(this.next()!.v));
        if (this.isP(',')) this.i++;
        else break;
      }
      // TIA overlay: `Bytes AT Word : Array[0..1] of Byte` is a second view of the same memory.
      let at: string | undefined;
      if (this.peek()?.t === 'w' && this.peek()!.v.toUpperCase() === 'AT' && this.toks[this.i + 1]?.t === 'w') {
        this.i++;
        at = unquote(this.next()!.v);
      }
      let member: Omit<Member, 'name'>;
      if (constants && this.isP(':=')) {
        member = { datatype: 'CONST' };
      } else if (this.isP(':')) {
        this.i++;
        member = this.type();
      } else {
        this.warn(t.line, `Cannot read declaration near "${t.v}"`);
        this.skipStatement();
        continue;
      }
      if (this.isP(':=')) {
        this.i++;
        const init = this.rawUntilSemicolon();
        if (init) member.initial = init;
      }
      lastLine = this.peek()?.line ?? -1;
      if (this.isP(';')) this.i++;
      if (at) member.at = at;
      last = names.map((name) => ({ name, ...structuredClone(member) }));
      out.push(...last);
    }
    return out;
  }

  private rawUntilSemicolon(): string {
    const first = this.peek();
    let lastTok: DTok | undefined;
    let depth = 0;
    while (this.peek()) {
      const t = this.peek()!;
      if (t.t === 'p' && (t.v === '(' || t.v === '[')) depth++;
      if (t.t === 'p' && (t.v === ')' || t.v === ']')) depth--;
      if (depth <= 0 && t.t === 'p' && t.v === ';') break;
      if (t.t === 'w' && /^(END_VAR|END_STRUCT|END_CONST)$/i.test(t.v)) break;
      if (t.t !== 'c') lastTok = t;
      this.i++;
    }
    return first && lastTok ? this.text.slice(first.s, lastTok.e).replace(/\s+/g, ' ').trim() : '';
  }

  /** STRUCT ... END_STRUCT | ARRAY [..] OF type | UDT 1 | FB 10 | STRING[20] | "Name" | INT */
  private type(): Omit<Member, 'name'> {
    const t = this.next();
    if (!t) return { datatype: '?' };
    const up = t.v.toUpperCase();
    if (up === 'STRUCT') {
      const members = this.members(['END_STRUCT']);
      if (this.peek()?.v.toUpperCase() === 'END_STRUCT') this.i++;
      return { datatype: 'STRUCT', members };
    }
    if (up === 'ARRAY' && this.isP('[')) {
      const open = this.next()!;
      while (this.peek() && !this.isP(']')) this.i++;
      const close = this.next();
      const dims = this.text.slice(open.e, close ? close.s : open.e).replace(/\s+/g, '');
      if (this.peek()?.v.toUpperCase() === 'OF') this.i++;
      const inner = this.type();
      return { ...inner, datatype: `ARRAY[${dims}] OF ${inner.datatype}` };
    }
    if (/^(UDT|FB|SFB|FC|SFC|DB)$/.test(up) && this.peek()?.t === 'w' && /^\d+$/.test(this.peek()!.v)) {
      return { datatype: `${t.v} ${this.next()!.v}` };
    }
    if ((up === 'STRING' || up === 'WSTRING') && this.isP('[')) {
      this.i++;
      const len = this.peek()?.t === 'w' ? this.next()!.v : '';
      if (this.isP(']')) this.i++;
      return { datatype: `${t.v}[${len}]` };
    }
    return { datatype: t.v };
  }
}

/** DB actual values after BEGIN: `Count := 5;`, `Line.Mode := 2;`, `Data[0] := 1;`. */
function readDbValues(text: string): { path: string; value: string }[] {
  const out: { path: string; value: string }[] = [];
  const re = /([A-Za-z_"][\w".\[\], ]*?)\s*:=\s*([^;]*);/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push({ path: m[1]!.trim(), value: m[2]!.trim() });
  return out;
}

function findMember(members: Member[], path: string[]): Member | undefined {
  const [head, ...rest] = path;
  const m = members.find((x) => x.name === head);
  if (!m || rest.length === 0) return m;
  return m.members ? findMember(m.members, rest) : undefined;
}

// ---------------------------------------------------------------- finishing

/** Resolution of block names and parameter directions over every block known so far. */
export function makeCallOptions(ctx: ParseContext, extra: Block[]) {
  const all = (): Block[] => [...ctx.model.blocks, ...extra];

  const resolveBlock = (name: string): { kind: BlockKind; number: number } | undefined => {
    const ref = parseBlockRef(name);
    if (ref) return ref;
    const n = unquote(name);
    const sym = ctx.blockSymbols.get(n);
    if (sym) return sym;
    const b = all().find((x) => x.name === n && x.number !== undefined);
    return b ? { kind: b.kind, number: b.number! } : undefined;
  };

  const findBlock = (name: string): Block | undefined => {
    const ref = resolveBlock(name);
    const id = ref ? `${ref.kind}${ref.number}` : undefined;
    return all().find((b) => (id ? b.id === id : b.name === unquote(name)));
  };

  const directionIn = (callee: string, param: string): ParamDirection | undefined => {
    const b = findBlock(callee);
    if (b) {
      for (const s of b.interface) {
        if (!s.members.some((m) => m.name === param)) continue;
        if (s.section === 'Input') return 'in';
        if (s.section === 'Output' || s.section === 'Return') return 'out';
        if (s.section === 'InOut') return 'inout';
      }
      if (param === 'RET_VAL') return 'out';
    }
    const ref = resolveBlock(callee);
    return systemParamDirection(ref ? `${ref.kind}${ref.number}` : unquote(callee), param);
  };

  /** Options for analysing code of `current`: `#Inst` resolves through its interface. */
  return (current: Block, localNames?: Set<string>): CallAnalyzeOptions => ({
    ...(localNames ? { localNames } : {}),
    resolveBlock,
    paramDirection(callee, param) {
      if (!callee.startsWith('#')) return directionIn(callee, param);
      const path = callee.slice(1).split('.');
      for (const s of current.interface) {
        const m = findMember(s.members, path);
        if (m) return directionIn(m.datatype, param);
      }
      return undefined;
    },
  });
}

/**
 * Second pass over the blocks of one file: link instance DBs to their FB, apply
 * DB values, analyse code (via `analyze`) and add everything to the model.
 */
export function finishSourceBlocks(
  ctx: ParseContext,
  blocks: SourceBlock[],
  analyze: (sb: SourceBlock, opts: CallAnalyzeOptions) => void,
): void {
  const optsFor = makeCallOptions(ctx, blocks.map((b) => b.block));
  const all = () => [...ctx.model.blocks, ...blocks.map((b) => b.block)];

  for (const sb of blocks) {
    const b = sb.block;
    if (sb.instanceRaw) {
      const ref = parseBlockRef(sb.instanceRaw);
      const name = unquote(sb.instanceRaw);
      const sym = ref ?? ctx.blockSymbols.get(name);
      b.instanceOf = sym ? `${sym.kind}${sym.number}` : name;
      const type = all().find((x) => x.id === b.instanceOf || x.name === name);
      if (type) {
        b.interface = structuredClone(type.interface.filter((s) => s.section !== 'Temp' && s.section !== 'Return'));
      }
    }
    for (const v of sb.dbValues) {
      if (v.path.includes('[')) continue; // array element values are not modelled
      const path = v.path.split('.').map(unquote);
      for (const s of b.interface) {
        const m = findMember(s.members, path);
        if (m) {
          m.initial = v.value;
          break;
        }
      }
    }
    if (b.kind !== 'DB' && b.kind !== 'UDT' && !b.protected) {
      analyze(sb, optsFor(b, localNames(b)));
    }
  }
  ctx.model.blocks.push(...blocks.map((b) => b.block));
}

/** Top-level interface names (and the FC name itself, used as return value in SCL). */
export function localNames(b: Block): Set<string> {
  const s = new Set<string>();
  for (const sec of b.interface) for (const m of sec.members) s.add(m.name);
  if (b.kind === 'FC') s.add(b.name);
  return s;
}

// ---------------------------------------------------------------- STL networks

interface RawNetwork {
  title?: string;
  comment?: string;
  body: string;
}

/**
 * Split STL code at `NETWORK` lines. Each network starts with an optional
 * `TITLE =` line and `//` comment lines; the rest is the body.
 */
export function splitStlNetworks(code: string[]): RawNetwork[] {
  const groups: string[][] = [];
  for (const line of code) {
    if (/^\s*NETWORK\s*$/i.test(line)) groups.push([]);
    else if (groups.length === 0) {
      if (line.trim()) groups.push([line]); // code without NETWORK keyword
    } else groups[groups.length - 1]!.push(line);
  }
  return groups.map((g) => {
    let k = 0;
    while (k < g.length && !g[k]!.trim()) k++;
    const net: RawNetwork = { body: '' };
    const t = /^\s*TITLE\s*=(.*)$/i.exec(g[k] ?? '');
    if (t) {
      if (t[1]!.trim()) net.title = t[1]!.trim();
      k++;
    }
    const comment: string[] = [];
    while (k < g.length && /^\s*\/\//.test(g[k]!)) comment.push(g[k++]!.trim().slice(2).trim());
    if (comment.length) net.comment = comment.join('\n');
    net.body = dedent(g.slice(k));
    return net;
  });
}

/** Trim blank edges and remove the common indentation. */
export function dedent(lines: string[]): string {
  const l = lines.map((x) => x.replace(/\s+$/, ''));
  while (l.length && !l[0]) l.shift();
  while (l.length && !l[l.length - 1]) l.pop();
  const indent = Math.min(...l.filter((x) => x).map((x) => /^\s*/.exec(x)![0].length));
  return l.map((x) => x.slice(Number.isFinite(indent) ? indent : 0)).join('\n');
}
