/**
 * Pure layout for graphic networks (LAD and FBD) from the program model's GraphBody.
 *
 * Pipeline:
 *   analyzeGraph()  wires -> parts with input/output pins, operands per pin, part-to-part links
 *   partGeometry()  one part -> drawing primitives in local coordinates + pin positions
 *   buildSpTree()   LAD only: power-flow graph -> series/parallel tree (null when irregular)
 *   layoutLad()     SP tree placement; falls back to layeredLayout(); never throws
 *   layeredLayout() columns by longest path from the power rail / sources, rows by barycenter
 *
 * No React and no DOM here, so everything is unit-testable.
 */
import type { GraphBody, Operand, Part } from '@technician/api-contract';

// ---------------------------------------------------------------- primitives

export const CHAR_W = 7.3; // width of one character of the 12 px monospace used in diagrams
const ROW_H = 24;
const STUB = 14;
const MAX_LABEL = 32;

export type TextClass = 'title' | 'sub' | 'pin' | 'operand' | 'symbol';

export type Prim =
  | { t: 'line'; x1: number; y1: number; x2: number; y2: number; cls?: 'wire' | 'sym' | 'rail' }
  | { t: 'path'; d: string }
  | { t: 'rect'; x: number; y: number; w: number; h: number }
  | { t: 'circle'; cx: number; cy: number; r: number }
  | {
      t: 'text';
      x: number;
      y: number;
      text: string;
      anchor: 'start' | 'middle' | 'end';
      cls: TextClass;
      /** Set for operand texts: the renderer makes them focusable cross-reference tokens. */
      operand?: Operand;
      /** Width reserved for the text (used for tap targets). */
      width?: number;
    };

export interface Point {
  x: number;
  y: number;
}

// ---------------------------------------------------------------- graph analysis

export interface PinInfo {
  name: string;
  dir: 'in' | 'out';
  operands: Operand[];
  /** Wired to the power rail or another part's pin (power flow / data flow between parts). */
  wired: boolean;
  negated: boolean;
}

export interface PartInfo {
  part: Part;
  ins: PinInfo[];
  outs: PinInfo[];
  /** Operand on the "operand" pin of contacts, coils and FBD assignments / SR boxes. */
  label?: Operand;
}

export type LinkEnd = { part: string; pin: string };

export interface Link {
  from: LinkEnd | 'rail';
  to: LinkEnd;
}

export interface GraphInfo {
  parts: Map<string, PartInfo>;
  /** Part uids in source order. */
  order: string[];
  links: Link[];
  warnings: string[];
}

const IN_RANK: Record<string, number> = { en: 0, pre: 0, in: 1, s: 1, r: 2, r1: 2, s1: 1 };
const OUT_RANK: Record<string, number> = { eno: 0, out: 1, q: 1, out1: 2 };

function pinRank(name: string, table: Record<string, number>, appearance: number): number {
  const l = name.toLowerCase();
  if (l in table) return table[l]!;
  const m = /^(?:in|out)(\d+)$/.exec(l);
  if (m) return 10 + Number(m[1]);
  return 100 + appearance;
}

