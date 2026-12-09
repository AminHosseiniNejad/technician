/**
 * XrefKey of an operand on the client (same rules as @technician/xref keyFor) and the keys a block
 * shows, so that online mode subscribes only to what is visible in the open block. Pure.
 */
import type { Block, BlockSummary, Operand, TagList } from '@technician/api-contract';

export interface KeyLookup {
  tagsByName: Map<string, string>;
  tagsByAddress: Map<string, string>;
  blocksById: Map<string, Pick<BlockSummary, 'id' | 'kind' | 'name'>>;
  blocksByName: Map<string, Pick<BlockSummary, 'id' | 'kind' | 'name'>>;
}

export function buildKeyLookup(tags: TagList, blocks: Pick<BlockSummary, 'id' | 'kind' | 'name'>[]): KeyLookup {
  const tagsByName = new Map<string, string>();
  const tagsByAddress = new Map<string, string>();
  for (const t of tags) {
    tagsByName.set(t.name.toLowerCase(), t.name);
    if (t.address && !tagsByAddress.has(t.address)) tagsByAddress.set(t.address, t.name);
  }
  return {
    tagsByName,
    tagsByAddress,
    blocksById: new Map(blocks.map((b) => [b.id.toUpperCase(), b])),
    blocksByName: new Map(blocks.map((b) => [b.name.toLowerCase(), b])),
  };
}

const stripIndices = (path: string) => path.replace(/\[[^\]]*\]/g, '');

function findBlock(ref: string, lk: KeyLookup) {
  const clean = ref.trim().replace(/^"(.*)"$/, '$1');
  const m = /^(OB|FB|FC|DB|SFB|SFC)\s*(\d+)$/i.exec(clean);
  if (m) return lk.blocksById.get(`${m[1]!.toUpperCase()}${m[2]}`);
  return lk.blocksById.get(clean.toUpperCase()) ?? lk.blocksByName.get(clean.toLowerCase());
}

/** XrefKey of an operand in a block, undefined for literals and indirect operands. */
export function operandKey(op: Operand, blockId: string, lk: KeyLookup): string | undefined {
  switch (op.kind) {
    case 'literal':
    case 'indirect':
      return undefined;
    case 'local':
      return op.name ? `local:${blockId}.${stripIndices(op.name)}` : undefined;
    case 'address': {
      if (!op.address) return undefined;
      const tag = lk.tagsByAddress.get(op.address);
      return tag ? `tag:${tag}` : `addr:${op.address}`;
    }
    case 'db-member':
      if (!op.db || !op.name) return undefined;
      return `db:${findBlock(op.db, lk)?.name ?? op.db}.${stripIndices(op.name)}`;
    case 'block': {
      const b = findBlock(op.name ?? op.raw, lk);
      return b ? `block:${b.id}` : `block:${(op.name ?? op.raw).replace(/^"(.*)"$/, '$1')}`;
    }
    case 'symbol': {
      if (!op.name) return undefined;
      const tag = lk.tagsByName.get(op.name.toLowerCase());
      if (tag) return `tag:${tag}`;
      const head = op.name.split('.')[0]!;
      const b = findBlock(head, lk);
      if (b) {
        if (b.kind === 'DB' && op.name.includes('.')) return `db:${b.name}.${stripIndices(op.name.slice(head.length + 1))}`;
        return `block:${b.id}`;
      }
      return `tag:${stripIndices(op.name)}`;
    }
  }
  return undefined;
}

/**
 * Keys that can have a live value: global tags, DB members and absolute addresses.
 * Block-local variables (temp, FB statics without an instance) and blocks have no node of their own.
 */
export function isLiveKey(key: string | undefined): key is string {
  return !!key && /^(tag|db|addr):/.test(key);
}

/** Unique, sorted live keys of every network access of a block (what the open block shows). */
export function visibleKeys(block: Pick<Block, 'id' | 'networks' | 'protected' | 'kind'>, lk: KeyLookup): string[] {
  if (block.protected || block.kind === 'DB' || block.kind === 'UDT') return [];
  const out = new Set<string>();
  for (const n of block.networks) {
    for (const a of n.accesses) {
      if (a.unresolved) continue;
      const k = operandKey(a.operand, block.id, lk);
      if (isLiveKey(k)) out.add(k);
    }
  }
  return [...out].sort();
}
