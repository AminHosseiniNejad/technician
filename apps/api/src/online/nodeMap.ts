import type { NodeMapping, OnlineProtocol } from '@technician/api-contract';
import { parseAddress, type Block, type Member, type ProgramModel } from '@technician/program-model';

/**
 * Xref key -> the address the gateway reads, per protocol (GatewayInstructions.nodes[].nodeId).
 *
 * opcua: OPC UA node id on an S7-1500 (namespace "http://www.siemens.com/simatic-s7-opcua", index 3):
 *   PLC tag:    tag:Start_PB                    -> ns=3;s="Start_PB"
 *   DB member:  db:Plant_Data.Conveyor.Running  -> ns=3;s="Plant_Data"."Conveyor"."Running"
 *   Same convention as apps/plcsim/src/model.ts (duplicated here so the API imports nothing from the simulator
 *   or the OPC UA stack). Every tag and every leaf DB member gets a node id; whether the CPU really serves it
 *   is the gateway's export-vs-online check (GatewayStatus.missingNodes).
 *
 * webapi: S7-1500 Web API variable name (PlcProgram.Read), symbolic, optimized DBs included:
 *   tag:Start_PB -> "Start_PB"      db:Plant_Data.Conveyor.Running -> "Plant_Data".Conveyor.Running
 *   Members that are not plain identifiers are quoted ("Local/Remote"."Manual Mode"). Only elementary types; a
 *   byte array of up to 64 bytes (the program checksum) is `"DB".arr[0..7]`, read element by element.
 *
 * s7: absolute address with the S7 type, for S7comm read requests:
 *   tag:Start_PB (%I0.0, Bool) -> %I0.0:Bool     tag:Speed (%MW10, Int) -> %MW10:Int
 *   db:Plant_Data.Conveyor.Running -> %DB10.DBX4.1:Bool    db:X.Checksum (Array[0..7] of Byte) -> %DB5.DBB0:Byte[8]
 *   DB members get their offset from the standard S7 memory layout, so only DBs with a standard layout are mapped:
 *   every Classic DB, TIA DBs exported with <MemoryLayout>Standard</MemoryLayout>. Optimized DBs cannot be reached
 *   by PUT/GET at all. Timers, counters, peripheral and local data are not mapped.
 */
export const S7_NS = 3;

const quoteId = (name: string) => `"${name}"`;
export const nodeIdFor = (path: string[]) => `ns=${S7_NS};s=${path.map(quoteId).join('.')}`;

/** Unexpanded UDT / FB / Struct members have no single value node. */
function isLeafType(datatype: string): boolean {
  const t = datatype.trim();
  if (!t) return false;
  if (t.startsWith('"')) return false; // UDT or multi-instance not expanded
  if (/^(struct|fb\d+|sfb\d+)$/i.test(t)) return false;
  return true;
}

const SKIP_SECTIONS = new Set(['Temp', 'Constant', 'Return']);

export function buildNodeMap(model: ProgramModel, protocol: OnlineProtocol = 'opcua'): Map<string, NodeMapping> {
  if (protocol === 'webapi') return buildWebApiMap(model);
  if (protocol === 's7') return buildS7Map(model);
  const out = new Map<string, NodeMapping>();
  for (const t of model.tags) {
    if (!isLeafType(t.datatype)) continue;
    const key = `tag:${t.name}`;
    if (out.has(key)) continue;
    out.set(key, { key, label: t.address ? `${t.name} (${t.address})` : t.name, nodeId: nodeIdFor([t.name]), datatype: t.datatype });
  }
  for (const b of model.blocks) {
    if (b.kind !== 'DB') continue;
    const walk = (members: Member[], path: string[]) => {
      for (const m of members) {
        const p = [...path, m.name];
        if (m.members?.length) {
          walk(m.members, p);
          continue;
        }
        if (!isLeafType(m.datatype)) continue;
        const key = `db:${b.name}.${p.join('.')}`;
        if (out.has(key)) continue;
        out.set(key, { key, label: `"${b.name}".${p.join('.')}`, nodeId: nodeIdFor([b.name, ...p]), datatype: m.datatype });
      }
    };
    for (const s of b.interface) {
      if (SKIP_SECTIONS.has(s.section)) continue;
      walk(s.members, []);
    }
  }
  return out;
}

// ---------------------------------------------------------------- shared helpers