export function analyzeGraph(body: GraphBody): GraphInfo {
  const warnings: string[] = [];
  const parts = new Map<string, PartInfo>();
  const order: string[] = [];
  const seen = new Map<string, number>(); // pin appearance order
  for (const p of body.parts ?? []) {
    if (!p || typeof p.uid !== 'string' || parts.has(p.uid)) continue;
    parts.set(p.uid, { part: p, ins: [], outs: [] });
    order.push(p.uid);
  }

  const pin = (partUid: string, name: string, dir: 'in' | 'out'): PinInfo | undefined => {
    const info = parts.get(partUid);
    if (!info) {
      warnings.push(`wire references unknown part ${partUid}`);
      return undefined;
    }
    const list = dir === 'in' ? info.ins : info.outs;
    let p = list.find((x) => x.name === name);
    if (!p) {
      p = { name, dir, operands: [], wired: false, negated: !!info.part.negatedPins?.includes(name) };
      list.push(p);
      seen.set(`${partUid}.${name}`, seen.size);
    }
    return p;
  };

  const links: Link[] = [];
  for (const w of body.wires ?? []) {
    if (!w || !w.from || !Array.isArray(w.to)) continue;
    const from = w.from;
    if (from.kind === 'powerrail') {
      for (const t of w.to) {
        if (t.kind !== 'pin') continue;
        const p = pin(t.part, t.pin, 'in');
        if (!p) continue;
        p.wired = true;
        links.push({ from: 'rail', to: { part: t.part, pin: t.pin } });
      }
    } else if (from.kind === 'pin') {
      const src = pin(from.part, from.pin, 'out');
      if (!src) continue;
      for (const t of w.to) {
        if (t.kind === 'pin') {
          const p = pin(t.part, t.pin, 'in');
          if (!p) continue;
          p.wired = true;
          src.wired = true;
          links.push({ from: { part: from.part, pin: from.pin }, to: { part: t.part, pin: t.pin } });
        } else if (t.kind === 'operand') {
          src.operands.push(t.operand);
        }
      }
    } else if (from.kind === 'operand') {
      for (const t of w.to) {
        if (t.kind !== 'pin') continue;
        const p = pin(t.part, t.pin, 'in');
        if (p) p.operands.push(from.operand);
      }
    }
    // openbranch: an open end, nothing to draw
  }

  for (const [uid, info] of parts) {
    const opIdx = info.ins.findIndex((p) => p.name.toLowerCase() === 'operand');
    if (opIdx >= 0) {
      info.label = info.ins[opIdx]!.operands[0];
      info.ins.splice(opIdx, 1);
    }
    const app = (p: PinInfo) => seen.get(`${uid}.${p.name}`) ?? 0;
    info.ins.sort((a, b) => pinRank(a.name, IN_RANK, app(a)) - pinRank(b.name, IN_RANK, app(b)));
    info.outs.sort((a, b) => pinRank(a.name, OUT_RANK, app(a)) - pinRank(b.name, OUT_RANK, app(b)));
  }
  return { parts, order, links, warnings };
}

// ---------------------------------------------------------------- part shapes

const CONTACTS = new Set(['contact', 'pcontact', 'ncontact', 'not', 'notcontact']);
const COILS = new Set(['coil', 'scoil', 'rcoil', 'pcoil', 'ncoil', 'setcoil', 'resetcoil']);
/** Pure junctions in LAD (parallel branch joins). */
const LAD_JUNCTIONS = new Set(['o']);

export type Shape = 'contact' | 'coil' | 'box';

export function shapeOf(part: Part, mode: 'lad' | 'fbd'): Shape {
  const n = part.name.toLowerCase();
  if (CONTACTS.has(n)) return 'contact';
  if (COILS.has(n)) return mode === 'lad' ? 'coil' : 'box';
  return 'box';
}

export function isCoil(part: Part): boolean {
  return COILS.has(part.name.toLowerCase());
}

const TITLES: Record<string, string> = {
  a: '&',
  o: '>=1',
  x: 'X',
  move: 'MOVE',
  eq: '==',
  ne: '<>',
  gt: '>',
  ge: '>=',
  lt: '<',
  le: '<=',
  add: 'ADD',
  sub: 'SUB',
  mul: 'MUL',
  div: 'DIV',
  coil: '=',
  scoil: 'S',
  rcoil: 'R',
  sr: 'SR',
  rs: 'RS',
};
const LOGIC_BOXES = new Set(['a', 'o', 'x', 'coil', 'scoil', 'rcoil', 'pcoil', 'ncoil']);

export function boxTitle(part: Part): string {
  if (part.name === 'Call' && part.call) return part.call.block;
  return TITLES[part.name.toLowerCase()] ?? part.name;
}

function boxSubtitle(part: Part): string | undefined {
  if (!part.templateValues) return undefined;
  for (const [k, v] of Object.entries(part.templateValues)) {
    if (k.toLowerCase() !== 'card' && v) return v;
  }
  return undefined;
}

export function textW(s: string): number {
  return Math.min(s.length, MAX_LABEL) * CHAR_W;
}

export function shortLabel(s: string): string {
  return s.length > MAX_LABEL ? `${s.slice(0, MAX_LABEL - 1)}…` : s;
}

function opText(ops: Operand[]): string {
  return shortLabel(ops.map((o) => o.raw).join(', '));
}

export interface PartGeom {
  w: number;
  h: number;
  /** y of the power-flow line (input and output) in local coordinates. */
  flowY: number;
  prims: Prim[];
  /** Connection point per pin name, local coordinates. */
  pins: Record<string, Point>;
  inPoint: Point;
  outPoint: Point;
}

