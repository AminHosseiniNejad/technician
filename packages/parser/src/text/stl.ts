import {
  formatAddress,
  parseAddress,
  parseBlockRef,
  type Access,
  type AccessKind,
  type BlockKind,
  type Operand,
} from '@technician/program-model';
import { classifyOperand, unquotePath, type ClassifyOptions } from '../operand.js';

export type ParamDirection = 'in' | 'out' | 'inout';

/**
 * Options shared by the STL and SCL analysers. Everything is optional; without
 * it the analysers stay conservative (call parameters become 'readwrite').
 */
export interface CallAnalyzeOptions extends ClassifyOptions {
  /**
   * Direction of a parameter of the called block. `callee` is the block as
   * written without quotes ("FB10", "Motor_FB", "SFC20", "BLKMOV") or, for a
   * multi-instance / local instance call, "#" + the instance path ("#Motor1").
   */
  paramDirection?(callee: string, param: string): ParamDirection | undefined;
  /** Resolve a symbolic block name ("Recipe_DB") to kind and number. */
  resolveBlock?(name: string): { kind: BlockKind; number: number } | undefined;
}

export type StlOptions = CallAnalyzeOptions;

// ---------------------------------------------------------------- system blocks

const TIMER_PARAMS: Record<string, ParamDirection> = { IN: 'in', PT: 'in', Q: 'out', ET: 'out' };
const BLKMOV_PARAMS: Record<string, ParamDirection> = { SRCBLK: 'in', RET_VAL: 'out', DSTBLK: 'out' };
const FILL_PARAMS: Record<string, ParamDirection> = { BVAL: 'in', RET_VAL: 'out', BLK: 'out' };
const CTU_PARAMS: Record<string, ParamDirection> = { CU: 'in', R: 'in', PV: 'in', Q: 'out', CV: 'out' };
const CTD_PARAMS: Record<string, ParamDirection> = { CD: 'in', LOAD: 'in', PV: 'in', Q: 'out', CV: 'out' };
const CTUD_PARAMS: Record<string, ParamDirection> = { CU: 'in', CD: 'in', R: 'in', LOAD: 'in', PV: 'in', QU: 'out', QD: 'out', CV: 'out' };

/** Parameter directions of the few system blocks that matter for the cross-reference. */
const SYSTEM_PARAMS: Record<string, Record<string, ParamDirection>> = {
  SFC20: BLKMOV_PARAMS,
  BLKMOV: BLKMOV_PARAMS,
  SFC21: FILL_PARAMS,
  FILL: FILL_PARAMS,
  SFB3: TIMER_PARAMS,
  TP: TIMER_PARAMS,
  SFB4: TIMER_PARAMS,
  TON: TIMER_PARAMS,
  SFB5: TIMER_PARAMS,
  TOF: TIMER_PARAMS,
  SFB0: CTU_PARAMS,
  CTU: CTU_PARAMS,
  SFB1: CTD_PARAMS,
  CTD: CTD_PARAMS,
  SFB2: CTUD_PARAMS,
  CTUD: CTUD_PARAMS,
};

/** Direction of a system block parameter (SFC 20, SFB 4 / TON, ...), if known. */
export function systemParamDirection(callee: string, param: string): ParamDirection | undefined {
  return SYSTEM_PARAMS[callee.replace(/\s+/g, '').toUpperCase()]?.[param.toUpperCase()];
}

export function resolveParamDirection(opts: CallAnalyzeOptions, callee: string, param: string): ParamDirection | undefined {
  return opts.paramDirection?.(callee, param) ?? systemParamDirection(callee, param);
}

export function directionToKind(d: ParamDirection | undefined): AccessKind {
  return d === 'in' ? 'read' : d === 'out' ? 'write' : 'readwrite';
}

// ---------------------------------------------------------------- instruction tables

