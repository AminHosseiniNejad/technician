/**
 * Mock-side analysis over a ProgramModel: xref keys, xref results, search, call tree,
 * unresolved list, diffs and stats. A simplified stand-in for @technician/xref so the
 * demo behaves like the real API.
 */
import type {
  Block,
  BlockDiff,
  BlockDiffSummary,
  BlockSummary,
  CallTreeNode,
  DiffStatus,
  GraphBody,
  InterfaceSection,
  Member,
  Network,
  Operand,
  ProgramModel,
  SearchHit,
  VersionStats,
  XrefLocation,
  XrefResult,
  XrefTarget,
} from '@technician/api-contract';

// ---------------------------------------------------------------- addresses

interface Range {
  space: string;
  start: number;
  bits: number;
}

export function addrRange(addr: string | undefined): Range | undefined {
  if (!addr) return undefined;
  const m = /^%([IQM])([BWD]?)(\d+)(?:\.(\d))?$/.exec(addr.toUpperCase());
  if (!m) return undefined;
  const width = m[2] || (m[4] !== undefined ? 'X' : 'B');
  const byte = Number(m[3]);
  const bits = width === 'X' ? 1 : width === 'B' ? 8 : width === 'W' ? 16 : 32;
  return { space: m[1]!, start: byte * 8 + (width === 'X' ? Number(m[4] ?? 0) : 0), bits };
}

const overlaps = (a: Range, b: Range) => a.space === b.space && a.start < b.start + b.bits && b.start < a.start + a.bits;

// ---------------------------------------------------------------- keys