function operandText(x: number, y: number, ops: Operand[], anchor: 'start' | 'middle' | 'end'): Prim[] {
  if (ops.length === 0) return [];
  // One text per operand would be nicer for several operands on one pin; that case is rare.
  const text = opText(ops);
  return [{ t: 'text', x, y, text, anchor, cls: 'operand', operand: ops[0], width: textW(text) }];
}

function contactGeom(info: PartInfo): PartGeom {
  const label = info.label ? shortLabel(info.label.raw) : '???';
  const extra = info.ins.filter((p) => p.operands.length > 0); // e.g. edge memory bit of P/N contacts
  const extraW = extra.reduce((m, p) => Math.max(m, textW(opText(p.operands))), 0);
  const w = Math.max(76, textW(label) + 16, extraW + 16);
  const fy = 40;
  const cx = w / 2;
  const n = info.part.name.toLowerCase();
  const prims: Prim[] = [
    { t: 'line', x1: 0, y1: fy, x2: cx - 9, y2: fy },
    { t: 'line', x1: cx + 9, y1: fy, x2: w, y2: fy },
    { t: 'line', x1: cx - 9, y1: fy - 12, x2: cx - 9, y2: fy + 12, cls: 'sym' },
    { t: 'line', x1: cx + 9, y1: fy - 12, x2: cx + 9, y2: fy + 12, cls: 'sym' },
  ];
  if (info.part.negated) prims.push({ t: 'line', x1: cx + 6, y1: fy - 10, x2: cx - 6, y2: fy + 10, cls: 'sym' });
  const letter = n === 'pcontact' ? 'P' : n === 'ncontact' ? 'N' : n === 'not' || n === 'notcontact' ? 'NOT' : '';
  if (letter) prims.push({ t: 'text', x: cx, y: fy + 4, text: letter, anchor: 'middle', cls: 'symbol' });
  if (info.label) prims.push(...operandText(cx, fy - 18, [info.label], 'middle'));
  else prims.push({ t: 'text', x: cx, y: fy - 18, text: '???', anchor: 'middle', cls: 'pin' });
  let h = fy + 18;
  for (const p of extra) {
    prims.push(...operandText(cx, h + 10, p.operands, 'middle'));
    h += 18;
  }
  return { w, h, flowY: fy, prims, pins: { in: { x: 0, y: fy }, out: { x: w, y: fy } }, inPoint: { x: 0, y: fy }, outPoint: { x: w, y: fy } };
}

function coilGeom(info: PartInfo): PartGeom {
  const label = info.label ? shortLabel(info.label.raw) : '???';
  const w = Math.max(76, textW(label) + 16);
  const fy = 40;
  const cx = w / 2;
  const n = info.part.name.toLowerCase();
  const prims: Prim[] = [
    { t: 'line', x1: 0, y1: fy, x2: cx - 8, y2: fy },
    { t: 'line', x1: cx + 8, y1: fy, x2: w, y2: fy },
    { t: 'path', d: `M ${cx - 5} ${fy - 12} Q ${cx - 14} ${fy} ${cx - 5} ${fy + 12}` },
    { t: 'path', d: `M ${cx + 5} ${fy - 12} Q ${cx + 14} ${fy} ${cx + 5} ${fy + 12}` },
  ];
  const letter =
    n === 'scoil' || n === 'setcoil' ? 'S' : n === 'rcoil' || n === 'resetcoil' ? 'R' : n === 'pcoil' ? 'P' : n === 'ncoil' ? 'N' : '';
  if (letter) prims.push({ t: 'text', x: cx, y: fy + 4, text: letter, anchor: 'middle', cls: 'symbol' });
  if (info.part.negated) prims.push({ t: 'line', x1: cx + 4, y1: fy - 9, x2: cx - 4, y2: fy + 9, cls: 'sym' });
  if (info.label) prims.push(...operandText(cx, fy - 18, [info.label], 'middle'));
  else prims.push({ t: 'text', x: cx, y: fy - 18, text: '???', anchor: 'middle', cls: 'pin' });
  return { w, h: fy + 18, flowY: fy, prims, pins: { in: { x: 0, y: fy }, out: { x: w, y: fy } }, inPoint: { x: 0, y: fy }, outPoint: { x: w, y: fy } };
}