const READ = new Set(['A', 'AN', 'O', 'ON', 'X', 'XN', 'U', 'UN', 'L', 'LC']);
/** Writes: assign, set/reset, transfer, timer starts (English SP/SE/SD/SS/SF, German SI/SV/SE/SS/SA), timer enable. */
const WRITE = new Set(['=', 'S', 'R', 'T', 'SP', 'SE', 'SD', 'SS', 'SF', 'SI', 'SV', 'SA', 'FR', 'TAR1', 'TAR2']);
/** Edge memory bits and counters (CU/CD English, ZV/ZR German) are read and written. */
const READWRITE = new Set(['FP', 'FN', 'CU', 'CD', 'ZV', 'ZR']);
const JUMPS = new Set([
  'JU', 'JC', 'JCN', 'JCB', 'JNB', 'JBI', 'JNBI', 'JO', 'JOS', 'JZ', 'JN', 'JP', 'JM', 'JPZ', 'JMZ', 'JUO', 'JL', 'JMP', 'JMPN', 'LOOP',
  'SPA', 'SPB', 'SPBN', 'SPBB', 'SPBNB', 'SPBI', 'SPBIN', 'SPO', 'SPS', 'SPZ', 'SPN', 'SPP', 'SPM', 'SPPZ', 'SPMZ', 'SPU', 'SPL',
]);
/** Register keywords that look like operands: L DBNO, L DBLG, L STW, T STW. */
const REGISTER_OPERANDS = /^(DBNO|DBLG|DINO|DILG|STW)$/i;

interface DbRegister {
  number?: number;
  name?: string;
}

interface StlState {
  /** Shared DB register (OPN DB / fully qualified DB access). */
  db?: DbRegister;
  /** Instance DB register (OPN DI). */
  di?: DbRegister;
  /** Open CALL whose parameter lines follow. */
  call?: { callee: string };
}

/**
 * Analyse STL (AWL) text of one network and return every operand access and call.
 * Accepts English and German mnemonics. Indirect addressing is marked unresolved.
 * Used for Classic .awl sources and for TIA STL networks reconstructed from SimaticML.
 *
 * The DB registers are tracked inside the network so `OPN DB 10` + `L DBW 2`
 * resolves to %DB10.DBW2. They are unknown at the network start, after labels
 * (jump targets) and after calls; DBW/DIW accesses then stay unresolved.
 */
export function analyzeStl(text: string, opts: StlOptions = {}): Access[] {
  const out: Access[] = [];
  const st: StlState = {};
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    analyzeLine(stripComment(lines[i]!).trim(), i + 1, st, opts, out);
  }
  return out;
}

