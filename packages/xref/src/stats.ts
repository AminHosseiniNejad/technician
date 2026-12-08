import type { BlockKind, ProgramModel } from '@technician/program-model';
import type { VersionStats } from '@technician/api-contract';

export function versionStats(model: ProgramModel): VersionStats {
  const blocksByKind: Partial<Record<BlockKind, number>> = {};
  let networks = 0;
  let unresolved = 0;
  for (const b of model.blocks) {
    blocksByKind[b.kind] = (blocksByKind[b.kind] ?? 0) + 1;
    networks += b.networks.length;
    for (const n of b.networks) for (const a of n.accesses) if (a.unresolved || a.operand.kind === 'indirect') unresolved++;
  }
  const diagnostics = { info: 0, warning: 0, error: 0 };
  for (const d of model.diagnostics) diagnostics[d.severity]++;
  return {
    blocks: model.blocks.length,
    blocksByKind,
    networks,
    tags: model.tags.length,
    hardware: model.hardware.length,
    alarms: model.alarms.length,
    unresolved,
    protectedBlocks: model.blocks.filter((b) => b.protected).length,
    safetyBlocks: model.blocks.filter((b) => b.safety).length,
    diagnostics,
  };
}
