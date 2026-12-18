import {
  addressesOverlap,
  normalizeAddress,
  parseAddress,
  parseBlockRef,
  type Block,
  type Member,
  type Operand,
  type ParsedAddress,
  type ProgramModel,
  type Tag,
} from '@technician/program-model';
import type { XrefKey, XrefLocation, XrefResult, XrefTarget } from '@technician/api-contract';

/**
 * Index of every operand access in one program version.
 * Keys (see api-contract XrefKey):
 *   tag:<name>  addr:<address>  db:<db name>.<path>  local:<blockId>.<path>  block:<blockId>
 */
export interface XrefIndex {
  model: ProgramModel;
  blocksById: Map<string, Block>;
  /** Exact-key locations. */
  locations: Map<XrefKey, XrefLocation[]>;
  /** Every unresolved place ("may write here"), in program order. */
  unresolved: XrefLocation[];
  keyFor(operand: Operand, blockId: string): XrefKey | undefined;
  findBlock(ref: string): Block | undefined;
  target(key: XrefKey): XrefTarget | undefined;
  xref(key: XrefKey): XrefResult | undefined;
  resolve(raw: string, blockId: string): XrefTarget | undefined;
}

/** "arr[3].x" -> "arr.x": array indices do not split cross-reference keys. */
function stripIndices(path: string): string {
  return path.replace(/\[[^\]]*\]/g, '');
}