function boxGeom(info: PartInfo, opts: { flowIn?: string; flowOut?: string; mode: 'lad' | 'fbd' }): PartGeom {
  const part = info.part;
  const lname = part.name.toLowerCase();
  const title = shortLabel(boxTitle(part));
  const sub = boxSubtitle(part);
  const top = part.call?.instance ?? part.instance ?? info.label;
  const showNames = !LOGIC_BOXES.has(lname);

  // Flow pins first so that they sit on row 0 (needed for series alignment in LAD).
  const ins = [...info.ins];
  const outs = [...info.outs];
  const lift = (list: PinInfo[], name?: string) => {
    if (!name) return;
    const i = list.findIndex((p) => p.name === name);
    if (i > 0) list.unshift(...list.splice(i, 1));
  };
  lift(ins, opts.flowIn);
  lift(outs, opts.flowOut);
  if (ins.length === 0 && opts.mode === 'fbd') ins.push({ name: 'in', dir: 'in', operands: [], wired: false, negated: false });

  const maxInText = ins.reduce((m, p) => Math.max(m, p.operands.length ? textW(opText(p.operands)) + 6 : 0), 0);
  const maxOutText = outs.reduce((m, p) => Math.max(m, p.operands.length ? textW(opText(p.operands)) + 6 : 0), 0);
  const maxInName = showNames ? ins.reduce((m, p) => Math.max(m, p.name.length), 0) : 0;
  const maxOutName = showNames ? outs.reduce((m, p) => Math.max(m, p.name.length), 0) : 0;
  const topW = top ? textW(shortLabel(top.raw)) : 0;

  const boxW = Math.max(
    lname === 'coil' || lname === 'scoil' || lname === 'rcoil' ? 40 : 56,
    title.length * 8.5 + 20,
    sub ? sub.length * CHAR_W + 16 : 0,
    (maxInName + maxOutName) * CHAR_W + 28,
  );
  const L = STUB + maxInText;
  const R = L + boxW;
  const w = Math.max(R + STUB + maxOutText, L + boxW / 2 + topW / 2 + 4);
  const boxTop = top ? 26 : 6;
  const firstRow = boxTop + (sub ? 44 : 32);
  const rows = Math.max(ins.length, outs.length, 1);
  const boxBottom = firstRow + (rows - 1) * ROW_H + 12;
  const prims: Prim[] = [{ t: 'rect', x: L, y: boxTop, w: boxW, h: boxBottom - boxTop }];
  prims.push({ t: 'text', x: L + boxW / 2, y: boxTop + 18, text: title, anchor: 'middle', cls: 'title' });
  if (sub) prims.push({ t: 'text', x: L + boxW / 2, y: boxTop + 33, text: sub, anchor: 'middle', cls: 'sub' });
  if (top) prims.push(...operandText(L + boxW / 2, boxTop - 8, [top], 'middle'));

  const pins: Record<string, Point> = {};
  ins.forEach((p, i) => {
    const y = firstRow + i * ROW_H;
    const end = p.negated ? L - 8 : L;
    if (p.negated) prims.push({ t: 'circle', cx: L - 4, cy: y, r: 4 });
    if (p.wired) {
      prims.push({ t: 'line', x1: 0, y1: y, x2: end, y2: y });
      pins[p.name] = { x: 0, y };
    } else {
      prims.push({ t: 'line', x1: L - STUB, y1: y, x2: end, y2: y });
      pins[p.name] = { x: L - STUB, y };
    }
    if (p.operands.length) prims.push(...operandText(L - STUB - 3, y + 4, p.operands, 'end'));
    if (showNames) prims.push({ t: 'text', x: L + 5, y: y + 4, text: p.name, anchor: 'start', cls: 'pin' });
  });
  outs.forEach((p, i) => {
    const y = firstRow + i * ROW_H;
    if (p.wired) {
      prims.push({ t: 'line', x1: R, y1: y, x2: w, y2: y });
      pins[p.name] = { x: w, y };
    } else {
      prims.push({ t: 'line', x1: R, y1: y, x2: R + STUB, y2: y });
      pins[p.name] = { x: R + STUB, y };
    }
    if (p.operands.length) prims.push(...operandText(R + STUB + 3, y + 4, p.operands, 'start'));
    if (showNames) prims.push({ t: 'text', x: R - 5, y: y + 4, text: p.name, anchor: 'end', cls: 'pin' });
  });
  const flowY = firstRow;
  const inPoint = (opts.flowIn && pins[opts.flowIn]) || { x: 0, y: flowY };
  const outPoint = (opts.flowOut && pins[opts.flowOut]) || { x: w, y: flowY };
  return { w, h: boxBottom + 6, flowY, prims, pins, inPoint, outPoint };
}