/** `"Name"` -> the UDT, or the FB of a multi-instance (its Input/Output/InOut/Static make up the instance data). */
function udtLookup(model: ProgramModel): (datatype: string) => Block | undefined {
  const udts = new Map<string, Block>();
  for (const b of model.blocks) if (b.kind === 'FB') udts.set(b.name.toLowerCase(), { ...b, interface: b.interface.filter((s) => !SKIP_SECTIONS.has(s.section)) });
  for (const b of model.blocks) if (b.kind === 'UDT') udts.set(b.name.toLowerCase(), b);
  return (datatype) => {
    const m = /^"([^"]+)"$/.exec(datatype.trim());
    return m ? udts.get(m[1]!.toLowerCase()) : undefined;
  };
}

/** Members of a struct / UDT member: the parser's inline expansion, else the UDT's own interface. */
function childrenOf(m: Member, udtOf: (dt: string) => Block | undefined): Member[] | undefined {
  if (m.members?.length) return m.members;
  if (/^struct$/i.test(m.datatype.trim())) return [];
  const u = udtOf(m.datatype);
  return u ? u.interface.flatMap((s) => s.members) : undefined;
}

const BYTE_ARRAY = /^array\s*\[\s*(-?\d+)\s*\.\.\s*(-?\d+)\s*\]\s*of\s*byte$/i;

// ---------------------------------------------------------------- Web API (symbolic)

