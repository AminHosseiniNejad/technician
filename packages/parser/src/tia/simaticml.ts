/**
 * TIA Portal SimaticML parser (Openness block and PLC data type exports, V14..V20).
 *
 * One file usually holds one block: Document > SW.Blocks.OB|FB|FC|GlobalDB|
 * InstanceDB|ArrayDB or SW.Types.PlcStruct. Namespace URIs and versions differ
 * between TIA versions (Interface/v2..v5, FlgNet/v1..v5, StructuredText/v2..v4,
 * StatementList/v2..v4); we match on local element names only.
 *
 * The small XML helpers at the top are shared with tagtable.ts and aml.ts.
 */
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import {
  blockId,
  normalizeAddress,
  type Access,
  type AccessKind,
  type Block,
  type BlockKind,
  type CallInfo,
  type Endpoint,
  type InterfaceSection,
  type Language,
  type Member,
  type Network,
  type NetworkBody,
  type Operand,
  type Part,
  type SectionName,
  type Wire,
} from '@technician/program-model';
import type { DecodedFile, ParseContext } from '../types.js';
import { analyzeScl } from '../text/scl.js';
import { analyzeStl } from '../text/stl.js';

// ================================================================ XML helpers

/** Element with local name (namespace prefix removed), string attributes and text content. */
export interface XNode {
  name: string;
  attrs: Record<string, string>;
  children: XNode[];
  /** Concatenated direct text content, untrimmed. */
  text: string;
}

const xmlParser = new XMLParser({
  preserveOrder: true, // keeps parts, wires and SCL/STL tokens in document order
  ignoreAttributes: false,
  attributeNamePrefix: '',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
});

function convertNodes(items: unknown): XNode[] {
  const out: XNode[] = [];
  if (!Array.isArray(items)) return out;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      if (key === ':@' || key.startsWith('?') || key.startsWith('!')) continue;
      if (key === '#text') {
        out.push({ name: '#text', attrs: {}, children: [], text: String(rec[key] ?? '') });
        continue;
      }
      const attrs: Record<string, string> = {};
      const rawAttrs = rec[':@'];
      if (rawAttrs && typeof rawAttrs === 'object') {
        for (const [k, v] of Object.entries(rawAttrs as Record<string, unknown>)) attrs[k] = String(v);
      }
      const all = convertNodes(rec[key]);
      out.push({
        name: key,
        attrs,
        children: all.filter((c) => c.name !== '#text'),
        text: all.filter((c) => c.name === '#text').map((c) => c.text).join(''),
      });
    }
  }
  return out;
}

/** Parse XML text into a synthetic root node; undefined (plus a 'bad-xml' error) when malformed. */
export function parseXmlDocument(ctx: ParseContext, file: DecodedFile): XNode | undefined {
  const valid = XMLValidator.validate(file.text);
  if (valid !== true) {
    ctx.diag({ severity: 'error', code: 'bad-xml', message: `Malformed XML: ${valid.err.msg}`, file: file.path, line: valid.err.line });
    return undefined;
  }
  try {
    return { name: '#root', attrs: {}, children: convertNodes(xmlParser.parse(file.text)), text: '' };
  } catch (err) {
    ctx.diag({ severity: 'error', code: 'bad-xml', message: `Malformed XML: ${(err as Error).message}`, file: file.path });
    return undefined;
  }
}

export function kids(n: XNode | undefined, name?: string): XNode[] {
  if (!n) return [];
  return name === undefined ? n.children : n.children.filter((c) => c.name === name);
}

export function kid(n: XNode | undefined, name: string): XNode | undefined {
  return n?.children.find((c) => c.name === name);
}

/** Trimmed text of a child element; undefined when missing or empty. */
export function kidText(n: XNode | undefined, name: string): string | undefined {
  const t = kid(n, name)?.text.trim();
  return t ? t : undefined;
}

export function descendants(n: XNode | undefined, name: string, out: XNode[] = []): XNode[] {
  for (const c of n?.children ?? []) {
    if (c.name === name) out.push(c);
    descendants(c, name, out);
  }
  return out;
}

/** Pick en-US when present, else the first non-empty text. */
function pickCulture(items: { culture?: string; text?: string }[]): string | undefined {
  const filled = items.filter((i) => i.text && i.text.trim() !== '');
  const best = filled.find((i) => i.culture === 'en-US') ?? filled[0];
  return best?.text?.trim();
}