export function partGeometry(
  info: PartInfo,
  mode: 'lad' | 'fbd',
  flow: { flowIn?: string; flowOut?: string } = {},
): PartGeom {
  const shape = shapeOf(info.part, mode);
  if (shape === 'contact') return contactGeom(info);
  if (shape === 'coil') return coilGeom(info);
  return boxGeom(info, { ...flow, mode });
}

// ---------------------------------------------------------------- layout result

export interface PlacedPart {
  uid: string;
  part: Part;
  x: number;
  y: number;
  geom: PartGeom;
}

export interface DiagramLayout {
  mode: 'series-parallel' | 'layered' | 'grid' | 'empty';
  width: number;
  height: number;
  parts: PlacedPart[];
  wires: Prim[];
  rail?: { x: number; y1: number; y2: number };
  warnings: string[];
}

// ---------------------------------------------------------------- series / parallel

export type SpNode =
  | { t: 'el'; uid: string }
  | { t: 'ser'; items: SpNode[] }
  | { t: 'par'; items: SpNode[]; toEnd: boolean };

export interface SpResult {
  tree: SpNode;
  flowIn: Map<string, string>;
  flowOut: Map<string, string>;
}

/**
 * Turn the LAD power-flow graph into a series/parallel tree, or return null when the
 * graph is not series-parallel (bridges, boxes with several power inputs, loops ...).
 *
 * Connection points (rail, pins) are joined into nets by the wires; every element with one
 * power input and at most one power output becomes an edge between two nets. "O" parts
 * (explicit parallel joins) only merge nets. Outputs that lead nowhere join a virtual
 * end net T. Then the classic series and parallel reductions run until one edge rail->T is left.
 */