function analyzeLine(input: string, line: number, st: StlState, opts: StlOptions, out: Access[]): void {
  let s = input.replace(/;\s*$/, '').trim();
  if (!s) return;

  // Parameter line of the preceding CALL: `Start := I 0.0,` (last one ends with `)`).
  const param = /^\(?\s*([A-Za-z_]\w*)\s*:=\s*(.*)$/.exec(s);
  if (st.call && param) {
    callParam(param[1]!, param[2]!, line, st, opts, out);
    return;
  }
  st.call = undefined;

  // Jump label `M001:` in front of an instruction (not `:=`). A jump target: DB registers unknown.
  const label = /^([A-Za-z_]\w*)\s*:(?!=)\s*(.*)$/.exec(s);
  if (label) {
    st.db = undefined;
    st.di = undefined;
    s = label[2]!.trim();
    if (!s) return;
  }

  const m = /^(\S+?)(?:\s+(.*))?$/.exec(s);
  if (!m) return;
  const mn = m[1]!.toUpperCase();
  const op = (m[2] ?? '').trim();

  if (JUMPS.has(mn)) return; // jump labels are not operands
  if (mn === 'CALL' || mn === 'UC' || mn === 'CC') return callInstruction(mn, op, line, st, opts, out);
  if (mn === 'OPN' || mn === 'AUF') return openInstruction(op, line, st, opts, out);
  if (mn === 'CDB') {
    [st.db, st.di] = [st.di, st.db];
    return;
  }
  if (!op || REGISTER_OPERANDS.test(op)) return;

  if (mn === 'LAR1' || mn === 'LAR2' || mn === 'L') {
    // Loading a pointer to a named area: the area may be accessed later through the register.
    if (isAreaPointer(op)) {
      out.push({ operand: { raw: op, kind: 'indirect' }, kind: 'readwrite', line, unresolved: true, note: 'pointer (P#)' });
      return;
    }
  }

  if (READ.has(mn)) return emitOperand(op, 'read', line, st, opts, out);
  if (WRITE.has(mn)) return emitOperand(op, 'write', line, st, opts, out);
  if (READWRITE.has(mn)) return emitOperand(op, 'readwrite', line, st, opts, out);
  if (mn === 'LAR1' || mn === 'LAR2') return emitOperand(op, 'read', line, st, opts, out);
  // Accumulator / shift / arithmetic instructions take only constants; anything else
  // unknown that names memory is kept conservatively as readwrite.
  emitOperand(op, 'readwrite', line, st, opts, out, `unknown instruction ${mn}`);
}

/** `P#M 10.0`, `P#DB5.DBX 0.0 BYTE 20`, `P##Data`, `P#"Sym"`: a pointer to named memory. */
function isAreaPointer(op: string): boolean {
  return /^P#/i.test(op) && !/^P#\s*\d+\.\d+$/i.test(op);
}

function emitOperand(
  op: string,
  kind: AccessKind,
  line: number,
  st: StlState,
  opts: StlOptions,
  out: Access[],
  note?: string,
  pointerNote = 'pointer (P#)',
): void {
  if (/^P#/i.test(op)) {
    if (isAreaPointer(op)) out.push({ operand: { raw: op, kind: 'indirect' }, kind, line, unresolved: true, note: pointerNote });
    return; // P#10.0 alone is an offset constant
  }
  if (op.includes('[')) return indirectOperand(op, kind, line, st, opts, out);

  const operand = classifyOperand(op, opts);
  if (operand.kind === 'literal') return;
  const acc: Access = { operand, kind, line };
  if (note) acc.note = note;

  if (operand.kind === 'address' && operand.address) {
    const parsed = parseAddress(operand.address);
    if (parsed?.area === 'DB' && parsed.db === undefined) {
      // DBW 2 without DB number: the DB opened before.
      const n = registerNumber(st.db, opts);
      if (n !== undefined) operand.address = formatAddress({ ...parsed, db: n });
      else markUnresolved(acc, st.db ? `open DB ${st.db.name ?? '?'}` : 'open DB unknown');
    } else if (parsed?.area === 'DI') {
      const n = registerNumber(st.di, opts);
      if (n !== undefined) operand.address = formatAddress({ ...parsed, area: 'DB', db: n });
      else markUnresolved(acc, 'instance DB (DI register)');
    } else if (parsed?.area === 'DB' && parsed.db !== undefined) {
      st.db = { number: parsed.db }; // a fully qualified access loads the DB register
    }
  } else if (operand.kind === 'db-member' && operand.db) {
    const ref = parseBlockRef(operand.db);
    st.db = ref ? { number: ref.number } : { name: operand.db };
  }
  out.push(acc);
}

function markUnresolved(acc: Access, note: string): void {
  acc.unresolved = true;
  acc.note = note;
}

function registerNumber(reg: DbRegister | undefined, opts: StlOptions): number | undefined {
  if (!reg) return undefined;
  if (reg.number !== undefined) return reg.number;
  if (reg.name) {
    const r = opts.resolveBlock?.(reg.name);
    if (r && r.kind === 'DB') return r.number;
  }
  return undefined;
}

/**
 * `MW [MD 10]`, `DBW [#ptr]` (memory-indirect) and `DBW [AR1,P#0.0]`
 * (register-indirect): the target is unknown; the pointer operand itself is read.
 */
function indirectOperand(op: string, kind: AccessKind, line: number, st: StlState, opts: StlOptions, out: Access[]): void {
  const m = /\[\s*(.*?)\s*\]/.exec(op);
  const inner = m?.[1] ?? '';
  const register = /^AR[12]\b/i.test(inner);
  if (inner && !register) emitOperand(inner, 'read', line, st, opts, out);
  out.push({
    operand: { raw: op, kind: 'indirect' },
    kind,
    line,
    unresolved: true,
    note: register ? 'register-indirect' : 'memory-indirect',
  });
}

function openInstruction(op: string, line: number, st: StlState, opts: StlOptions, out: Access[]): void {
  const isDi = /^DI\b/i.test(op);
  const setReg = (r: DbRegister | undefined) => (isDi ? (st.di = r) : (st.db = r));
  if (!op) return;

  if (op.includes('[')) {
    const inner = /\[\s*(.*?)\s*\]/.exec(op)?.[1];
    if (inner) emitOperand(inner, 'read', line, st, opts, out);
    out.push({ operand: { raw: op, kind: 'indirect' }, kind: 'open', line, unresolved: true, note: `OPN ${isDi ? 'DI' : 'DB'} indirect` });
    setReg(undefined);
    return;
  }
  const num = /^D[BI]\s*(\d+)$/i.exec(op);
  if (num) {
    out.push({ operand: { raw: op, kind: 'block', name: `DB${num[1]}` }, kind: 'open', line });
    setReg({ number: Number(num[1]) });
    return;
  }
  if (op.startsWith('#')) {
    // BLOCK_DB parameter: which DB is opened is decided by the caller.
    out.push({ operand: classifyOperand(op, opts), kind: 'open', line, unresolved: true, note: 'OPN via block parameter' });
    setReg(undefined);
    return;
  }
  const name = unquotePath(op);
  const ref = opts.resolveBlock?.(name);
  out.push({ operand: { raw: op, kind: 'block', name }, kind: 'open', line });
  setReg({ name, number: ref?.kind === 'DB' ? ref.number : undefined });
}

/** Split at commas outside double quotes and brackets. */
function splitTopComma(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let cur = '';
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '[') depth++;
    else if (!quoted && ch === ']') depth--;
    if (ch === ',' && !quoted && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim());
}

