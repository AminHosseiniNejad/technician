import type { Assignment, NetworkText } from '@technician/api-contract';
import type { Block, Network } from '@technician/program-model';
import type { XrefIndex } from '@technician/xref';
import { render } from './expr.js';
import { graphAssignments, type RawAssignment } from './graphNet.js';
import { makeCtx, type OperandCtx } from './operands.js';
import { annotateSource, stlAssignments } from './stl.js';
import { sclAssignments } from './scl.js';

function oneNetwork(net: Network, pos: number, block: Block, ctx: OperandCtx): NetworkText {
  const language = net.language === 'unknown' ? block.language : net.language;
  const out: NetworkText = { network: pos, language, assignments: [], notes: [] };
  if (net.title) out.title = net.title;
  let raw: { assignments: RawAssignment[]; notes: string[] } = { assignments: [], notes: [] };
  try {
    const body = net.body;
    if (!body) {
      out.notes.push('Network has no body.');
      return out;
    }
    if (body.kind === 'graph') {
      if (language === 'LAD' || language === 'FBD' || language === 'unknown') raw = graphAssignments(body, ctx);
      else out.notes.push(`${language} graph networks are not turned into text.`);
    } else {
      const text = body.text ?? '';
      if (language === 'STL') {
        out.source = annotateSource(text, net.accesses ?? [], ctx);
        raw = stlAssignments(text, net.accesses ?? [], ctx);
      } else if (language === 'SCL') {
        out.source = text;
        raw = sclAssignments(text, net.accesses ?? [], ctx);
      } else {
        out.source = text;
        out.notes.push(`${language} networks are shown as source only; conditions are not extracted.`);
      }
    }
  } catch (err) {
    raw.notes.push(`Could not read this network: ${(err as Error).message}`);
  }
  out.notes.push(...raw.notes);
  out.assignments = raw.assignments.map(
    (a): Assignment => ({ target: a.target, kind: a.kind, expr: a.expr, text: assignmentText(a), blockId: block.id, network: pos }),
  );
  return out;
}

export function assignmentText(a: Pick<RawAssignment, 'target' | 'kind' | 'expr'>): string {
  if (a.kind === 'S') return `SET ${a.target.label} IF ${render(a.expr)}`;
  if (a.kind === 'R') return `RESET ${a.target.label} IF ${render(a.expr)}`;
  return `${a.target.label} := ${render(a.expr)}`;
}

/**
 * Code to text for every network of a block. Never throws: whatever cannot be expressed
 * becomes { op: 'opaque' } plus a note. `network` is Network.index (1-based, as in the editor).
 */
export function blockText(index: XrefIndex, block: Block): NetworkText[] {
  const ctx = makeCtx(index, block);
  return (block.networks ?? []).map((n, i) => {
    const no = typeof n?.index === 'number' ? n.index : i + 1;
    try {
      return oneNetwork(n, no, block, ctx);
    } catch (err) {
      return { network: no, language: n?.language ?? block.language, assignments: [], notes: [`Could not read this network: ${(err as Error).message}`] };
    }
  });
}

