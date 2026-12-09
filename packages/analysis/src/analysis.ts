import type { Assignment, NetworkText } from '@technician/api-contract';
import { parseAddress, type Block, type ProgramModel, type Tag } from '@technician/program-model';
import { buildIndex, type XrefIndex } from '@technician/xref';
import { channelForAddress } from './io.js';
import { blockText } from './networkText.js';

/** Everything derived from one model, built lazily and cached per model object. */
export interface Analysis {
  model: ProgramModel;
  index: XrefIndex;
  tagsByName: Map<string, Tag>;
  textOf(block: Block): NetworkText[];
  /** Assignments by target key (all blocks). */
  writers(): Map<string, Assignment[]>;
  /** Read places by key: { blockId, network = Network.index, 1-based }. */
  readers(): Map<string, { blockId: string; network: number }[]>;
  addressOf(key: string): string | undefined;
  channelOf(key: string): string | undefined;
}

const cache = new WeakMap<ProgramModel, Analysis>();

export function analysisFor(model: ProgramModel, index?: XrefIndex): Analysis {
  const hit = cache.get(model);
  if (hit) return hit;
  const idx = index && index.model === model ? index : buildIndex(model);
  const tagsByName = new Map(model.tags.map((t) => [t.name.toLowerCase(), t]));
  const texts = new Map<string, NetworkText[]>();
  const channels = new Map<string, string | undefined>();
  let writers: Map<string, Assignment[]> | undefined;
  let readers: Map<string, { blockId: string; network: number }[]> | undefined;

  const a: Analysis = {
    model,
    index: idx,
    tagsByName,
    textOf(block) {
      let t = texts.get(block.id);
      if (!t) texts.set(block.id, (t = blockText(idx, block)));
      return t;
    },
    writers() {
      if (writers) return writers;
      writers = new Map();
      for (const b of model.blocks) {
        for (const nt of a.textOf(b)) {
          for (const as of nt.assignments) {
            let l = writers.get(as.target.key);
            if (!l) writers.set(as.target.key, (l = []));
            l.push(as);
          }
        }
      }
      return writers;
    },
    readers() {
      if (readers) return readers;
      readers = new Map();
      for (const b of model.blocks) {
        for (const n of b.networks) {
          const i = n.index;
          for (const acc of n.accesses) {
            if (acc.kind !== 'read' && acc.kind !== 'readwrite') continue;
            const key = idx.keyFor(acc.operand, b.id);
            if (!key) continue;
            let l = readers!.get(key);
            if (!l) readers!.set(key, (l = []));
            if (!l.some((x) => x.blockId === b.id && x.network === i)) l.push({ blockId: b.id, network: i });
          }
        }
      }
      return readers;
    },
    addressOf(key) {
      if (key.startsWith('addr:')) return key.slice(5);
      if (key.startsWith('tag:')) return tagsByName.get(key.slice(4).toLowerCase())?.address;
      return undefined;
    },
    channelOf(key) {
      if (channels.has(key)) return channels.get(key);
      const addr = a.addressOf(key);
      const ch = addr ? channelForAddress(model, addr)?.key : undefined;
      channels.set(key, ch);
      return ch;
    },
  };
  cache.set(model, a);
  return a;
}

export type OperandKindClass = 'input' | 'output' | 'memory' | 'db' | 'local' | 'other';

/** input = I/PI address (or a tag on one), output = Q/PQ, memory = M, db, local, other. */
export function classifyKey(a: Analysis, key: string): OperandKindClass {
  if (key.startsWith('local:')) return 'local';
  if (key.startsWith('db:')) return 'db';
  const addr = a.addressOf(key);
  const p = addr ? parseAddress(addr) : undefined;
  if (!p) return 'other';
  switch (p.area) {
    case 'I':
    case 'PI':
      return 'input';
    case 'Q':
    case 'PQ':
      return 'output';
    case 'M':
      return 'memory';
    case 'DB':
    case 'DI':
      return 'db';
    case 'L':
      return 'local';
    default:
      return 'other';
  }
}
