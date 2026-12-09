import type { GraphEdgeKind } from '@technician/api-contract';
import type { ProgramModel } from '@technician/program-model';
import { analysisFor } from './analysis.js';
import { channelForAddress } from './io.js';
import { labelForKey } from './operands.js';

export interface ProgramGraphNode {
  /** block:<id>, an operand XrefKey (tag:, addr:, db:, local:), alarm:<id> or channel:<location key>. */
  id: string;
  kind: 'block' | 'operand' | 'alarm' | 'channel';
  label: string;
}

export interface ProgramGraphEdge {
  from: string;
  to: string;
  kind: GraphEdgeKind;
  /** Networks (Network.index, 1-based) where the link is made, for reads / writes / calls. */
  networks?: number[];
}

export interface ProgramGraph {
  nodes: ProgramGraphNode[];
  edges: ProgramGraphEdge[];
}

/**
 * Program graph: blocks read / write operands and call blocks, operands trigger alarms,
 * I/O operands are wired to module channels. Edges are unique per (from, to, kind).
 */
export function programGraph(model: ProgramModel): ProgramGraph {
  const a = analysisFor(model);
  const idx = a.index;
  const nodes = new Map<string, ProgramGraphNode>();
  const edges = new Map<string, ProgramGraphEdge>();
  const addNode = (id: string, kind: ProgramGraphNode['kind'], label: string) => {
    if (!nodes.has(id)) nodes.set(id, { id, kind, label });
  };
  const addEdge = (from: string, to: string, kind: GraphEdgeKind, network?: number) => {
    const k = `${kind}\u0000${from}\u0000${to}`;
    let e = edges.get(k);
    if (!e) edges.set(k, (e = { from, to, kind }));
    if (network !== undefined) {
      e.networks ??= [];
      if (!e.networks.includes(network)) e.networks.push(network);
    }
  };

  for (const b of model.blocks) addNode(`block:${b.id}`, 'block', `${b.id} ${b.name}`);

  for (const b of model.blocks) {
    const from = `block:${b.id}`;
    for (const n of b.networks) {
      const i = n.index;
      for (const acc of n.accesses) {
        const key = idx.keyFor(acc.operand, b.id);
        if (!key) continue;
        if (acc.kind === 'call' || key.startsWith('block:')) {
          if (acc.kind === 'call') {
            const target = key.startsWith('block:') ? key : undefined;
            if (target) {
              addNode(target, 'block', target.slice(6));
              addEdge(from, target, 'calls', i);
            }
          }
          continue;
        }
        addNode(key, 'operand', labelForKey(key));
        if (acc.kind === 'read' || acc.kind === 'readwrite') addEdge(from, key, 'reads', i);
        if (acc.kind === 'write' || acc.kind === 'readwrite') addEdge(from, key, 'writes', i);
      }
    }
  }

  // Alarms: trigger operand -> alarm, or the raising block -> alarm when the trigger is unknown.
  const seen = new Set<string>();
  for (const al of model.alarms) {
    if (seen.has(al.id)) continue;
    seen.add(al.id);
    const id = `alarm:${al.id}`;
    addNode(id, 'alarm', al.text);
    const block = al.block ? idx.findBlock(al.block) : undefined;
    const key = al.trigger ? idx.keyFor(al.trigger, block?.id ?? '') : undefined;
    if (key) {
      addNode(key, 'operand', labelForKey(key));
      addEdge(key, id, 'triggers-alarm');
    } else if (block) addEdge(`block:${block.id}`, id, 'triggers-alarm');
  }

  // I/O: every operand (or tag) on an I/Q address that a module covers.
  const ioKeys = new Set<string>();
  for (const id of nodes.keys()) if (id.startsWith('tag:') || id.startsWith('addr:')) ioKeys.add(id);
  for (const t of model.tags) if (t.address) ioKeys.add(`tag:${t.name}`);
  for (const key of ioKeys) {
    const addr = a.addressOf(key);
    const hit = addr ? channelForAddress(model, addr) : undefined;
    if (!hit) continue;
    const ch = `channel:${hit.key}`;
    addNode(key, 'operand', labelForKey(key));
    addNode(ch, 'channel', `${hit.item.name} ch ${hit.channel}`);
    addEdge(key, ch, 'wired-to-channel');
  }

  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}