export function buildIndex(model: ProgramModel): XrefIndex {
  const blocksById = new Map(model.blocks.map((b) => [b.id, b]));
  const blocksByName = new Map<string, Block>();
  for (const b of model.blocks) blocksByName.set(b.name.toLowerCase(), b);

  const tagsByName = new Map<string, Tag>();
  const tagsByAddress = new Map<string, Tag>();
  for (const t of model.tags) {
    tagsByName.set(t.name.toLowerCase(), t);
    if (t.address && !tagsByAddress.has(t.address)) tagsByAddress.set(t.address, t);
  }

  function findBlock(ref: string): Block | undefined {
    const clean = ref.trim().replace(/^"(.*)"$/, '$1');
    const br = parseBlockRef(clean);
    if (br) return blocksById.get(`${br.kind}${br.number}`);
    return blocksById.get(clean) ?? blocksByName.get(clean.toLowerCase());
  }

  function dbName(db: string): string {
    return findBlock(db)?.name ?? db;
  }

  function keyFor(op: Operand, blockId: string): XrefKey | undefined {
    switch (op.kind) {
      case 'literal':
      case 'indirect':
        return undefined;
      case 'local': {
        if (!op.name) return undefined;
        return `local:${blockId}.${stripIndices(op.name)}`;
      }
      case 'address': {
        if (!op.address) return undefined;
        const tag = tagsByAddress.get(op.address);
        return tag ? `tag:${tag.name}` : `addr:${op.address}`;
      }
      case 'db-member':
        if (!op.db || !op.name) return undefined;
        return `db:${dbName(op.db)}.${stripIndices(op.name)}`;
      case 'block': {
        const b = findBlock(op.name ?? op.raw);
        return b ? `block:${b.id}` : `block:${(op.name ?? op.raw).replace(/^"(.*)"$/, '$1')}`;
      }
      case 'symbol': {
        if (!op.name) return undefined;
        const tag = tagsByName.get(op.name.toLowerCase());
        if (tag) return `tag:${tag.name}`;
        const head = op.name.split('.')[0]!;
        const b = findBlock(head);
        if (b) {
          if (b.kind === 'DB' && op.name.includes('.')) {
            return `db:${b.name}.${stripIndices(op.name.slice(head.length + 1))}`;
          }
          return `block:${b.id}`;
        }
        return `tag:${stripIndices(op.name)}`;
      }
    }
  }

  const locations = new Map<XrefKey, XrefLocation[]>();
  const unresolved: XrefLocation[] = [];
  const keyAddress = new Map<XrefKey, ParsedAddress>();

  for (const block of model.blocks) {
    for (const net of block.networks) {
      for (const acc of net.accesses) {
        const loc: XrefLocation = {
          blockId: block.id,
          blockName: block.name,
          network: net.index,
          networkTitle: net.title,
          language: net.language,
          kind: acc.kind,
          line: acc.line,
          part: acc.part,
          raw: acc.operand.raw,
          unresolved: acc.unresolved || acc.operand.kind === 'indirect' || undefined,
          note: acc.note,
        };
        if (loc.unresolved) unresolved.push(loc);
        const key = keyFor(acc.operand, block.id);
        if (!key) continue;
        let list = locations.get(key);
        if (!list) locations.set(key, (list = []));
        list.push(loc);
        if (acc.operand.kind === 'address' && acc.operand.address && !keyAddress.has(key)) {
          const pa = parseAddress(acc.operand.address);
          if (pa) keyAddress.set(key, pa);
        }
      }
    }
  }
  // Tags with addresses take part in overlap checks even if only used by symbol.
  for (const t of model.tags) {
    const key = `tag:${t.name}`;
    if (t.address && !keyAddress.has(key)) {
      const pa = parseAddress(t.address);
      if (pa) keyAddress.set(key, pa);
    }
  }

  function target(key: XrefKey): XrefTarget | undefined {
    const sep = key.indexOf(':');
    const kind = key.slice(0, sep);
    const rest = key.slice(sep + 1);
    switch (kind) {
      case 'tag': {
        const tag = tagsByName.get(rest.toLowerCase());
        return {
          key,
          kind: 'tag',
          label: tag?.address ? `${tag.name} (${tag.address})` : (tag?.name ?? rest),
          datatype: tag?.datatype,
          comment: tag?.comment,
        };
      }
      case 'addr':
        return { key, kind: 'address', label: rest };
      case 'db': {
        const dot = rest.indexOf('.');
        const db = findBlock(rest.slice(0, dot));
        const member = db ? findMember(db, rest.slice(dot + 1), udtOf) : undefined;
        return { key, kind: 'db-member', label: `"${rest.slice(0, dot)}".${rest.slice(dot + 1)}`, datatype: member?.datatype, comment: member?.comment };
      }
      case 'local': {
        const dot = rest.indexOf('.');
        const block = blocksById.get(rest.slice(0, dot));
        const path = rest.slice(dot + 1);
        const member = block ? findMember(block, path, udtOf) : undefined;
        return { key, kind: 'local', label: `#${path} (${block?.name ?? rest.slice(0, dot)})`, datatype: member?.datatype, comment: member?.comment };
      }
      case 'block': {
        const b = blocksById.get(rest);
        return { key, kind: 'block', label: b ? `${b.id} ${b.name}` : rest, comment: b?.title ?? b?.comment };
      }
      case 'udt': {
        const dot = rest.indexOf('.');
        if (dot < 0) return undefined;
        const udt = udtBlock(rest.slice(0, dot));
        if (!udt) return undefined;
        const path = rest.slice(dot + 1);
        const member = findMember(udt, path, udtOf);
        if (!member) return undefined;
        return { key, kind: 'udt-member', label: `"${udt.name}".${path}`, datatype: member.datatype, comment: member.comment };
      }
      default:
        return undefined;
    }
  }

  // ---- PLC data types (UDT): where each type is instantiated, as db:/local: key prefixes
  const udtsByName = new Map<string, Block>();
  for (const b of model.blocks) if (b.kind === 'UDT') udtsByName.set(b.name.toLowerCase(), b);
  function udtBlock(name: string): Block | undefined {
    return udtsByName.get(name.replace(/^"(.*)"$/, '$1').toLowerCase());
  }
  /** `"typeMotor"`, `Array[1..5] of "typeMotor"` -> the UDT block. */
  function udtOf(datatype: string | undefined): Block | undefined {
    const m = /"([^"]+)"\s*$/.exec(datatype ?? '');
    return m ? udtBlock(m[1]!) : undefined;
  }
  let udtInstances: Map<Block, string[]> | undefined;
  function instancesOf(udt: Block): string[] {
    if (!udtInstances) {
      udtInstances = new Map();
      const found = udtInstances;
      const walk = (members: Member[], prefix: string, seen: Set<Block>) => {
        for (const m of members) {
          const path = `${prefix}.${m.name}`;
          const u = udtOf(m.datatype);
          if (u && !seen.has(u)) {
            let list = found.get(u);
            if (!list) found.set(u, (list = []));
            list.push(path);
            // Walk the type's own members (nested types); the parser may or may not have expanded them inline.
            walk(u.interface.flatMap((s) => s.members), path, new Set([...seen, u]));
          } else if (m.members?.length) {
            walk(m.members, path, seen);
          }
        }
      };
      for (const b of model.blocks) {
        if (b.kind === 'UDT') continue;
        const prefix = b.kind === 'DB' ? `db:${b.name}` : `local:${b.id}`;
        walk(
          b.interface.flatMap((s) => s.members),
          prefix,
          new Set(),
        );
      }
    }
    return udtInstances.get(udt) ?? [];
  }

  /** Locations of the key's sub-members (`db:X.Motor` -> `db:X.Motor.Run`, ...). */
  function childLocations(key: XrefKey): XrefLocation[] {
    const out: XrefLocation[] = [];
    const prefix = `${key}.`;
    for (const [k, locs] of locations) if (k.startsWith(prefix)) out.push(...locs);
    return out;
  }

  /** Accesses of a whole enclosing structure (or the whole DB), which include this member. */
  function parentLocations(key: XrefKey): XrefLocation[] {
    const m = /^(db|local):(.*)$/.exec(key);
    if (!m) return [];
    const out: XrefLocation[] = [];
    let k = key;
    for (let dot = k.lastIndexOf('.'); dot > m[1]!.length + 1; dot = k.lastIndexOf('.')) {
      k = k.slice(0, dot);
      if (!k.includes('.')) break;
      for (const loc of locations.get(k) ?? []) out.push({ ...loc, overlap: true, note: loc.note ?? 'whole structure' });
    }
    if (m[1] === 'db') {
      const db = findBlock(m[2]!.slice(0, m[2]!.indexOf('.')));
      for (const loc of (db && locations.get(`block:${db.id}`)) ?? []) {
        if (loc.kind !== 'call') out.push({ ...loc, overlap: true, note: loc.note ?? 'whole DB' });
      }
    }
    return out;
  }

  function udtXref(key: XrefKey, t: XrefTarget): XrefResult {
    const rest = key.slice(4);
    const dot = rest.indexOf('.');
    const udt = udtBlock(rest.slice(0, dot))!;
    const path = rest.slice(dot + 1);
    const out: XrefLocation[] = [];
    for (const inst of instancesOf(udt)) {
      const k = `${inst}.${path}`;
      const via = inst.replace(/^db:([^.]*)/, '"$1"').replace(/^local:([^.]*)\./, '#');
      for (const loc of [...(locations.get(k) ?? []), ...childLocations(k)]) out.push({ ...loc, note: loc.note ?? `via ${via}` });
    }
    return { target: t, locations: out.sort(byPlace) };
  }

  function xref(key: XrefKey): XrefResult | undefined {
    const t = target(key);
    if (!t) return undefined;
    if (t.kind === 'udt-member') return udtXref(key, t);
    const exact = [...(locations.get(key) ?? []), ...childLocations(key)];
    const overlaps: XrefLocation[] = parentLocations(key);
    const own = keyAddress.get(key);
    if (own) {
      for (const [otherKey, addr] of keyAddress) {
        if (otherKey === key || !addressesOverlap(own, addr)) continue;
        for (const loc of locations.get(otherKey) ?? []) overlaps.push({ ...loc, overlap: true });
      }
    }
    // `x AT y` overlays: x and y are the same memory, so each one's accesses count for the other.
    for (const rk of overlayKeys(key)) {
      for (const [k, locs] of locations) {
        if (k === rk || k.startsWith(`${rk}.`)) for (const loc of locs) overlaps.push({ ...loc, overlap: true, note: loc.note ?? 'AT overlay' });
      }
    }
    if (!exact.length && !overlaps.length && !keyExists(key)) return undefined;
    return { target: t, locations: [...exact, ...overlaps].sort(byPlace) };
  }

  /** Keys of members that share memory with the key's top-level member through `AT`. */
  function overlayKeys(key: XrefKey): string[] {
    const m = /^(local|db):([^.]+)\.([^.]+)/.exec(key);
    if (!m) return [];
    const [, kind, owner, name] = m as unknown as [string, string, string, string];
    const block = kind === 'local' ? blocksById.get(owner) : findBlock(owner);
    if (!block) return [];
    const members = block.interface.flatMap((s) => s.members);
    const self = members.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!self) return [];
    const base = (self.at ?? self.name).toLowerCase();
    return members
      .filter((x) => x !== self && (x.name.toLowerCase() === base || x.at?.toLowerCase() === base))
      .map((x) => `${kind}:${owner}.${x.name}`);
  }

  function keyExists(key: XrefKey): boolean {
    if (locations.has(key)) return true;
    if (key.startsWith('tag:')) return tagsByName.has(key.slice(4).toLowerCase());
    if (key.startsWith('block:')) return blocksById.has(key.slice(6));
    // A declared member with no uses still has a (empty) cross-reference.
    const m = /^(db|local):([^.]+)\.(.+)$/.exec(key);
    if (m) {
      const owner = m[1] === 'db' ? findBlock(m[2]!) : blocksById.get(m[2]!);
      return !!owner && !!findMember(owner, m[3]!, udtOf);
    }
    return false;
  }

  function resolve(raw: string, blockId: string): XrefTarget | undefined {
    // Prefer the exact operand recorded in this block (keeps the parser's classification).
    const block = blocksById.get(blockId);
    if (block) {
      for (const net of block.networks) {
        for (const acc of net.accesses) {
          if (acc.operand.raw === raw) {
            const key = keyFor(acc.operand, blockId);
            return key ? target(key) : undefined;
          }
        }
      }
    }
    const op = quickClassify(raw);
    const key = op && keyFor(op, blockId);
    return key && keyExists(key) ? target(key) : undefined;
  }

  return { model, blocksById, locations, unresolved, keyFor, findBlock, target, xref, resolve };
}

