/**
 * XrefKey of an operand on the client (same rules as @technician/xref keyFor) and the keys a block
 * shows, so that online mode subscribes only to what is visible in the open block. Pure.
 */
import type { Block, BlockSummary, InterfaceSection, Member, Operand, TagList } from '@technician/api-contract';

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

/** Interface sections an FB keeps in its instance DB (Temp and Constant have no memory there). */
export const INSTANCE_SECTIONS: ReadonlySet<string> = new Set(['Input', 'Output', 'InOut', 'Static']);

/** Most values one open data block subscribes to (the gateway's default item budget is 200 for the whole machine). */
export const MAX_DB_LIVE = 150;

/** Dotted paths of the leaf members (no children) of interface sections, in declaration order. */
export function leafPaths(sections: InterfaceSection[], only?: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const walk = (m: Member, path: string) => {
    if (m.members?.length) for (const k of m.members) walk(k, `${path}.${k.name}`);
    else out.push(stripIndices(path));
  };
  for (const s of sections) if (!only || only.has(s.section)) for (const m of s.members) walk(m, m.name);
  return out;
}

/** Names of the FB's members that live in its instance DB. */
function instanceMembers(block: Pick<Block, 'interface'>): Set<string> {
  return new Set(block.interface.filter((s) => INSTANCE_SECTIONS.has(s.section)).flatMap((s) => s.members.map((m) => m.name)));
}

/**
 * Block-local key -> key in the chosen instance DB: `local:FB10.Speed` -> `db:Motor1_DB.Speed` when Speed is an
 * input, output, in-out or static of the FB. Every other key is returned unchanged.
 */
export function instanceKey(key: string | undefined, block: Pick<Block, 'id' | 'interface'>, instanceDb: string | undefined): string | undefined {
  const prefix = `local:${block.id}.`;
  if (!key || !instanceDb || !key.startsWith(prefix)) return key;
  const path = key.slice(prefix.length);
  return instanceMembers(block).has(path.split('.')[0]!) ? `db:${instanceDb}.${path}` : key;
}

/**
 * Live keys of an open block: a data block's member values (at most MAX_DB_LIVE, `total` says how many it has),
 * or a code block's network operands, with the FB's own members read from the chosen instance DB.
 */
export function blockLiveKeys(
  block: Pick<Block, 'id' | 'name' | 'kind' | 'networks' | 'protected' | 'interface'>,
  lk: KeyLookup,
  instanceDb?: string,
): { keys: string[]; total: number } {
  if (block.kind === 'UDT') return { keys: [], total: 0 };
  if (block.kind === 'DB') {
    const all = [...new Set(leafPaths(block.interface).map((p) => `db:${block.name}.${p}`))];
    return { keys: all.slice(0, MAX_DB_LIVE), total: all.length };
  }
  const out = new Set(visibleKeys(block, lk));
  if (instanceDb && !block.protected) {
    for (const n of block.networks)
      for (const a of n.accesses) {
        if (a.unresolved) continue;
        const k = instanceKey(operandKey(a.operand, block.id, lk), block, instanceDb);
        if (isLiveKey(k)) out.add(k);
      }
  }
  // the FB's interface members in the instance DB (the interface table shows them), within the same cap
  const members = instanceDb && !block.protected ? leafPaths(block.interface, INSTANCE_SECTIONS).map((p) => `db:${instanceDb}.${p}`) : [];
  const extra = [...new Set(members)].filter((k) => !out.has(k));
  const keys = [...out, ...extra.slice(0, Math.max(0, MAX_DB_LIVE - out.size))].sort();
  return { keys, total: out.size + extra.length };
}

/** Instance DBs of an FB, by its id or name (TIA names the FB, Classic exports may give FB10). */
export function instancesOf(fb: Pick<BlockSummary, 'id' | 'name'>, blocks: Pick<BlockSummary, 'id' | 'kind' | 'name' | 'instanceOf'>[]): string[] {
  const ids = new Set([fb.id.toUpperCase(), fb.name.toUpperCase()]);
  return blocks
    .filter((b) => b.kind === 'DB' && b.instanceOf && ids.has(b.instanceOf.replace(/^"(.*)"$/, '$1').toUpperCase()))
    .map((b) => b.name)
    .sort((a, b) => a.localeCompare(b));
}