/** Index of the first '(' outside quotes, or -1. */
function openParen(s: string): number {
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"') quoted = !quoted;
    else if (!quoted && s[i] === '(') return i;
  }
  return -1;
}

/** Block operand for a call target or instance DB: FB 10 -> FB10, "Motor_FB" -> Motor_FB. */
function blockOperand(raw: string): Operand {
  const ref = parseBlockRef(raw);
  if (ref) return { raw, kind: 'block', name: `${ref.kind}${ref.number}` };
  return { raw, kind: 'block', name: unquotePath(raw) };
}

/**
 * CALL FB 10 , DB 11 / CALL "Motor_FB" , "Motor_1_DB" / CALL #Motor1 / CALL SFC 20
 * and UC/CC FC 5. Parameter lines follow a CALL (source form `Name := value,` ... `);`).
 */
function callInstruction(mn: string, opText: string, line: number, st: StlState, opts: StlOptions, out: Access[]): void {
  let op = opText;
  let tail = '';
  const p = openParen(op);
  if (p >= 0) {
    tail = op.slice(p + 1).trim();
    op = op.slice(0, p).trim();
  }
  const [target = '', instance] = splitTopComma(op);
  st.db = undefined; // after a call the DB registers are not known any more
  st.di = undefined;
  if (!target) return;

  let callee: string;
  if (target.includes('[')) {
    const inner = /\[\s*(.*?)\s*\]/.exec(target)?.[1];
    if (inner) emitOperand(inner, 'read', line, st, opts, out);
    out.push({ operand: { raw: target, kind: 'indirect' }, kind: 'call', line, unresolved: true, note: 'indirect call' });
    callee = target;
  } else if (target.startsWith('#')) {
    const operand = classifyOperand(target, opts);
    out.push({ operand, kind: 'call', line });
    callee = `#${operand.name ?? target.slice(1)}`;
  } else {
    const operand = blockOperand(target);
    out.push({ operand, kind: 'call', line });
    callee = operand.name!;
  }
  if (instance) out.push({ operand: blockOperand(instance), kind: 'call', line });

  if (mn !== 'CALL') return;
  st.call = { callee };
  // `CALL "X" (Start := ...` on the same line.
  const first = /^([A-Za-z_]\w*)\s*:=\s*(.*)$/.exec(tail);
  if (first) callParam(first[1]!, first[2]!, line, st, opts, out);
}

function callParam(name: string, valueText: string, line: number, st: StlState, opts: StlOptions, out: Access[]): void {
  const value = valueText.replace(/[\s,;)]*$/, '').trim();
  const closes = /\)\s*;?\s*$/.test(valueText);
  const callee = st.call?.callee ?? '';
  if (value) {
    const kind = directionToKind(resolveParamDirection(opts, callee, name));
    // Keep the DB register while evaluating parameters (it is reset by the call anyway).
    emitOperand(value, kind, line, st, opts, out, undefined, 'ANY pointer');
  }
  if (closes) st.call = undefined;
}

/** Remove a `//` comment, ignoring `//` inside "symbols" and 'strings'. */
export function stripComment(line: string): string {
  let dq = false;
  let sq = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"' && !sq) dq = !dq;
    else if (c === "'" && !dq) sq = !sq;
    else if (c === '/' && line[i + 1] === '/' && !dq && !sq) return line.slice(0, i);
  }
  return line;
}
