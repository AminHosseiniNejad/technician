/**
 * Address-space model of the simulated S7-1500, built from the demo machine's TIA export.
 *
 * Node ids follow the S7-1500 OPC UA server convention (namespace "http://www.siemens.com/simatic-s7-opcua",
 * index 3 on a real CPU):
 *   PLC tag:    ns=3;s="Start_PB"
 *   DB member:  ns=3;s="Plant_Data"."Conveyor"."Running"
 * The xref key of each node (tag:Name / db:DB.member.path) is kept next to it so tests and the gateway
 * can map between the two.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseExport } from '@technician/parser';
import type { Member, ProgramModel } from '@technician/program-model';

export const S7_NAMESPACE_URI = 'http://www.siemens.com/simatic-s7-opcua';

/**
 * S7 types the simulator serves. TIA Time is a 32-bit ms value, served as DInt. ByteArray = Array[0..n] of Byte
 * (served as one Byte[] node, like the S7-1500 does for a whole array; used by "Technician_Checksum").
 */
export type SimType = 'Bool' | 'Int' | 'DInt' | 'Real' | 'Word' | 'ByteArray';

export type SimFolder = 'Inputs' | 'Outputs' | 'Memory' | 'DataBlocksGlobal' | 'DataBlocksInstance';

export interface SimVariable {
  /** Xref key: tag:Start_PB, db:Plant_Data.Conveyor.Running */
  key: string;
  /** Identifier part of the node id, e.g. `"Plant_Data"."Conveyor"."Running"`. */
  identifier: string;
  /** Path from the folder: ["Plant_Data", "Conveyor", "Running"]; browse names = these names. */
  path: string[];
  folder: SimFolder;
  type: SimType;
  initial: boolean | number;
  /** ByteArray only: number of bytes. */
  length?: number;
  comment?: string;
}

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_FIXTURE_DIR = resolve(here, '../../../fixtures/tia/conveyor-pump-line');

export function loadFixtureModel(dir = DEFAULT_FIXTURE_DIR): ProgramModel {
  const files: { path: string; data: Uint8Array }[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else files.push({ path: relative(dir, p).split(sep).join('/'), data: readFileSync(p) });
    }
  };
  walk(dir);
  return parseExport(files);
}

const BYTE_ARRAY = /^array\s*\[\s*0\s*\.\.\s*(\d+)\s*\]\s*of\s*byte$/i;

function simType(datatype: string): SimType | undefined {
  if (BYTE_ARRAY.test(datatype.trim())) return 'ByteArray';
  switch (datatype.trim().toLowerCase()) {
    case 'bool': return 'Bool';
    case 'int': return 'Int';
    case 'dint':
    case 'time': return 'DInt';
    case 'real': return 'Real';
    case 'word': return 'Word';
    default: return undefined;
  }
}

function initialValue(type: SimType, initial?: string): boolean | number {
  if (type === 'Bool') return initial?.trim().toLowerCase() === 'true';
  if (initial !== undefined) {
    const n = Number(initial.replace(/^T#/i, '').replace(/ms$/i, ''));
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

export const quoteId = (name: string) => `"${name}"`;

/** Every servable variable of the export (tags + global and instance DB members), in a stable order. */
export function buildVariables(model: ProgramModel): SimVariable[] {
  const out: SimVariable[] = [];
  for (const t of model.tags) {
    const type = simType(t.datatype);
    if (!type) continue;
    const a = (t.address ?? '').replace(/^%/, '').toUpperCase();
    const folder: SimFolder = a.startsWith('I') || a.startsWith('E') ? 'Inputs' : a.startsWith('Q') || a.startsWith('A') ? 'Outputs' : 'Memory';
    out.push({ key: `tag:${t.name}`, identifier: quoteId(t.name), path: [t.name], folder, type, initial: initialValue(type), comment: t.comment });
  }
  for (const b of model.blocks) {
    if (b.kind !== 'DB') continue;
    const folder: SimFolder = b.instanceOf ? 'DataBlocksInstance' : 'DataBlocksGlobal';
    const walk = (members: Member[], path: string[]) => {
      for (const m of members) {
        const p = [...path, m.name];
        if (m.members?.length) {
          walk(m.members, p);
          continue;
        }
        const type = simType(m.datatype);
        if (!type) continue;
        out.push({
          key: `db:${b.name}.${p.join('.')}`,
          identifier: [b.name, ...p].map(quoteId).join('.'),
          path: [b.name, ...p],
          folder,
          type,
          initial: initialValue(type, m.initial),
          ...(type === 'ByteArray' ? { length: Number(BYTE_ARRAY.exec(m.datatype.trim())![1]) + 1 } : {}),
          comment: m.comment,
        });
      }
    };
    for (const s of b.interface) {
      if (s.section === 'Temp' || s.section === 'Constant' || s.section === 'Return') continue;
      walk(s.members, []);
    }
  }
  return out;
}