function blockByRef(model: ProgramModel, ref: string): Block | undefined {
  const name = ref.replace(/"/g, '');
  return model.blocks.find((b) => b.name === name || b.id === name);
}

export function keyFor(model: ProgramModel, operand: Operand, blockId: string): string | undefined {
  switch (operand.kind) {
    case 'local':
      return `local:${blockId}.${(operand.name ?? operand.raw.replace(/^#/, '')).split('.')[0]}`;
    case 'symbol': {
      const name = operand.name ?? operand.raw.replace(/"/g, '');
      if (model.tags.some((t) => t.name === name)) return `tag:${name}`;
      const b = blockByRef(model, name);
      return b ? `block:${b.id}` : `tag:${name}`;
    }
    case 'address': {
      const a = operand.address ?? operand.raw;
      const tag = model.tags.find((t) => t.address === a);
      return tag ? `tag:${tag.name}` : `addr:${a}`;
    }
    case 'db-member': {
      const db = blockByRef(model, operand.db ?? '');
      return `db:${db?.name ?? operand.db}.${operand.name}`;
    }
    case 'block': {
      const b = blockByRef(model, operand.name ?? operand.raw);
      return b ? `block:${b.id}` : `block:${(operand.name ?? operand.raw).replace(/"/g, '')}`;
    }
    default:
      return undefined;
  }
}

/** Interpret raw operand text when the block has no access with that raw text. */
function guessOperand(raw: string): Operand {
  const s = raw.trim();
  if (s.startsWith('#')) return { raw: s, kind: 'local', name: s.slice(1) };
  const dbm = /^"([^"]+)"\.(.+)$/.exec(s);
  if (dbm) return { raw: s, kind: 'db-member', db: dbm[1], name: dbm[2] };
  if (s.startsWith('"')) return { raw: s, kind: 'symbol', name: s.replace(/"/g, '') };
  if (s.startsWith('%')) return { raw: s, kind: 'address', address: s.toUpperCase() };
  if (/^(TRUE|FALSE|T#|16#|'|-?\d)/i.test(s)) return { raw: s, kind: 'literal' };
  return { raw: s, kind: 'symbol', name: s };
}

function findMember(sections: InterfaceSection[], path: string): Member | undefined {
  const parts = path.split('.');
  let list: Member[] = sections.flatMap((s) => s.members);
  let m: Member | undefined;
  for (const p of parts) {
    m = list.find((x) => x.name === p.replace(/\[.*\]$/, ''));
    if (!m) return undefined;
    list = m.members ?? [];
  }
  return m;
}

export function resolve(model: ProgramModel, raw: string, blockId?: string): XrefTarget | null {
  const block = blockId ? model.blocks.find((b) => b.id === blockId) : undefined;
  const hit = block?.networks.flatMap((n) => n.accesses).find((a) => a.operand.raw === raw);
  const operand = hit?.operand ?? guessOperand(raw);
  const key = keyFor(model, operand, block?.id ?? '');
  return key ? target(model, key) : null;
}

export function target(model: ProgramModel, key: string): XrefTarget | null {
  const [kind, rest] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  if (kind === 'tag') {
    const t = model.tags.find((x) => x.name === rest);
    return { key, kind: 'tag', label: t?.address ? `${rest} (${t.address})` : rest, datatype: t?.datatype, comment: t?.comment };
  }
  if (kind === 'addr') return { key, kind: 'address', label: rest };
  if (kind === 'db') {
    const dot = rest.indexOf('.');
    const dbName = rest.slice(0, dot);
    const path = rest.slice(dot + 1);
    const db = blockByRef(model, dbName);
    const m = db ? findMember(db.interface, path) : undefined;
    return { key, kind: 'db-member', label: `"${dbName}".${path}`, datatype: m?.datatype, comment: m?.comment };
  }
  if (kind === 'local') {
    const dot = rest.indexOf('.');
    const b = model.blocks.find((x) => x.id === rest.slice(0, dot));
    const name = rest.slice(dot + 1);
    const m = b ? findMember(b.interface, name) : undefined;
    return { key, kind: 'local', label: `#${name} (${b ? `${b.id} "${b.name}"` : rest.slice(0, dot)})`, datatype: m?.datatype, comment: m?.comment };
  }
  if (kind === 'block') {
    const b = model.blocks.find((x) => x.id === rest);
    return { key, kind: 'block', label: b ? `${b.id} "${b.name}"` : rest, comment: b?.title };
  }
  return null;
}

function addressOf(model: ProgramModel, key: string): Range | undefined {
  if (key.startsWith('addr:')) return addrRange(key.slice(5));
  if (key.startsWith('tag:')) return addrRange(model.tags.find((t) => t.name === key.slice(4))?.address);
  return undefined;
}

function location(b: Block, n: Network, a: Network['accesses'][number], extra: Partial<XrefLocation> = {}): XrefLocation {
  return {
    blockId: b.id,
    blockName: b.name,
    network: n.index,
    networkTitle: n.title,
    language: n.language,
    kind: a.kind,
    line: a.line,
    part: a.part,
    raw: a.operand.raw,
    unresolved: a.unresolved,
    note: a.note,
    ...extra,
  };
}

export function xref(model: ProgramModel, key: string): XrefResult | null {
  const t = target(model, key);
  if (!t) return null;
  const range = addressOf(model, key);
  const locations: XrefLocation[] = [];
  for (const b of model.blocks) {
    for (const n of b.networks) {
      for (const a of n.accesses) {
        if (a.unresolved) {
          if (t.kind !== 'local' && t.kind !== 'block') locations.push(location(b, n, a, { unresolved: true }));
          continue;
        }
        const k = keyFor(model, a.operand, b.id);
        if (!k) continue;
        if (k === key) {
          locations.push(location(b, n, a));
        } else if (range) {
          const r2 = addressOf(model, k);
          if (r2 && overlaps(range, r2)) locations.push(location(b, n, a, { overlap: true }));
        }
      }
    }
  }
  return { target: t, locations };
}

export function unresolved(model: ProgramModel): XrefLocation[] {
  return model.blocks.flatMap((b) => b.networks.flatMap((n) => n.accesses.filter((a) => a.unresolved).map((a) => location(b, n, a))));
}

// ---------------------------------------------------------------- blocks, search, call tree

export function summaries(model: ProgramModel): BlockSummary[] {
  return model.blocks.map((b) => ({
    id: b.id,
    kind: b.kind,
    number: b.number,
    name: b.name,
    title: b.title,
    language: b.language,
    protected: b.protected,
    safety: b.safety,
    instanceOf: b.instanceOf,
    networks: b.networks.length,
    family: b.family,
  }));
}

export function search(model: ProgramModel, q: string, limit = 50): SearchHit[] {
  const s = q.trim().toLowerCase();
  if (!s) return [];
  const hits: SearchHit[] = [];
  const has = (x?: string) => !!x && x.toLowerCase().includes(s);
  for (const b of model.blocks) {
    if (has(b.name) || has(b.title) || has(b.comment) || has(b.id)) hits.push({ type: 'block', label: `${b.id} "${b.name}"`, detail: b.title, blockId: b.id });
  }
  for (const t of model.tags) {
    if (has(t.name) || has(t.comment) || has(t.address)) hits.push({ type: 'tag', label: t.name, detail: [t.address, t.comment].filter(Boolean).join('  '), xrefKey: `tag:${t.name}` });
  }
  for (const b of model.blocks) {
    for (const n of b.networks) {
      if (n.body.kind === 'text') {
        n.body.text.split('\n').forEach((line, i) => {
          if (has(line)) hits.push({ type: 'code', label: line.trim(), detail: `${b.id} "${b.name}" · NW ${n.index}`, blockId: b.id, network: n.index, line: i + 1 });
        });
      } else {
        const a = n.accesses.find((x) => has(x.operand.raw));
        if (a) hits.push({ type: 'code', label: a.operand.raw, detail: `${b.id} "${b.name}" · NW ${n.index}${n.title ? ` ${n.title}` : ''}`, blockId: b.id, network: n.index });
      }
    }
  }
  for (const h of model.hardware) {
    if (has(h.name) || has(h.orderNumber) || has(h.station)) hits.push({ type: 'hardware', label: h.name, detail: [h.station, h.orderNumber].filter(Boolean).join(' · ') });
  }
  return hits.slice(0, limit);
}

interface CallEdge {
  callee: string;
  instance?: string;
  network: number;
}

export function callTree(model: ProgramModel): CallTreeNode[] {
  const edges = new Map<string, CallEdge[]>();
  const called = new Set<string>();
  for (const b of model.blocks) {
    const list: CallEdge[] = [];
    for (const n of b.networks) {
      for (const a of n.accesses) {
        if (a.kind !== 'call') continue;
        const callee = blockByRef(model, a.operand.name ?? a.operand.raw);
        const inst = n.body.kind === 'graph' ? (n.body as GraphBody).parts.find((p) => p.uid === a.part)?.call?.instance?.raw : undefined;
        const id = callee?.id ?? (a.operand.name ?? a.operand.raw).replace(/"/g, '');
        list.push({ callee: id, instance: inst, network: n.index });
        called.add(id);
      }
    }
    edges.set(b.id, list);
  }
  const build = (id: string, path: Set<string>, edge?: CallEdge): CallTreeNode => {
    const b = model.blocks.find((x) => x.id === id);
    const node: CallTreeNode = {
      blockId: id,
      name: b?.name ?? id,
      kind: b?.kind ?? 'FC',
      instance: edge?.instance,
      network: edge?.network,
      external: !b || undefined,
      children: [],
    };
    if (path.has(id)) return { ...node, recursive: true };
    const next = new Set(path).add(id);
    node.children = (edges.get(id) ?? []).map((e) => build(e.callee, next, e));
    return node;
  };
  const roots = model.blocks.filter((b) => b.kind === 'OB' || ((b.kind === 'FB' || b.kind === 'FC') && !called.has(b.id)));
  return roots.map((b) => build(b.id, new Set()));
}

export function stats(model: ProgramModel): VersionStats {
  const byKind: VersionStats['blocksByKind'] = {};
  for (const b of model.blocks) byKind[b.kind] = (byKind[b.kind] ?? 0) + 1;
  const d = { info: 0, warning: 0, error: 0 };
  for (const x of model.diagnostics) d[x.severity]++;
  return {
    blocks: model.blocks.length,
    blocksByKind: byKind,
    networks: model.blocks.reduce((s, b) => s + b.networks.length, 0),
    tags: model.tags.length,
    hardware: model.hardware.length,
    alarms: model.alarms.length,
    unresolved: unresolved(model).length,
    protectedBlocks: model.blocks.filter((b) => b.protected).length,
    safetyBlocks: model.blocks.filter((b) => b.safety).length,
    diagnostics: d,
  };
}

// ---------------------------------------------------------------- diff

function interfaceText(sections: InterfaceSection[]): string {
  const lines: string[] = [];
  const walk = (ms: Member[], depth: number) => {
    for (const m of ms) {
      lines.push(`${'  '.repeat(depth)}${m.name} : ${m.datatype}${m.initial ? ` := ${m.initial}` : ''}${m.comment ? `  // ${m.comment}` : ''}`);
      if (m.members) walk(m.members, depth + 1);
    }
  };
  for (const s of sections) {
    lines.push(`${s.section}:`);
    walk(s.members, 1);
  }
  return lines.join('\n');
}

/** Canonical text form of a graph network: one line per part with its operands and inputs. */
export function graphText(body: GraphBody): string {
  const inputs = new Map<string, string[]>();
  const add = (part: string, s: string) => (inputs.get(part) ?? inputs.set(part, []).get(part)!).push(s);
  for (const w of body.wires) {
    const src = w.from.kind === 'powerrail' ? 'rail' : w.from.kind === 'operand' ? w.from.operand.raw : w.from.kind === 'pin' ? `${w.from.part}.${w.from.pin}` : 'open';
    for (const t of w.to) {
      if (t.kind === 'pin') add(t.part, `${t.pin} <- ${src}`);
      else if (t.kind === 'operand' && w.from.kind === 'pin') add(w.from.part, `${w.from.pin} -> ${t.operand.raw}`);
    }
  }
  return body.parts
    .map((p) => {
      const head = `${p.uid} ${p.name}${p.negated ? ' (negated)' : ''}${p.call ? ` ${p.call.block}${p.call.instance ? ` ${p.call.instance.raw}` : ''}` : ''}`;
      return [head, ...(inputs.get(p.uid) ?? []).map((s) => `    ${s}`)].join('\n');
    })
    .join('\n');
}

const netText = (n?: Network) => (!n ? '' : n.body.kind === 'text' ? n.body.text : graphText(n.body));

export function diffBlocks(newer: ProgramModel, base: ProgramModel): BlockDiffSummary[] {
  const ids = new Set([...newer.blocks.map((b) => b.id), ...base.blocks.map((b) => b.id)]);
  const out: BlockDiffSummary[] = [];
  for (const id of ids) {
    const a = base.blocks.find((b) => b.id === id);
    const b = newer.blocks.find((x) => x.id === id);
    const any = (b ?? a)!;
    if (!a || !b) {
      out.push({ blockId: id, name: any.name, kind: any.kind, status: !a ? 'added' : 'removed' });
      continue;
    }
    const interfaceChanged = interfaceText(a.interface) !== interfaceText(b.interface);
    const networksChanged = b.networks.filter((n) => a.networks.some((m) => m.index === n.index && netText(m) !== netText(n))).map((n) => n.index);
    const networksAdded = b.networks.filter((n) => !a.networks.some((m) => m.index === n.index)).length;
    const networksRemoved = a.networks.filter((n) => !b.networks.some((m) => m.index === n.index)).length;
    const changed = interfaceChanged || networksChanged.length > 0 || networksAdded > 0 || networksRemoved > 0;
    out.push({ blockId: id, name: b.name, kind: b.kind, status: changed ? 'changed' : 'unchanged', interfaceChanged, networksChanged, networksAdded, networksRemoved });
  }
  return out;
}

export function diffBlock(newer: ProgramModel, base: ProgramModel, blockId: string): BlockDiff | null {
  const a = base.blocks.find((b) => b.id === blockId);
  const b = newer.blocks.find((x) => x.id === blockId);
  if (!a && !b) return null;
  const status: DiffStatus = !a ? 'added' : !b ? 'removed' : 'unchanged';
  const indices = [...new Set([...(a?.networks ?? []), ...(b?.networks ?? [])].map((n) => n.index))].sort((x, y) => x - y);
  const networks = indices.map((i) => {
    const na = a?.networks.find((n) => n.index === i);
    const nb = b?.networks.find((n) => n.index === i);
    const before = netText(na);
    const after = netText(nb);
    const s: DiffStatus = !na ? 'added' : !nb ? 'removed' : before === after ? 'unchanged' : 'changed';
    return { index: i, title: nb?.title ?? na?.title, status: s, before, after };
  });
  const iface = { before: a ? interfaceText(a.interface) : '', after: b ? interfaceText(b.interface) : '' };
  const changed = iface.before !== iface.after || networks.some((n) => n.status !== 'unchanged');
  return { blockId, status: status === 'unchanged' && changed ? 'changed' : status, interface: iface, networks };
}
