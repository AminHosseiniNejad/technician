import type { NodeMapping } from '@technician/api-contract';
import type { Member, ProgramModel } from '@technician/program-model';

/**
 * Xref key -> OPC UA node id on an S7-1500 (namespace "http://www.siemens.com/simatic-s7-opcua", index 3):
 *   PLC tag:    tag:Start_PB                    -> ns=3;s="Start_PB"
 *   DB member:  db:Plant_Data.Conveyor.Running  -> ns=3;s="Plant_Data"."Conveyor"."Running"
 * Same convention as apps/plcsim/src/model.ts (duplicated here so the API imports nothing from the simulator
 * or the OPC UA stack). Every tag and every leaf DB member gets a node id; whether the CPU really serves it
 * is the gateway's export-vs-online check (GatewayStatus.missingNodes).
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

export function buildNodeMap(model: ProgramModel): Map<string, NodeMapping> {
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
      if (s.section === 'Temp' || s.section === 'Constant' || s.section === 'Return') continue;
      walk(s.members, []);
    }
  }
  return out;
}

const cache = new WeakMap<ProgramModel, Map<string, NodeMapping>>();

/** Node map of a (cached, immutable) program model. */
export function nodeMapFor(model: ProgramModel): Map<string, NodeMapping> {
  let m = cache.get(model);
  if (!m) cache.set(model, (m = buildNodeMap(model)));
  return m;
}
