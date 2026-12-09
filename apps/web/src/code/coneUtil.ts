/** "Varför inte?" helpers: flatten a condition cone into an ordered, indented checklist. Pure. */
import type { Cone, ConeNode } from '@technician/api-contract';

export interface ConeRow {
  node: ConeNode;
  /** Indent level below the root (children of the root are 1). */
  level: number;
  /**
   * Value this operand must have for the root to become 1: the parent's required value,
   * flipped when the operand enters negated. 0 = "måste vara 0".
   */
  need: 0 | 1;
  /** No children shown: an input, a command, a constant, a cycle or a cut-off at the depth limit. */
  leaf: boolean;
  /** Writers exist but the cone stopped here (depth limit), not a real input. */
  cutOff: boolean;
  /** Stable id for React keys and the checklist state (path joined). */
  id: string;
}

/**
 * Pre-order walk (the expression's own order: left to right, outer to inner). The root itself
 * is not a row; it is the heading of the panel.
 */
export function flattenCone(root: ConeNode, maxLevel = Infinity): ConeRow[] {
  const out: ConeRow[] = [];
  const walk = (n: ConeNode, level: number, parentNeed: 0 | 1) => {
    for (const c of n.children) {
      const need = (c.negated ? 1 - parentNeed : parentNeed) as 0 | 1;
      const showChildren = !c.cycle && c.children.length > 0 && level < maxLevel;
      out.push({
        node: c,
        level,
        need,
        leaf: !showChildren,
        cutOff: !c.cycle && c.children.length === 0 && c.writers.length > 0,
        id: c.path.join('>'),
      });
      if (showChildren) walk(c, level + 1, need);
    }
  };
  walk(root, 1, 1);
  return out;
}

/** Counts for the panel header. */
export function coneStats(cone: Cone): { conditions: number; inputs: number; cycles: number; withChannel: number } {
  const rows = flattenCone(cone.root);
  return {
    conditions: rows.length,
    inputs: rows.filter((r) => r.leaf && !r.node.cycle && !r.cutOff).length,
    cycles: rows.filter((r) => r.node.cycle).length,
    withChannel: rows.filter((r) => !!r.node.channel).length,
  };
}

/** Logbook body text of a cone: one line per condition, indented, with the required value. */
export function coneAsText(cone: Cone, mustBe: (need: 0 | 1) => string): string {
  return [
    cone.root.label,
    ...flattenCone(cone.root).map(
      (r) => `${'  '.repeat(r.level)}- ${r.node.label}: ${mustBe(r.need)}${r.node.channel ? ` [${r.node.channel}]` : ''}${r.node.cycle ? ' ↺' : ''}`,
    ),
  ].join('\n');
}