const WEBAPI_ELEMENTARY = new Set(
  [
    'bool', 'byte', 'char', 'wchar', 'sint', 'usint', 'int', 'uint', 'word', 'dint', 'udint', 'dword', 'lint', 'ulint', 'lword',
    'real', 'lreal', 'time', 'ltime', 's5time', 'date', 'time_of_day', 'tod', 'ltime_of_day', 'ltod', 'date_and_time', 'dt', 'ldt',
  ],
);
const webapiElementary = (dt: string) => {
  const t = dt.trim().toLowerCase();
  return WEBAPI_ELEMENTARY.has(t) || /^w?string(\s*\[\s*\d+\s*\])?$/.test(t);
};
const plainIdent = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const webApiSegment = (s: string) => (plainIdent.test(s) ? s : quoteId(s.replace(/"/g, '')));
export const webApiName = (root: string, path: string[]) => [quoteId(root.replace(/"/g, '')), ...path.map(webApiSegment)].join('.');

function buildWebApiMap(model: ProgramModel): Map<string, NodeMapping> {
  const out = new Map<string, NodeMapping>();
  const udtOf = udtLookup(model);
  for (const t of model.tags) {
    if (!webapiElementary(t.datatype)) continue;
    const key = `tag:${t.name}`;
    if (!out.has(key)) out.set(key, { key, label: t.address ? `${t.name} (${t.address})` : t.name, nodeId: webApiName(t.name, []), datatype: t.datatype });
  }
  for (const b of model.blocks) {
    if (b.kind !== 'DB') continue;
    const walk = (members: Member[], path: string[], depth: number) => {
      if (depth > 12) return;
      for (const m of members) {
        const p = [...path, m.name];
        const key = `db:${b.name}.${p.join('.')}`;
        const label = `"${b.name}".${p.join('.')}`;
        const kids = childrenOf(m, udtOf);
        if (kids) {
          walk(kids, p, depth + 1);
          continue;
        }
        const ba = BYTE_ARRAY.exec(m.datatype.trim());
        if (ba) {
          const lo = Number(ba[1]);
          const hi = Number(ba[2]);
          if (hi >= lo && hi - lo < 64 && !out.has(key)) out.set(key, { key, label, nodeId: `${webApiName(b.name, p)}[${lo}..${hi}]`, datatype: m.datatype });
          continue;
        }
        if (!webapiElementary(m.datatype) || out.has(key)) continue;
        out.set(key, { key, label, nodeId: webApiName(b.name, p), datatype: m.datatype });
      }
    };
    for (const s of b.interface) if (!SKIP_SECTIONS.has(s.section)) walk(s.members, [], 0);
  }
  return out;
}

// ---------------------------------------------------------------- S7comm (absolute, standard layout)

/** S7 elementary types the gateway decodes: size in bytes (0 = one bit). */
const S7_SIZE: Record<string, number> = {
  Bool: 0, Byte: 1, Char: 1, SInt: 1, USInt: 1,
  Word: 2, Int: 2, UInt: 2, Date: 2, S5Time: 2,
  DWord: 4, DInt: 4, UDInt: 4, Real: 4, Time: 4, Time_Of_Day: 4,
  LReal: 8, LInt: 8, ULInt: 8, LWord: 8,
};
const S7_NAMES = new Map(Object.keys(S7_SIZE).map((k) => [k.toLowerCase(), k]));
S7_NAMES.set('tod', 'Time_Of_Day');

/** Canonical S7 type name of an elementary datatype, or undefined. */
export function s7Type(datatype: string): string | undefined {
  return S7_NAMES.get(datatype.trim().toLowerCase());
}

export interface S7Leaf {
  path: string[];
  byte: number;
  bit?: number;
  /** S7 type (S7_SIZE key) or 'Byte[n]' for a byte array. */
  type: string;
  datatype: string;
}

const even = (n: number) => n + (n % 2);

/** Datatypes the standard layout knows but the gateway does not decode (advance the offset, map nothing). */
function opaqueSize(dt: string): number | undefined {
  const t = dt.trim().toLowerCase();
  if (t === 'date_and_time' || t === 'dt') return 8;
  const s = /^string(?:\s*\[\s*(\d+)\s*\])?$/.exec(t);
  if (s) return (s[1] ? Number(s[1]) : 254) + 2;
  if (/^(ltime|ldt|ltod|ltime_of_day)$/.test(t)) return 8;
  return undefined;
}

/**
 * Leaves of a standard-layout DB with their absolute offsets (S7-300/400 rules, also used by S7-1200/1500 for
 * standard-access blocks): Bools pack into bits; Byte, Char, SInt, USInt start on the next byte; everything else,
 * structs and arrays start on an even byte; structs and arrays are padded to an even length.
 * At the first member whose size is unknown (e.g. an SFB timer instance) the layout stops: the members before it are
 * returned, nothing after it could be placed reliably.
 */
export function standardLayout(members: Member[], udtOf: (dt: string) => Block | undefined): S7Leaf[] {
  return layoutStruct(members, udtOf, 0)?.leaves ?? [];
}

/** Lay out members from offset 0; size = bytes used, padded to even (at least 2 for a struct). */
function layoutStruct(members: Member[], udtOf: (dt: string) => Block | undefined, depth: number): { leaves: S7Leaf[]; size: number } | undefined {
  if (depth > 12) return undefined;
  const leaves: S7Leaf[] = [];
  let byte = 0;
  let bit = 0; // next free bit in `byte` (0 = byte unused)
  const toByte = () => {
    if (bit) {
      byte += 1;
      bit = 0;
    }
  };
  const toWord = () => {
    toByte();
    byte = even(byte);
  };
  /** Size of one value of a non-array datatype: bits (Bool) or bytes. */
  const valueSize = (dt: string, kids: Member[] | undefined): { bits?: number; bytes?: number } | undefined => {
    const t = s7Type(dt);
    if (t) return S7_SIZE[t] === 0 ? { bits: 1 } : { bytes: S7_SIZE[t] };
    const o = opaqueSize(dt);
    if (o !== undefined) return { bytes: even(o) };
    const inner = kids ?? (/^struct$/i.test(dt.trim()) ? [] : udtOf(dt)?.interface.flatMap((x) => x.members));
    if (!inner) return undefined;
    const l = layoutStruct(inner, udtOf, depth + 1);
    return l ? { bytes: l.size } : undefined;
  };

  // top level: keep what was placed before an unknown member; nested: the whole struct is unknown
  const fail = () => (depth === 0 ? { leaves, size: -1 } : undefined);
  for (const m of members) {
    const path = [m.name];
    const dt = m.datatype.trim();
    const arr = /^array\s*\[(.+?)\]\s*of\s*(.+)$/i.exec(dt);
    if (arr) {
      let count = 1;
      for (const dim of arr[1]!.split(',')) {
        const r = /^\s*(-?\d+)\s*\.\.\s*(-?\d+)\s*$/.exec(dim);
        if (!r) return fail();
        count *= Number(r[2]) - Number(r[1]) + 1;
      }
      const el = valueSize(arr[2]!.trim(), m.members?.length ? m.members : undefined);
      if (!el || count <= 0) return fail();
      toWord();
      const start = byte;
      byte += el.bits ? Math.ceil(count / 8) : count * el.bytes!;
      if (BYTE_ARRAY.test(dt) && count <= 64) leaves.push({ path, byte: start, type: `Byte[${count}]`, datatype: m.datatype });
      byte = even(byte);
      continue;
    }
    const t = s7Type(dt);
    if (t) {
      if (S7_SIZE[t] === 0) {
        leaves.push({ path, byte, bit, type: t, datatype: m.datatype });
        if (++bit === 8) {
          byte += 1;
          bit = 0;
        }
      } else {
        if (S7_SIZE[t] === 1) toByte();
        else toWord();
        leaves.push({ path, byte, type: t, datatype: m.datatype });
        byte += S7_SIZE[t]!;
      }
      continue;
    }
    const o = opaqueSize(dt);
    if (o !== undefined) {
      toWord();
      byte += o;
      continue;
    }
    const kids = childrenOf(m, udtOf);
    if (!kids) return fail();
    const inner = layoutStruct(kids, udtOf, depth + 1);
    if (!inner) return fail();
    toWord();
    for (const l of inner.leaves) leaves.push({ ...l, path: [m.name, ...l.path], byte: byte + l.byte });
    byte += inner.size;
  }
  toByte();
  return { leaves, size: Math.max(even(byte), depth > 0 ? 2 : 0) };
}

/** True when a DB has the standard (absolute) layout PUT/GET can read. */
function isStandardDb(model: ProgramModel, b: Block): boolean {
  if (b.memoryLayout) return b.memoryLayout === 'standard';
  return model.source.tool === 'step7-classic';
}

const S7_AREAS = new Set(['I', 'Q', 'M', 'DB']);

/** `%DB10.DBX4.1`, `%DB10.DBW4`, `%MW4`, `%I0.0` for a leaf type. */
function s7Address(area: string, db: number | undefined, byte: number, bit: number | undefined, type: string): string {
  const size = type.startsWith('Byte[') ? 1 : S7_SIZE[type]!;
  const w = size === 0 ? 'X' : size === 2 ? 'W' : size === 4 ? 'D' : 'B';
  const pos = size === 0 ? `${byte}.${bit ?? 0}` : `${byte}`;
  return area === 'DB' ? `%DB${db}.DB${w}${pos}` : `%${area}${w === 'X' ? '' : w}${pos}`;
}

function buildS7Map(model: ProgramModel): Map<string, NodeMapping> {
  const out = new Map<string, NodeMapping>();
  const udtOf = udtLookup(model);
  for (const t of model.tags) {
    const type = s7Type(t.datatype);
    const a = t.address ? parseAddress(t.address) : undefined;
    if (!type || !a || !S7_AREAS.has(a.area) || (a.area === 'DB' && a.db === undefined)) continue;
    const size = S7_SIZE[type]!;
    const fits = size === 0 ? a.width === 'X' : size === 8 ? a.width === 'B' || a.width === 'D' : (a.width === 'B' ? 1 : a.width === 'W' ? 2 : a.width === 'D' ? 4 : -1) === size;
    if (!fits) continue;
    const key = `tag:${t.name}`;
    if (out.has(key)) continue;
    const nodeId = `${s7Address(a.area, a.db, a.byte, a.bit, type)}:${type}`;
    out.set(key, { key, label: `${t.name} (${t.address})`, nodeId, datatype: t.datatype });
  }
  for (const b of model.blocks) {
    if (b.kind !== 'DB' || b.number === undefined || !isStandardDb(model, b)) continue;
    const members = b.interface.filter((s) => !SKIP_SECTIONS.has(s.section)).flatMap((s) => s.members);
    for (const l of standardLayout(members, udtOf)) {
      const key = `db:${b.name}.${l.path.join('.')}`;
      if (out.has(key)) continue;
      const nodeId = `${s7Address('DB', b.number, l.byte, l.bit, l.type)}:${l.type}`;
      out.set(key, { key, label: `"${b.name}".${l.path.join('.')} (${nodeId.split(':')[0]})`, nodeId, datatype: l.datatype });
    }
  }
  return out;
}

const cache = new WeakMap<ProgramModel, Map<OnlineProtocol, Map<string, NodeMapping>>>();

/** Node map of a (cached, immutable) program model for one protocol. */
export function nodeMapFor(model: ProgramModel, protocol: OnlineProtocol = 'opcua'): Map<string, NodeMapping> {
  let byProtocol = cache.get(model);
  if (!byProtocol) cache.set(model, (byProtocol = new Map()));
  let m = byProtocol.get(protocol);
  if (!m) byProtocol.set(protocol, (m = buildNodeMap(model, protocol)));
  return m;
}
