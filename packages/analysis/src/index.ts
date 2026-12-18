/**
 * @technician/analysis: pure program analysis over one ProgramModel (R2).
 * Code to text (LAD, FBD, STL, SCL), program graph, condition cone, tag and alarm cards.
 * No I/O; results are cached per model object.
 */
import type { NetworkText } from '@technician/api-contract';
import type { Block, ProgramModel } from '@technician/program-model';
import type { XrefIndex } from '@technician/xref';
import { analysisFor } from './analysis.js';
import { blockText } from './networkText.js';

/**
 * Code to text for one block (`block` or its id). One NetworkText per network;
 * `network` is Network.index (1-based). Third argument: an XrefIndex to reuse, or a
 * 1-based network number to get only that network. Never throws.
 */
export function networkText(model: ProgramModel, block: Block | string, index?: XrefIndex | number): NetworkText[] {
  const xref = typeof index === 'object' ? index : undefined;
  const a = analysisFor(model, xref);
  const b = typeof block === 'string' ? (a.index.blocksById.get(block) ?? a.index.findBlock(block)) : block;
  if (!b) return [];
  const all = xref && xref !== a.index ? blockText(xref, b) : a.textOf(b);
  // A number selects one network by its 1-based Network.index (as in the editor, FB10#3).
  return typeof index === 'number' ? all.filter((n) => n.network === index) : all;
}

export { cone } from './cone.js';
export { evaluateCone, evalBool, evalValue, type ConeEvaluation, type EvaluatedCondition, type EvaluatedWriter, type RecordedValue, type Tri } from './evaluate.js';
export { tagCard, alarmCards, bitOfAddress, type HmiAlarmInput, type OccurrenceCounts } from './cards.js';
export { programGraph, type ProgramGraph, type ProgramGraphNode, type ProgramGraphEdge } from './graph.js';
export { locationKey, channelForAddress, isAnalogModule, type ChannelHit } from './io.js';
export { render as renderExpr, refsOf, simplify } from './expr.js';
export { labelForKey } from './operands.js';
export { analysisFor, classifyKey } from './analysis.js';
