import type { Cone, ConeNode } from '@technician/api-contract';
import type { ProgramModel } from '@technician/program-model';
import { analysisFor, classifyKey } from './analysis.js';
import { refsOf } from './expr.js';
import { labelForKey } from './operands.js';

/** Upper bound on nodes in one cone, so wide programs stay fast; the cone is then truncated. */
const MAX_NODES = 5000;

/**
 * The conditions behind a target: every assignment writing `key` (=, S, R, call outputs),
 * the operands of their expressions in order, recursively up to `depth`.
 * Cycles (seal-ins, latches) are marked and not followed.
 */
export function cone(model: ProgramModel, key: string, depth = 4): Cone {
  const a = analysisFor(model);
  const writers = a.writers();
  let truncated = false;
  let count = 0;

  const node = (k: string, label: string, negated: boolean, path: string[], d: number): ConeNode => {
    count++;
    const ws = writers.get(k) ?? [];
    const n: ConeNode = {
      key: k,
      label,
      negated,
      path: [...path, k],
      depth: d,
      writers: ws.map((w) => ({ blockId: w.blockId, network: w.network, text: w.text })),
      kind: classifyKey(a, k),
      children: [],
    };
    const ch = a.channelOf(k);
    if (ch) n.channel = ch;
    if (path.includes(k)) {
      n.cycle = true;
      return n;
    }
    if (!ws.length) return n;
    if (d >= depth || count >= MAX_NODES) {
      truncated = true;
      return n;
    }
    const seen = new Set<string>();
    for (const w of ws) {
      for (const r of refsOf(w.expr)) {
        if (seen.has(r.key)) continue;
        seen.add(r.key);
        n.children.push(node(r.key, r.label, r.negated, n.path, d + 1));
      }
    }
    return n;
  };

  const root = node(key, labelForKey(key), false, [], 0);
  const leaves: Cone['leaves'] = [];
  const seenLeaf = new Set<string>();
  const walk = (n: ConeNode) => {
    for (const c of n.children) {
      if (!c.writers.length && !c.cycle && !seenLeaf.has(c.key)) {
        seenLeaf.add(c.key);
        const leaf: Cone['leaves'][number] = { key: c.key, label: c.label, negated: c.negated, depth: c.depth };
        if (c.channel) leaf.channel = c.channel;
        leaves.push(leaf);
      }
      walk(c);
    }
  };
  walk(root);
  return { root, leaves, truncated };
}