/** ObjectList > MultilingualText[CompositionName] > ObjectList > MultilingualTextItem > AttributeList {Culture, Text}. */
export function multilingualText(objectList: XNode | undefined, composition: string): string | undefined {
  const mt = kids(objectList, 'MultilingualText').find((m) => m.attrs.CompositionName === composition);
  if (!mt) return undefined;
  const items = kids(kid(mt, 'ObjectList'), 'MultilingualTextItem').map((i) => {
    const a = kid(i, 'AttributeList');
    return { culture: kidText(a, 'Culture'), text: kid(a, 'Text')?.text };
  });
  return pickCulture(items);
}

/** Document > Engineering version="V18" -> model.source.toolVersion "TIA Portal V18" (first file wins). */
export function setToolVersion(ctx: ParseContext, doc: XNode | undefined): void {
  const v = kid(doc, 'Engineering')?.attrs.version?.trim();
  if (!v || ctx.model.source.toolVersion) return;
  ctx.model.source.toolVersion = /^TIA/i.test(v) ? v : `TIA Portal ${v}`;
}

// ================================================================ blocks

const BLOCK_ELEMENTS: Record<string, BlockKind> = {
  'SW.Blocks.OB': 'OB',
  'SW.Blocks.FB': 'FB',
  'SW.Blocks.FC': 'FC',
  'SW.Blocks.GlobalDB': 'DB',
  'SW.Blocks.InstanceDB': 'DB',
  'SW.Blocks.ArrayDB': 'DB',
  'SW.Types.PlcStruct': 'UDT',
};

const LANGUAGES: Record<string, Language> = { LAD: 'LAD', FBD: 'FBD', STL: 'STL', SCL: 'SCL', GRAPH: 'GRAPH', DB: 'DB', UDT: 'UDT' };

/** "F_LAD" -> LAD + safety. Unknown languages (CEM, ProDiag, ...) -> 'unknown'. */
function mapLanguage(raw: string): { language: Language; safety: boolean } {
  const up = raw.trim().toUpperCase();
  const safety = up.startsWith('F_');
  return { language: LANGUAGES[safety ? up.slice(2) : up] ?? 'unknown', safety };
}

/** Per-file state passed through the block parser. */
interface Scope {
  ctx: ParseContext;
  file: DecodedFile;
  blockId: string;
  /** Global tag names (tag tables are parsed first), to tell "Tag".x from "DB".x. */
  tagNames: Set<string>;
}

export function parseSimaticMl(ctx: ParseContext, file: DecodedFile): void {
  const root = parseXmlDocument(ctx, file);
  if (!root) return;
  const doc = kid(root, 'Document') ?? root;
  setToolVersion(ctx, doc);
  const tagNames = new Set(ctx.model.tags.map((t) => t.name));

  let found = 0;
  for (const el of doc.children) {
    const kind = BLOCK_ELEMENTS[el.name];
    if (!kind) continue;
    found++;
    ctx.model.blocks.push(parseBlock({ ctx, file, blockId: '', tagNames }, el, kind));
  }
  if (found === 0) {
    ctx.diag({ severity: 'warning', code: 'no-block', message: 'SimaticML file holds no block or PLC data type', file: file.path });
  }
}

const isTrue = (s: string | undefined): boolean => s?.trim().toLowerCase() === 'true';

