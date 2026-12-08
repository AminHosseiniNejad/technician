import type { Block, Endpoint, InterfaceSection, Member, Network, Part, ProgramModel } from '@technician/program-model';
import type { BlockDiff, BlockDiffSummary, DiffStatus } from '@technician/api-contract';

/**
 * Block-level comparison of two program versions. `after` is the newer version.
 * Networks are compared by position; graph networks through a canonical text form
 * so the UI can show a line diff for LAD/FBD too.
 */
export function diffVersions(after: ProgramModel, before: ProgramModel): BlockDiffSummary[] {
  const a = new Map(after.blocks.map((b) => [b.id, b]));
  const b = new Map(before.blocks.map((x) => [x.id, x]));
  const out: BlockDiffSummary[] = [];

  for (const [id, blk] of a) {
    const old = b.get(id);
    if (!old) {
      out.push({ blockId: id, name: blk.name, kind: blk.kind, status: 'added' });
      continue;
    }
    out.push(summarize(blk, old));
  }
  for (const [id, old] of b) {
    if (!a.has(id)) out.push({ blockId: id, name: old.name, kind: old.kind, status: 'removed' });
  }
  const order: Record<DiffStatus, number> = { changed: 0, added: 1, removed: 2, unchanged: 3 };
  return out.sort((x, y) => order[x.status] - order[y.status] || x.blockId.localeCompare(y.blockId, 'en', { numeric: true }));
}

function summarize(after: Block, before: Block): BlockDiffSummary {
  const interfaceChanged = interfaceText(after) !== interfaceText(before);
  const n = Math.min(after.networks.length, before.networks.length);
  const networksChanged: number[] = [];
  for (let i = 0; i < n; i++) {
    if (networkText(after.networks[i]!) !== networkText(before.networks[i]!)) networksChanged.push(after.networks[i]!.index);
  }
  const networksAdded = Math.max(0, after.networks.length - before.networks.length);
  const networksRemoved = Math.max(0, before.networks.length - after.networks.length);
  const headerChanged = after.name !== before.name || after.title !== before.title || after.protected !== before.protected;
  const changed = interfaceChanged || networksChanged.length > 0 || networksAdded > 0 || networksRemoved > 0 || headerChanged;
  return {
    blockId: after.id,
    name: after.name,
    kind: after.kind,
    status: changed ? 'changed' : 'unchanged',
    ...(changed ? { interfaceChanged, networksChanged, networksAdded, networksRemoved } : {}),
  };
}

export function diffBlock(after: ProgramModel, before: ProgramModel, blockId: string): BlockDiff | undefined {
  const a = after.blocks.find((b) => b.id === blockId);
  const b = before.blocks.find((x) => x.id === blockId);
  if (!a && !b) return undefined;
  const status: DiffStatus = !b ? 'added' : !a ? 'removed' : summarize(a, b).status;
  const count = Math.max(a?.networks.length ?? 0, b?.networks.length ?? 0);
  const networks: BlockDiff['networks'] = [];
  for (let i = 0; i < count; i++) {
    const na = a?.networks[i];
    const nb = b?.networks[i];
    const ta = na ? networkText(na) : '';
    const tb = nb ? networkText(nb) : '';
    networks.push({
      index: na?.index ?? nb!.index,
      title: na?.title ?? nb?.title,
      status: !nb ? 'added' : !na ? 'removed' : ta === tb ? 'unchanged' : 'changed',
      before: tb,
      after: ta,
    });
  }
  return {
    blockId,
    status,
    interface: { before: b ? interfaceText(b) : '', after: a ? interfaceText(a) : '' },
    networks,
  };
}

// ---------------------------------------------------------------- canonical text

export function interfaceText(block: Block): string {
  const lines: string[] = [];
  const header = [block.title && `TITLE ${block.title}`, block.protected && 'KNOW_HOW_PROTECT', block.instanceOf && `INSTANCE OF ${block.instanceOf}`]
    .filter(Boolean)
    .join('\n');
  if (header) lines.push(header);
  for (const s of block.interface) lines.push(...sectionText(s));
  return lines.join('\n');
}

function sectionText(s: InterfaceSection): string[] {
  const out = [`${s.section.toUpperCase()}`];
  const walk = (ms: Member[], depth: number) => {
    for (const m of ms) {
      const init = m.initial !== undefined ? ` := ${m.initial}` : '';
      const comment = m.comment ? `  // ${m.comment}` : '';
      out.push(`${'  '.repeat(depth)}${m.name} : ${m.datatype}${init}${comment}`);
      if (m.members?.length) walk(m.members, depth + 1);
    }
  };
  walk(s.members, 1);
  return out;
}

/** Canonical text of a network: source text, or a netlist for LAD/FBD. */
export function networkText(net: Network): string {
  const title = net.title ? `// ${net.title}\n` : '';
  if (net.body.kind === 'text') {
    return title + net.body.text.split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).join('\n').trim();
  }
  const { parts, wires } = net.body;
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const p of parts) {
    const base = partName(p);
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    labels.set(p.uid, n > 1 ? `${base}#${n}` : base);
  }
  const ep = (e: Endpoint): string => {
    switch (e.kind) {
      case 'powerrail':
        return 'POWERRAIL';
      case 'openbranch':
        return 'OPEN';
      case 'operand':
        return e.operand.raw;
      case 'pin':
        return `${labels.get(e.part) ?? e.part}.${e.pin}`;
    }
  };
  const lines = wires.map((w) => `${ep(w.from)} -> ${w.to.map(ep).sort().join(', ')}`).sort();
  return title + lines.join('\n');
}

function partName(p: Part): string {
  const neg = p.negated ? 'NOT ' : '';
  if (p.name === 'Call' && p.call) return `${neg}CALL ${p.call.block}${p.call.instance ? ` [${p.call.instance.raw}]` : ''}`;
  const tv = p.templateValues && Object.keys(p.templateValues).length ? `<${Object.values(p.templateValues).join(',')}>` : '';
  return `${neg}${p.name}${tv}`;
}