export function buildSpTree(info: GraphInfo): SpResult | null {
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  const key = (e: LinkEnd | 'rail') => (e === 'rail' ? 'rail' : `${e.part}\u0000${e.pin}`);

  for (const l of info.links) union(key(l.from), key(l.to));

  const flowIn = new Map<string, string>();
  const flowOut = new Map<string, string>();
  const elements: { uid: string; inKey: string; outKey?: string }[] = [];
  for (const uid of info.order) {
    const p = info.parts.get(uid)!;
    const wiredIns = p.ins.filter((x) => x.wired);
    const wiredOuts = p.outs.filter((x) => x.wired);
    if (LAD_JUNCTIONS.has(p.part.name.toLowerCase())) {
      const all = [...wiredIns, ...wiredOuts].map((x) => key({ part: uid, pin: x.name }));
      for (let i = 1; i < all.length; i++) union(all[0]!, all[i]!);
      continue;
    }
    if (wiredIns.length !== 1 || wiredOuts.length > 1) return null;
    const inKey = key({ part: uid, pin: wiredIns[0]!.name });
    flowIn.set(uid, wiredIns[0]!.name);
    let outKey: string | undefined;
    if (wiredOuts.length === 1) {
      outKey = key({ part: uid, pin: wiredOuts[0]!.name });
      flowOut.set(uid, wiredOuts[0]!.name);
    }
    elements.push({ uid, inKey, outKey });
  }
  if (elements.length === 0) return null;

  const S = find('rail');
  const T = '\u0000T';
  type E = { from: string; to: string; node: SpNode };
  let edges: E[] = elements.map((e) => ({ from: find(e.inKey), to: e.outKey ? find(e.outKey) : T, node: { t: 'el', uid: e.uid } }));

  // Nets that nothing leaves are open ends: they join T.
  const outDeg = new Map<string, number>();
  for (const e of edges) outDeg.set(e.from, (outDeg.get(e.from) ?? 0) + 1);
  for (const e of edges) if (e.to !== T && !outDeg.get(e.to)) e.to = T;
  if (!outDeg.get(S)) return null;
  if (edges.some((e) => e.from === e.to || e.from === T)) return null;

  const mkPar = (a: SpNode, b: SpNode, toEnd: boolean): SpNode => {
    const items = [a, b].flatMap((n) => (n.t === 'par' && n.toEnd === toEnd ? n.items : [n]));
    return { t: 'par', items, toEnd };
  };
  const mkSer = (a: SpNode, b: SpNode): SpNode => {
    const items = [a, b].flatMap((n) => (n.t === 'ser' ? n.items : [n]));
    return { t: 'ser', items };
  };

  for (let guard = 0; guard < 10000; guard++) {
    let changed = false;
    // parallel reduction
    const byEnds = new Map<string, E>();
    const next: E[] = [];
    for (const e of edges) {
      const k = `${e.from}\u0001${e.to}`;
      const prev = byEnds.get(k);
      if (prev) {
        prev.node = mkPar(prev.node, e.node, e.to === T);
        changed = true;
      } else {
        byEnds.set(k, e);
        next.push(e);
      }
    }
    edges = next;
    // series reduction (one net at a time keeps the bookkeeping simple)
    const inc = new Map<string, E[]>();
    const outg = new Map<string, E[]>();
    for (const e of edges) {
      (inc.get(e.to) ?? inc.set(e.to, []).get(e.to)!).push(e);
      (outg.get(e.from) ?? outg.set(e.from, []).get(e.from)!).push(e);
    }
    for (const [net, ins] of inc) {
      if (net === S || net === T) continue;
      const outs = outg.get(net) ?? [];
      if (ins.length === 1 && outs.length === 1) {
        const a = ins[0]!;
        const b = outs[0]!;
        if (a === b) return null;
        const merged: E = { from: a.from, to: b.to, node: mkSer(a.node, b.node) };
        edges = edges.filter((e) => e !== a && e !== b);
        edges.push(merged);
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }
  if (edges.length !== 1) return null;
  const only = edges[0]!;
  if (only.from !== S || only.to !== T) return null;
  return { tree: only.node, flowIn, flowOut };
}

// ---------------------------------------------------------------- SP placement

const PAR_PAD = 14;
const PAR_GAP = 10;
const RAIL_X = 6;
const MARGIN = 8;

interface Measure {
  w: number;
  h: number;
  flowY: number;
}

function endsWithCoil(n: SpNode, info: GraphInfo): boolean {
  if (n.t === 'el') return isCoil(info.parts.get(n.uid)!.part);
  if (n.t === 'ser') return endsWithCoil(n.items[n.items.length - 1]!, info);
  return false;
}

function spPlacer(info: GraphInfo, geoms: Map<string, PartGeom>) {
  const memo = new Map<SpNode, Measure>();
  const measure = (n: SpNode): Measure => {
    const hit = memo.get(n);
    if (hit) return hit;
    let m: Measure;
    if (n.t === 'el') {
      const g = geoms.get(n.uid)!;
      m = { w: g.w, h: g.h, flowY: g.flowY };
    } else if (n.t === 'ser') {
      const ms = n.items.map(measure);
      const fy = Math.max(...ms.map((x) => x.flowY));
      m = {
        w: ms.reduce((s, x) => s + x.w, 0),
        h: Math.max(...ms.map((x) => fy - x.flowY + x.h)),
        flowY: fy,
      };
    } else {
      const ms = n.items.map(measure);
      const maxW = Math.max(...ms.map((x) => x.w));
      m = {
        w: maxW + PAR_PAD + (n.toEnd ? 0 : PAR_PAD),
        h: ms.reduce((s, x) => s + x.h, 0) + PAR_GAP * (ms.length - 1),
        flowY: ms[0]!.flowY,
      };
    }
    memo.set(n, m);
    return m;
  };

  const parts: PlacedPart[] = [];
  const wires: Prim[] = [];
  const line = (x1: number, y1: number, x2: number, y2: number) => {
    if (x1 !== x2 || y1 !== y2) wires.push({ t: 'line', x1, y1, x2, y2, cls: 'wire' });
  };

  /** Place n with its top-left at (x, y). stretchW: available width, used to right-align end coils. */
  const place = (n: SpNode, x: number, y: number, stretchW?: number): void => {
    const m = measure(n);
    if (n.t === 'el') {
      const g = geoms.get(n.uid)!;
      let px = x;
      if (stretchW !== undefined && stretchW > m.w) {
        line(x, y + g.flowY, x + stretchW - m.w, y + g.flowY);
        px = x + stretchW - m.w;
      }
      parts.push({ uid: n.uid, part: info.parts.get(n.uid)!.part, x: px, y, geom: g });
      return;
    }
    if (n.t === 'ser') {
      let cx = x;
      n.items.forEach((it, i) => {
        const im = measure(it);
        const last = i === n.items.length - 1;
        const extra = last && stretchW !== undefined && stretchW > m.w ? im.w + (stretchW - m.w) : undefined;
        place(it, cx, y + m.flowY - im.flowY, extra);
        cx += im.w;
      });
      return;
    }
    // parallel
    const ms = n.items.map(measure);
    const maxW = Math.max(...ms.map((x2) => x2.w));
    const bx = x + PAR_PAD;
    const xr = bx + maxW + PAR_PAD;
    let cy = y;
    const flows: number[] = [];
    n.items.forEach((it, i) => {
      const im = ms[i]!;
      const fy = cy + im.flowY;
      flows.push(fy);
      line(x, fy, bx, fy);
      if (n.toEnd) {
        place(it, bx, cy, endsWithCoil(it, info) ? maxW : undefined);
      } else {
        place(it, bx, cy);
        line(bx + im.w, fy, xr, fy);
      }
      cy += im.h + PAR_GAP;
    });
    line(x, flows[0]!, x, flows[flows.length - 1]!);
    if (!n.toEnd) line(xr, flows[0]!, xr, flows[flows.length - 1]!);
  };

  return { measure, place, parts, wires };
}

function layoutSp(info: GraphInfo, sp: SpResult): DiagramLayout {
  const geoms = new Map<string, PartGeom>();
  for (const uid of info.order) {
    const p = info.parts.get(uid)!;
    if (LAD_JUNCTIONS.has(p.part.name.toLowerCase())) continue;
    geoms.set(uid, partGeometry(p, 'lad', { flowIn: sp.flowIn.get(uid), flowOut: sp.flowOut.get(uid) }));
  }
  const placer = spPlacer(info, geoms);
  const m = placer.measure(sp.tree);
  placer.place(sp.tree, RAIL_X, MARGIN);
  const height = m.h + MARGIN * 2;
  return {
    mode: 'series-parallel',
    width: RAIL_X + m.w + 16,
    height,
    parts: placer.parts,
    wires: placer.wires,
    rail: { x: RAIL_X, y1: 0, y2: height },
    warnings: info.warnings,
  };
}

// ---------------------------------------------------------------- layered fallback

const COL_GAP = 44;
const ROW_GAP = 18;

/**
 * Left-to-right layered layout: column = longest path from the rail / from parts without
 * wired inputs; rows ordered by the mean row of predecessors. Works for any graph (cycles
 * are cut), so it is the fallback for LAD and the normal layout for FBD.
 */
export function layeredLayout(info: GraphInfo, mode: 'lad' | 'fbd'): DiagramLayout {
  // In this fallback, LAD "O" junctions are drawn as small >=1 boxes: explicit, if not pretty.
  const uids = info.order;
  const geoms = new Map<string, PartGeom>();
  for (const uid of uids) geoms.set(uid, partGeometry(info.parts.get(uid)!, mode));

  const preds = new Map<string, string[]>();
  for (const u of uids) preds.set(u, []);
  for (const l of info.links) {
    if (l.from === 'rail') continue;
    if (!preds.has(l.to.part) || !preds.has(l.from.part) || l.from.part === l.to.part) continue;
    const list = preds.get(l.to.part)!;
    if (!list.includes(l.from.part)) list.push(l.from.part);
  }

  const col = new Map<string, number>();
  const onStack = new Set<string>();
  const colOf = (u: string): number => {
    const c = col.get(u);
    if (c !== undefined) return c;
    if (onStack.has(u)) return 0; // cycle: cut here
    onStack.add(u);
    let best = 0;
    for (const p of preds.get(u) ?? []) best = Math.max(best, colOf(p) + 1);
    onStack.delete(u);
    col.set(u, best);
    return best;
  };
  uids.forEach(colOf);

  const columns: string[][] = [];
  for (const u of uids) (columns[col.get(u)!] ??= []).push(u);

  const x0 = mode === 'lad' ? RAIL_X + 28 : MARGIN;
  const pos = new Map<string, Point>();
  let cx = x0;
  for (const column of columns) {
    if (!column) continue;
    // barycenter of placed predecessors
    const bary = (u: string) => {
      const ys = (preds.get(u) ?? []).map((p) => pos.get(p)?.y).filter((y): y is number => y !== undefined);
      return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : Number.POSITIVE_INFINITY;
    };
    const sorted = column
      .map((u, i) => ({ u, i, b: bary(u) }))
      .sort((a, b) => (a.b === b.b ? a.i - b.i : a.b - b.b));
    let cy = MARGIN;
    let colW = 0;
    for (const { u, b } of sorted) {
      const g = geoms.get(u)!;
      const y = Math.max(cy, Number.isFinite(b) ? b : cy);
      pos.set(u, { x: cx, y });
      cy = y + g.h + ROW_GAP;
      colW = Math.max(colW, g.w);
    }
    cx += colW + COL_GAP;
  }

  const parts: PlacedPart[] = uids.map((u) => ({ uid: u, part: info.parts.get(u)!.part, x: pos.get(u)!.x, y: pos.get(u)!.y, geom: geoms.get(u)! }));
  const byUid = new Map(parts.map((p) => [p.uid, p]));
  const wires: Prim[] = [];
  const seg = (x1: number, y1: number, x2: number, y2: number) => {
    if (x1 !== x2 || y1 !== y2) wires.push({ t: 'line', x1, y1, x2, y2, cls: 'wire' });
  };
  const pinPoint = (pp: PlacedPart, pin: string, dir: 'in' | 'out'): Point => {
    const local = pp.geom.pins[pin] ?? (dir === 'in' ? pp.geom.inPoint : pp.geom.outPoint);
    return { x: pp.x + local.x, y: pp.y + local.y };
  };
  for (const l of info.links) {
    const tp = byUid.get(l.to.part);
    if (!tp) continue;
    const t = pinPoint(tp, l.to.pin, 'in');
    if (l.from === 'rail') {
      if (mode === 'lad') seg(RAIL_X, t.y, t.x, t.y);
      continue;
    }
    const fp = byUid.get(l.from.part);
    if (!fp) continue;
    const f = pinPoint(fp, l.from.pin, 'out');
    if (f.y === t.y) {
      seg(f.x, f.y, t.x, t.y);
      continue;
    }
    const mx = f.x < t.x ? Math.max(f.x + 6, t.x - 12) : f.x + 10;
    seg(f.x, f.y, mx, f.y);
    seg(mx, f.y, mx, t.y);
    seg(mx, t.y, t.x, t.y);
  }

  const width = Math.max(cx - COL_GAP + 16, 120);
  const height = Math.max(...parts.map((p) => p.y + p.geom.h), 40) + MARGIN;
  return {
    mode: 'layered',
    width,
    height,
    parts,
    wires,
    rail: mode === 'lad' ? { x: RAIL_X, y1: 0, y2: height } : undefined,
    warnings: info.warnings,
  };
}

// ---------------------------------------------------------------- last resort grid

function gridLayout(body: GraphBody, mode: 'lad' | 'fbd', warning: string): DiagramLayout {
  const parts: PlacedPart[] = [];
  let x = MARGIN;
  for (const p of body.parts ?? []) {
    if (!p || typeof p.uid !== 'string') continue;
    const info: PartInfo = { part: p, ins: [], outs: [] };
    let geom: PartGeom;
    try {
      geom = partGeometry(info, mode);
    } catch {
      continue;
    }
    parts.push({ uid: p.uid, part: p, x, y: MARGIN, geom });
    x += geom.w + COL_GAP;
  }
  const height = Math.max(...parts.map((p) => p.y + p.geom.h), 40) + MARGIN;
  return { mode: parts.length ? 'grid' : 'empty', width: Math.max(x, 120), height, parts, wires: [], warnings: [warning] };
}

// ---------------------------------------------------------------- entry points

/** LAD: series/parallel rungs when possible, layered boxes otherwise. Never throws. */
export function layoutLad(body: GraphBody): DiagramLayout {
  try {
    if (!body || !Array.isArray(body.parts) || body.parts.length === 0) {
      return { mode: 'empty', width: 120, height: 40, parts: [], wires: [], warnings: [] };
    }
    const info = analyzeGraph(body);
    let sp: SpResult | null = null;
    try {
      sp = buildSpTree(info);
    } catch {
      sp = null;
    }
    if (sp) return layoutSp(info, sp);
    return layeredLayout(info, 'lad');
  } catch (e) {
    return gridLayout(body, 'lad', `layout failed: ${String(e)}`);
  }
}

/** FBD: boxes left to right by wire dependencies. Never throws. */
export function layoutFbd(body: GraphBody): DiagramLayout {
  try {
    if (!body || !Array.isArray(body.parts) || body.parts.length === 0) {
      return { mode: 'empty', width: 120, height: 40, parts: [], wires: [], warnings: [] };
    }
    return layeredLayout(analyzeGraph(body), 'fbd');
  } catch (e) {
    return gridLayout(body, 'fbd', `layout failed: ${String(e)}`);
  }
}