function parseBlock(scope: Scope, el: XNode, kind: BlockKind): Block {
  const attrs = kid(el, 'AttributeList');
  const name = kidText(attrs, 'Name') ?? '(unnamed)';
  const numText = kind === 'UDT' ? undefined : kidText(attrs, 'Number');
  const number = numText && /^\d+$/.test(numText) ? Number(numText) : undefined;
  const langRaw = kidText(attrs, 'ProgrammingLanguage') ?? (kind === 'UDT' ? 'UDT' : kind === 'DB' ? 'DB' : '');
  const { language, safety } = mapLanguage(langRaw);
  const id = blockId(kind, number, name);
  scope.blockId = id;

  // Know-how protected blocks: interface only. Attribute names vary by version.
  const isProtected =
    isTrue(kidText(attrs, 'IsKnowHowProtected')) || isTrue(kidText(attrs, 'KnowHowProtected')) || kid(attrs, 'KnowHowProtection') !== undefined;

  const objectList = kid(el, 'ObjectList');
  const block: Block = {
    id,
    kind,
    name,
    language,
    protected: isProtected,
    safety,
    interface: parseInterface(kid(attrs, 'Interface')),
    networks: [],
  };
  if (number !== undefined) block.number = number;
  setIf(block, 'title', multilingualText(objectList, 'Title'));
  setIf(block, 'comment', multilingualText(objectList, 'Comment'));
  setIf(block, 'author', kidText(attrs, 'HeaderAuthor'));
  setIf(block, 'family', kidText(attrs, 'HeaderFamily'));
  setIf(block, 'version', kidText(attrs, 'HeaderVersion'));
  setIf(block, 'instanceOf', kidText(attrs, 'InstanceOfName'));
  const layout = kidText(attrs, 'MemoryLayout')?.toLowerCase();
  if (layout === 'optimized' || layout === 'standard') block.memoryLayout = layout;

  if (isProtected) {
    scope.ctx.diag({ severity: 'info', code: 'know-how-protected', message: `${name} is know-how protected; only the interface is shown`, file: scope.file.path, block: id });
    return block;
  }
  kids(objectList, 'SW.Blocks.CompileUnit').forEach((cu, i) => {
    block.networks.push(parseCompileUnit(scope, cu, i + 1, langRaw));
  });
  return block;
}

function setIf<T extends object, K extends keyof T>(obj: T, key: K, value: T[K] | undefined): void {
  if (value !== undefined && value !== '') obj[key] = value;
}

// ---------------------------------------------------------------- interface

const SECTIONS = new Set<SectionName>(['Input', 'Output', 'InOut', 'Static', 'Temp', 'Constant', 'Return', 'None']);

function parseInterface(iface: XNode | undefined): InterfaceSection[] {
  return kids(kid(iface, 'Sections'), 'Section').map((s) => ({
    section: SECTIONS.has(s.attrs.Name as SectionName) ? (s.attrs.Name as SectionName) : 'None',
    members: kids(s, 'Member').map(parseMember),
  }));
}

/** Member: nested Member for Struct, nested Sections/Section/Member for UDT and multi-instance expansions. */
function parseMember(m: XNode): Member {
  const member: Member = { name: m.attrs.Name ?? '', datatype: m.attrs.Datatype ?? '' };
  setIf(member, 'initial', kidText(m, 'StartValue'));
  const comment = kid(m, 'Comment');
  if (comment) {
    setIf(member, 'comment', pickCulture(kids(comment, 'MultiLanguageText').map((t) => ({ culture: t.attrs.Lang, text: t.text }))));
  }
  const nested = [...kids(m, 'Member'), ...kids(kid(m, 'Sections'), 'Section').flatMap((s) => kids(s, 'Member'))];
  if (nested.length > 0) member.members = nested.map(parseMember);
  return member;
}

// ---------------------------------------------------------------- networks

function parseCompileUnit(scope: Scope, cu: XNode, index: number, blockLang: string): Network {
  const attrs = kid(cu, 'AttributeList');
  const { language } = mapLanguage(kidText(attrs, 'ProgrammingLanguage') ?? blockLang);
  const source = kid(attrs, 'NetworkSource')?.children[0];
  const objectList = kid(cu, 'ObjectList');

  let body: NetworkBody;
  let accesses: Access[] = [];
  switch (source?.name) {
    case 'FlgNet': {
      const r = parseFlgNet(scope, source);
      body = r.body;
      accesses = r.accesses;
      break;
    }
    case 'StructuredText': {
      const text = rebuildScl(scope, source);
      body = { kind: 'text', text };
      accesses = analyzeScl(text);
      break;
    }
    case 'StatementList': {
      const text = rebuildStl(scope, source);
      body = { kind: 'text', text };
      accesses = analyzeStl(text);
      break;
    }
    case 'Graph':
      body = { kind: 'text', text: graphPlaceholder(scope, source) };
      break;
    case undefined: // empty network
      body = language === 'LAD' || language === 'FBD' ? { kind: 'graph', parts: [], wires: [] } : { kind: 'text', text: '' };
      break;
    default:
      body = { kind: 'text', text: '' };
      scope.ctx.diag({
        severity: 'warning',
        code: 'unknown-network-source',
        message: `Network ${index}: unsupported network source <${source?.name}>`,
        file: scope.file.path,
        block: scope.blockId,
      });
  }

  const network: Network = { index, language, body, accesses };
  setIf(network, 'title', multilingualText(objectList, 'Title'));
  setIf(network, 'comment', multilingualText(objectList, 'Comment'));
  return network;
}

