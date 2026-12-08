import { parseBlockRef, type Block, type Member } from '@technician/program-model';
import type { CallTreeNode } from '@technician/api-contract';
import type { XrefIndex } from './xrefIndex.js';

interface CallEdge {
  callee: string; // block id, or the raw name when the block is not in the export
  calleeName: string;
  external: boolean;
  instance?: string;
  network: number;
}

const CODE_KINDS = new Set(['OB', 'FB', 'FC', 'SFB', 'SFC']);
const MAX_DEPTH = 32;

/**
 * Call tree from 'call' accesses. A call on an instance DB resolves to its FB;
 * a call on a multi-instance (#Inst) resolves through the static member's type.
 * Roots: every OB, then code blocks that nobody calls.
 */
export function callTree(index: XrefIndex): CallTreeNode[] {
  const edges = new Map<string, CallEdge[]>();
  for (const block of index.model.blocks) {
    if (!CODE_KINDS.has(block.kind)) continue;
    edges.set(block.id, callsOf(index, block));
  }

  const called = new Set<string>();
  for (const list of edges.values()) for (const e of list) called.add(e.callee);

  const roots = index.model.blocks.filter(
    (b) => b.kind === 'OB' || (CODE_KINDS.has(b.kind) && !called.has(b.id)),
  );

  function node(blockId: string, path: Set<string>, edge?: CallEdge): CallTreeNode {
    const block = index.blocksById.get(blockId);
    const base: CallTreeNode = {
      blockId,
      name: block?.name ?? edge?.calleeName ?? blockId,
      kind: block?.kind ?? guessKind(blockId),
      instance: edge?.instance,
      network: edge?.network,
      external: block ? undefined : true,
      children: [],
    };
    if (!block) return base;
    if (path.has(blockId) || path.size >= MAX_DEPTH) return { ...base, recursive: true };
    const next = new Set(path).add(blockId);
    base.children = (edges.get(blockId) ?? []).map((e) => node(e.callee, next, e));
    return base;
  }

  return roots.map((r) => node(r.id, new Set()));
}

function callsOf(index: XrefIndex, block: Block): CallEdge[] {
  const out: CallEdge[] = [];
  // CALL FB10, DB11 gives two call accesses for one call: merge on callee + place.
  const byPlace = new Map<string, CallEdge>();
  for (const net of block.networks) {
    for (const acc of net.accesses) {
      if (acc.kind !== 'call') continue;
      const edge = resolveCall(index, block, acc.operand.name ?? acc.operand.raw, acc.operand.kind, acc.operand.db);
      if (!edge) continue;
      const k = `${edge.callee}@${net.index}:${acc.line ?? acc.part ?? ''}`;
      const existing = byPlace.get(k);
      if (existing) {
        existing.instance ??= edge.instance;
        continue;
      }
      // LAD/FBD call boxes carry their instance on the part, not as a second call access.
      if (!edge.instance && acc.part && net.body.kind === 'graph') {
        const inst = net.body.parts.find((p) => p.uid === acc.part)?.call?.instance;
        if (inst) edge.instance = inst.raw;
      }
      const e = { ...edge, network: net.index };
      byPlace.set(k, e);
      out.push(e);
    }
  }
  return out;
}

function resolveCall(
  index: XrefIndex,
  caller: Block,
  name: string | undefined,
  kind: string,
  db?: string,
): Omit<CallEdge, 'network'> | undefined {
  if (!name) return undefined;
  const clean = name.replace(/^"(.*)"$/, '$1');

  if (kind === 'local') {
    // Multi-instance: #Motor1 -> Static member type "Motor_FB" / FB10
    const member = findStatic(caller, clean.split('.')[0]!);
    if (!member) return undefined;
    const fb = index.findBlock(member.datatype);
    return fb
      ? { callee: fb.id, calleeName: fb.name, external: false, instance: `#${clean}` }
      : { callee: canon(member.datatype), calleeName: canon(member.datatype), external: true, instance: `#${clean}` };
  }

  const target = index.findBlock(db ?? clean);
  if (target?.kind === 'DB') {
    if (!target.instanceOf) return undefined; // OPN-like reference to a global DB, not a call
    const fb = index.findBlock(target.instanceOf);
    return fb
      ? { callee: fb.id, calleeName: fb.name, external: false, instance: target.name }
      : { callee: target.instanceOf, calleeName: target.instanceOf, external: true, instance: target.name };
  }
  if (target) return { callee: target.id, calleeName: target.name, external: false };
  return { callee: canon(clean), calleeName: canon(clean), external: true };
}

/** "SFB 4" and SFB4 are the same block; quoted names lose their quotes. */
function canon(name: string): string {
  const clean = name.replace(/"/g, '').trim();
  const br = parseBlockRef(clean);
  return br ? `${br.kind}${br.number}` : clean;
}

function findStatic(block: Block, name: string): Member | undefined {
  for (const s of block.interface) {
    if (s.section !== 'Static' && s.section !== 'None') continue;
    const m = s.members.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (m) return m;
  }
  return undefined;
}

function guessKind(id: string): CallTreeNode['kind'] {
  const m = /^(OB|FB|FC|SFB|SFC|DB|UDT)/.exec(id);
  return (m?.[1] as CallTreeNode['kind']) ?? 'FC';
}