function byPlace(a: XrefLocation, b: XrefLocation): number {
  return a.blockId.localeCompare(b.blockId, 'en', { numeric: true }) || a.network - b.network || (a.line ?? 0) - (b.line ?? 0);
}

/** Member at a dotted path; `typeOf` lets the walk continue into PLC data types the parser did not expand inline. */
function findMember(block: Block, path: string, typeOf?: (datatype: string | undefined) => Block | undefined) {
  const parts = stripIndices(path).split('.');
  for (const section of block.interface) {
    let members = section.members;
    let found: Member | undefined;
    for (const p of parts) {
      found = members.find((m) => m.name.toLowerCase() === p.toLowerCase());
      if (!found) break;
      members = found.members?.length ? found.members : (typeOf?.(found.datatype)?.interface.flatMap((s) => s.members) ?? []);
    }
    if (found) return found;
  }
  return undefined;
}

/** Minimal classification for raw text typed or tapped in the UI. */
function quickClassify(rawInput: string): Operand | undefined {
  const raw = rawInput.trim();
  if (!raw) return undefined;
  if (raw.startsWith('#')) return { raw, kind: 'local', name: raw.slice(1).replace(/"/g, '') };
  const address = normalizeAddress(raw);
  if (address) return { raw, kind: 'address', address };
  const br = parseBlockRef(raw);
  if (br) return { raw, kind: 'block', name: `${br.kind}${br.number}` };
  const m = /^"([^"]+)"(?:\.(.+))?$/.exec(raw);
  if (m) {
    return m[2] ? { raw, kind: 'db-member', db: m[1], name: m[2].replace(/"/g, '') } : { raw, kind: 'symbol', name: m[1] };
  }
  return { raw, kind: 'symbol', name: raw };
}