function graphPlaceholder(scope: Scope, graph: XNode): string {
  const steps = descendants(graph, 'Step');
  const transitions = descendants(graph, 'Transition');
  const names = steps.map((s) => s.attrs.Name).filter((n): n is string => !!n);
  scope.ctx.diag({
    severity: 'info',
    code: 'graph-placeholder',
    message: 'GRAPH sequence shown as a summary only; step and transition logic is not parsed',
    file: scope.file.path,
    block: scope.blockId,
  });
  const head = `GRAPH sequence: ${steps.length} steps, ${transitions.length} transitions`;
  return names.length > 0 ? `${head}\nSteps: ${names.join(', ')}` : head;
}

// ================================================================ operands

/** Operand read from an <Access>, plus index operands read to address it. */
interface OperandInfo {
  operand: Operand;
  /** Non-constant array indices: read accesses of their own. */
  indexReads: OperandInfo[];
  /** Array element with a variable index: exact element unknown. */
  variableIndex: boolean;
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function hasQuotes(c: XNode): boolean {
  return kids(c, 'BooleanAttribute').some((b) => b.attrs.Name === 'HasQuotes' && isTrue(b.text));
}

/**
 * Symbol > Component chain (also Instance > Component). Array indices are
 * nested <Access> elements inside the Component.
 */
function readPath(scope: Scope, holder: XNode, global: boolean) {
  const segs: string[] = [];
  const names: string[] = [];
  const indexReads: OperandInfo[] = [];
  let variableIndex = false;
  kids(holder, 'Component').forEach((c, i) => {
    const nm = c.attrs.Name ?? '';
    let seg = (global && i === 0) || hasQuotes(c) || !IDENT.test(nm) ? `"${nm}"` : nm;
    let plain = nm;
    const idx = kids(c, 'Access');
    if (idx.length > 0) {
      const texts = idx.map((a) => {
        const info = readAccess(scope, a);
        if (info.operand.kind !== 'literal') {
          variableIndex = true;
          indexReads.push(info, ...info.indexReads);
        }
        return info.operand.raw;
      });
      seg += `[${texts.join(',')}]`;
      plain += `[${texts.join(',')}]`;
    }
    segs.push(seg);
    names.push(plain);
  });
  return { raw: segs.join('.'), names, indexReads, variableIndex };
}

function readAccess(scope: Scope, a: XNode): OperandInfo {
  const plain = (operand: Operand): OperandInfo => ({ operand, indexReads: [], variableIndex: false });
  const sc = a.attrs.Scope ?? '';
  switch (sc) {
    case 'LocalVariable': {
      const p = readPath(scope, kid(a, 'Symbol') ?? a, false);
      return { operand: { raw: `#${p.raw}`, kind: 'local', name: p.names.join('.') }, indexReads: p.indexReads, variableIndex: p.variableIndex };
    }
    case 'GlobalVariable': {
      const p = readPath(scope, kid(a, 'Symbol') ?? a, true);
      return { operand: globalOperand(scope, p.raw, p.names), indexReads: p.indexReads, variableIndex: p.variableIndex };
    }
    case 'LiteralConstant':
    case 'TypedConstant':
      return plain({ raw: kidText(kid(a, 'Constant'), 'ConstantValue') ?? '', kind: 'literal' });
    case 'GlobalConstant': {
      const n = kid(a, 'Constant')?.attrs.Name ?? '';
      return plain({ raw: `"${n}"`, kind: 'symbol', name: n });
    }
    case 'LocalConstant': {
      const n = kid(a, 'Constant')?.attrs.Name ?? '';
      return plain({ raw: `#${n}`, kind: 'local', name: n });
    }
    case 'Address': {
      const raw = addressText(kid(a, 'Address'));
      const address = raw ? normalizeAddress(raw) : undefined;
      return plain(address ? { raw: raw!, kind: 'address', address } : { raw: raw ?? 'Address', kind: 'indirect' });
    }
    default:
      return plain({ raw: sc || 'Access', kind: 'indirect' });
  }
}

/** "DB".member -> db-member; "Tag" (or a known tag with a path) -> symbol. */
function globalOperand(scope: Scope, raw: string, names: string[]): Operand {
  const [head = '', ...rest] = names;
  if (rest.length > 0 && !scope.tagNames.has(head)) {
    return { raw, kind: 'db-member', db: head, name: rest.join('.') };
  }
  return { raw, kind: 'symbol', name: names.join('.') };
}

/** Instance of a call or instruction: global single-instance DB -> block operand; local multi-instance -> local. */
function readInstance(scope: Scope, inst: XNode): OperandInfo {
  if (inst.attrs.Scope === 'LocalVariable') return readAccess(scope, inst);
  const p = readPath(scope, inst, true);
  if (p.names.length === 1) {
    return { operand: { raw: p.raw, kind: 'block', name: p.names[0] }, indexReads: [], variableIndex: false };
  }
  return { operand: globalOperand(scope, p.raw, p.names), indexReads: p.indexReads, variableIndex: p.variableIndex };
}

const AREA_PREFIX: Record<string, string> = { Input: 'I', Output: 'Q', Memory: 'M', Local: 'L', PeripheryInput: 'I', PeripheryOutput: 'Q' };

function widthOf(type: string): 'X' | 'B' | 'W' | 'D' {
  const t = type.toLowerCase();
  if (t === 'bool') return 'X';
  if (/^(word|int|uint|s5time|date)$/.test(t)) return 'W';
  if (/^(dword|dint|udint|real|time|time_of_day|tod)$/.test(t)) return 'D';
  return 'B';
}

/** <Address Area="Memory" Type="Bool" BitOffset="81" [BlockNumber]/> -> "%M10.1". BitOffset counts bits. */
function addressText(el: XNode | undefined): string | undefined {
  if (!el) return undefined;
  const area = el.attrs.Area ?? '';
  const bitOffset = Number(el.attrs.BitOffset ?? '0');
  const blockNumber = el.attrs.BlockNumber;
  if (area === 'Timer' || area === 'Counter') return `%${area[0]}${blockNumber ?? bitOffset}`;
  if (!Number.isFinite(bitOffset)) return undefined;
  const w = widthOf(el.attrs.Type ?? 'Byte');
  const byte = Math.floor(bitOffset / 8);
  const loc = w === 'X' ? `${byte}.${bitOffset % 8}` : `${w}${byte}`;
  if (area === 'DB' || area === 'DI') {
    const x = w === 'X' ? `X${loc}` : loc;
    return area === 'DB' ? `%DB${blockNumber ?? ''}.DB${x}` : `%DI${x}`;
  }
  const prefix = AREA_PREFIX[area];
  if (!prefix) return undefined;
  return `%${prefix}${loc}${area.startsWith('Periphery') ? ':P' : ''}`;
}

// ================================================================ LAD / FBD (FlgNet)

const BLOCK_TYPES = new Set(['OB', 'FB', 'FC', 'SFB', 'SFC']);

/** Pin semantics needed to classify operand accesses. */
interface PartInfo {
  /** Lower-case part name. */
  name: string;
  /** Call parameters: pin name -> interface section (Input, Output, InOut, Return). */
  params?: Map<string, string>;
}

/** Coils: the "operand" pin is written. */
const COIL_PARTS = new Set(['coil', 'scoil', 'rcoil', 'setcoil', 'resetcoil', 'pcoil', 'ncoil', 'setbf', 'resetbf', 'assign']);
/** Edge detection: the "bit" pin is the edge memory, read and written every scan. */
const EDGE_PARTS = new Set(['pcontact', 'ncontact', 'pcoil', 'ncoil', 'pbox', 'nbox', 'ptrig', 'ntrig', 'p_trig', 'n_trig']);
/** Boxes whose operand is both read and written: SR/RS flip-flop memory, INC/DEC. */
const MEMORY_BOXES = new Set(['sr', 'rs', 'inc', 'dec']);
/** Output pins of instruction boxes (timers, counters, MOVE out1.., math out, ENO, ...). */
const OUTPUT_PINS = new Set(['q', 'qu', 'qd', 'et', 'cv', 'eno', 'ret_val', 'done', 'busy', 'error', 'status']);

function pinAccess(info: PartInfo | undefined, pin: string): AccessKind {
  const p = pin.toLowerCase();
  if (!info) return 'read';
  if (info.params) {
    if (p === 'en') return 'read';
    if (p === 'eno') return 'write';
    const section = info.params.get(pin) ?? info.params.get(p);
    if (section === 'Output' || section === 'Return') return 'write';
    if (section === 'InOut') return 'readwrite';
    return 'read';
  }
  if (EDGE_PARTS.has(info.name) && p === 'bit') return 'readwrite';
  if (MEMORY_BOXES.has(info.name)) {
    if (p === 'operand') return 'readwrite';
    if ((info.name === 'inc' || info.name === 'dec') && p !== 'en' && p !== 'eno') return 'readwrite';
  }
  if (p === 'operand') return COIL_PARTS.has(info.name) ? 'write' : 'read';
  if (p.startsWith('inout')) return 'readwrite';
  if (OUTPUT_PINS.has(p) || /^out\d*$/.test(p)) return 'write';
  return 'read';
}

function mergeKind(a: AccessKind | undefined, b: AccessKind): AccessKind {
  if (!a || a === b) return b;
  return 'readwrite';
}

/** Document-order slot: an operand resolved after wiring, or a ready access (calls, instances). */
type Slot = { uid: string } | { access: Access };

function parseFlgNet(scope: Scope, flg: XNode): { body: NetworkBody; accesses: Access[] } {
  const operands = new Map<string, OperandInfo>();
  const partInfo = new Map<string, PartInfo>();
  const parts: Part[] = [];
  const slots: Slot[] = [];

  for (const el of kids(kid(flg, 'Parts'))) {
    const uid = el.attrs.UId ?? '';
    if (el.name === 'Access') {
      operands.set(uid, readAccess(scope, el));
      slots.push({ uid });
    } else if (el.name === 'Part') {
      const part = readPart(el);
      parts.push(part);
      partInfo.set(uid, { name: (el.attrs.Name ?? '').toLowerCase() });
      // Instruction instance (TON, CTU, ...): the instruction updates its instance data.
      const inst = kid(el, 'Instance');
      if (inst) {
        part.instance = readInstance(scope, inst).operand;
        pushInstance(scope, slots, inst, uid);
      }
    } else if (el.name === 'Call') {
      const { part, params, instance } = readCall(scope, el);
      parts.push(part);
      partInfo.set(uid, { name: 'call', params });
      slots.push({ access: { operand: { raw: `"${part.call!.block}"`, kind: 'block', name: part.call!.block }, kind: 'call', part: uid } });
      if (instance) pushInstance(scope, slots, instance, uid);
    }
  }

  const usage = new Map<string, { kind: AccessKind; part?: string }>();
  const wires: Wire[] = [];
  for (const w of kids(kid(flg, 'Wires'), 'Wire')) {
    const ends = w.children.map((c) => endpoint(c, operands)).filter((e): e is Endpoint => e !== undefined);
    if (ends.length > 0) wires.push({ uid: w.attrs.UId ?? '', from: ends[0]!, to: ends.slice(1) });
    classifyWire(w, partInfo, usage);
  }

  const accesses: Access[] = [];
  for (const slot of slots) {
    if ('access' in slot) {
      accesses.push(slot.access);
      continue;
    }
    const info = operands.get(slot.uid)!;
    const use = usage.get(slot.uid);
    pushOperandAccess(accesses, info, use?.kind ?? 'read', use?.part);
  }
  return { body: { kind: 'graph', parts, wires }, accesses };
}

/**
 * Instances are recorded as 'readwrite': the call or instruction reads and
 * updates its instance data, so the cross-reference must list it as a writer.
 */
function pushInstance(scope: Scope, slots: Slot[], inst: XNode, partUid: string): void {
  const info = readInstance(scope, inst);
  const list: Access[] = [];
  pushOperandAccess(list, info, 'readwrite', partUid);
  for (const a of list) slots.push({ access: a });
}

/** One access for the operand (literals skipped: no memory), plus reads of variable array indices. */
function pushOperandAccess(out: Access[], info: OperandInfo, kind: AccessKind, part: string | undefined): void {
  if (info.operand.kind !== 'literal') {
    const a: Access = { operand: info.operand, kind };
    if (part) a.part = part;
    if (info.variableIndex) {
      a.unresolved = true;
      a.note = 'variable array index';
    }
    out.push(a);
  }
  for (const idx of info.indexReads) {
    if (idx.operand.kind === 'literal') continue;
    const r: Access = { operand: idx.operand, kind: 'read' };
    if (part) r.part = part;
    out.push(r);
  }
}

function endpoint(c: XNode, operands: Map<string, OperandInfo>): Endpoint | undefined {
  switch (c.name) {
    case 'Powerrail':
      return { kind: 'powerrail' };
    case 'NameCon':
      return { kind: 'pin', part: c.attrs.UId ?? '', pin: c.attrs.Name ?? '' };
    case 'IdentCon':
      return { kind: 'operand', operand: operands.get(c.attrs.UId ?? '')?.operand ?? { raw: '?', kind: 'indirect' } };
    case 'OpenCon':
      return { kind: 'openbranch' };
    default:
      return undefined;
  }
}

/** An operand (IdentCon) takes the access kind of the pins it is wired to (NameCon in the same wire). */
function classifyWire(w: XNode, partInfo: Map<string, PartInfo>, usage: Map<string, { kind: AccessKind; part?: string }>): void {
  const pins = kids(w, 'NameCon');
  for (const ident of kids(w, 'IdentCon')) {
    const uid = ident.attrs.UId ?? '';
    const prev = usage.get(uid);
    let kind = prev?.kind;
    let part = prev?.part;
    for (const pin of pins) {
      const partUid = pin.attrs.UId ?? '';
      kind = mergeKind(kind, pinAccess(partInfo.get(partUid), pin.attrs.Name ?? ''));
      part ??= partUid;
    }
    usage.set(uid, { kind: kind ?? 'read', ...(part ? { part } : {}) });
  }
}

function readPart(el: XNode): Part {
  const part: Part = { uid: el.attrs.UId ?? '', name: el.attrs.Name ?? '' };
  const negated = kids(el, 'Negated').map((n) => n.attrs.Name ?? '');
  // Contacts and coils negate their "operand"; boxes negate individual pins (FBD).
  if (negated.includes('operand')) part.negated = true;
  const pins = negated.filter((n) => n !== 'operand' && n !== '');
  if (pins.length > 0) part.negatedPins = pins;
  const templates = kids(el, 'TemplateValue');
  if (templates.length > 0) {
    part.templateValues = {};
    for (const t of templates) part.templateValues[t.attrs.Name ?? ''] = t.text.trim();
  }
  return part;
}

function readCall(scope: Scope, el: XNode): { part: Part; params: Map<string, string>; instance?: XNode } {
  const ci = kid(el, 'CallInfo');
  const block = ci?.attrs.Name ?? '';
  const call: CallInfo = { block };
  const bt = ci?.attrs.BlockType?.toUpperCase();
  if (bt && BLOCK_TYPES.has(bt)) call.blockKind = bt as BlockKind;
  const instance = kid(ci, 'Instance') ?? kid(el, 'Instance');
  if (instance) call.instance = readInstance(scope, instance).operand;
  const params = new Map<string, string>();
  for (const p of kids(ci, 'Parameter')) params.set(p.attrs.Name ?? '', p.attrs.Section ?? 'Input');
  const part: Part = { uid: el.attrs.UId ?? '', name: 'Call', call };
  return instance ? { part, params, instance } : { part, params };
}

// ================================================================ SCL (StructuredText)

/** Rebuild SCL source from tokens so it reads like the TIA editor. */
function rebuildScl(scope: Scope, st: XNode): string {
  return renderSclChildren(scope, st);
}

function renderSclChildren(scope: Scope, n: XNode): string {
  return n.children.map((c) => renderSclNode(scope, c)).join('');
}

function count(num: string | undefined): number {
  const n = Number(num ?? '1');
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function renderSclNode(scope: Scope, c: XNode): string {
  switch (c.name) {
    case 'Token':
      return c.attrs.Text ?? '';
    case 'Blank':
      return ' '.repeat(count(c.attrs.Num));
    case 'NewLine':
      return '\n'.repeat(count(c.attrs.Num));
    case 'Text':
      return c.text;
    case 'LineComment': // text is stored without the leading "//"
      return `//${renderSclChildren(scope, c)}`;
    case 'Comment':
      return `(*${renderSclChildren(scope, c)}*)`;
    case 'Access':
      return renderSclAccess(scope, c);
    case 'Parameter':
      return (c.attrs.Name ?? '') + renderSclChildren(scope, c);
    default:
      return renderSclChildren(scope, c);
  }
}

function renderSclAccess(scope: Scope, a: XNode): string {
  if (a.attrs.Scope !== 'Call') return readAccess(scope, a).operand.raw;
  const ci = kid(a, 'CallInfo');
  if (ci) {
    const inst = kid(ci, 'Instance');
    const head = inst ? readInstance(scope, inst).operand.raw : `"${ci.attrs.Name ?? ''}"`;
    return head + ci.children.filter((c) => c.name !== 'Instance').map((c) => renderSclNode(scope, c)).join('');
  }
  // Built-in instruction (ABS, MIN, ...): name followed by its own tokens.
  const ins = kid(a, 'Instruction');
  return ins ? (ins.attrs.Name ?? '') + renderSclChildren(scope, ins) : '';
}

// ================================================================ STL (StatementList)

/**
 * Some versions store mnemonics as enum names; map the ones we know to the
 * editor spelling. Anything else is used as written.
 */
const STL_TOKENS: Record<string, string> = {
  Assign: '=',
  A_BRACK: 'A(',
  AN_BRACK: 'AN(',
  O_BRACK: 'O(',
  ON_BRACK: 'ON(',
  X_BRACK: 'X(',
  XN_BRACK: 'XN(',
  BRACK_CLOSE: ')',
  CLOSE_BRACK: ')',
  ADD_I: '+I',
  SUB_I: '-I',
  MUL_I: '*I',
  DIV_I: '/I',
  ADD_D: '+D',
  SUB_D: '-D',
  MUL_D: '*D',
  DIV_D: '/D',
  ADD_R: '+R',
  SUB_R: '-R',
  MUL_R: '*R',
  DIV_R: '/R',
};

/** One StlStatement = one line: [label:] mnemonic operand  // comment */
function rebuildStl(scope: Scope, sl: XNode): string {
  return kids(sl, 'StlStatement').map((s) => renderStlStatement(scope, s)).join('\n');
}

function renderStlStatement(scope: Scope, st: XNode): string {
  let label = '';
  const parts: string[] = [];
  let comment = '';
  for (const c of st.children) {
    switch (c.name) {
      case 'LabelDeclaration':
        label = `${kid(c, 'Label')?.attrs.Name ?? ''}:`;
        break;
      case 'StlToken': {
        const t = c.attrs.Text ?? '';
        parts.push(STL_TOKENS[t] ?? t);
        break;
      }
      case 'Access':
        parts.push(renderStlAccess(scope, c));
        break;
      case 'Label': // jump target
        parts.push(c.attrs.Name ?? '');
        break;
      case 'LineComment':
      case 'Comment':
        comment = `//${descendants(c, 'Text').map((t) => t.text).join('') || c.text}`;
        break;
    }
  }
  const code = [label, parts.join(' ')].filter((s) => s !== '').join(' ');
  return code && comment ? `${code}  ${comment}` : code || comment;
}

/** CALL "FB", "DB" with one "Param := value" line per parameter. */
function renderStlAccess(scope: Scope, a: XNode): string {
  if (a.attrs.Scope !== 'Call') return readAccess(scope, a).operand.raw;
  const ci = kid(a, 'CallInfo');
  if (!ci) return '';
  const inst = kid(ci, 'Instance');
  let s = `"${ci.attrs.Name ?? ''}"${inst ? `, ${readInstance(scope, inst).operand.raw}` : ''}`;
  for (const p of kids(ci, 'Parameter')) {
    const val = kid(p, 'Access');
    s += `\n   ${p.attrs.Name ?? ''} := ${val ? renderStlAccess(scope, val) : ''}`;
  }
  return s;
}
