/** Test helpers: stub cones (the real ones come from @technician/analysis). */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Cone, ConeNode, StateConfig } from '@technician/api-contract';

export const DEMO_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../fixtures/alarms/demo');
export const readDemo = (name: string): Buffer => readFileSync(join(DEMO_DIR, name));

export type Logic = Record<string, { block: string; network: number; reads: string[]; text: string }>;

/**
 * Build a cone for a tag from a "tag <- reads" map: the root is the tag, its children the tags its
 * logic reads, recursively to maxDepth; tags without logic are inputs (leaves).
 */
export function coneFromLogic(tag: string, logic: Logic, maxDepth = 4): Cone {
  let truncated = false;
  const build = (name: string, depth: number, path: string[]): ConeNode => {
    const key = `tag:${name}`;
    const l = logic[name];
    const n: ConeNode = {
      key,
      label: name,
      negated: false,
      path: [...path, key],
      depth,
      writers: l ? [{ blockId: l.block, network: l.network, text: l.text }] : [],
      kind: l ? 'memory' : 'input',
      children: [],
    };
    if (path.includes(key)) {
      n.cycle = true;
      return n;
    }
    if (l) {
      if (depth >= maxDepth) truncated = true;
      else n.children = l.reads.map((r) => build(r, depth + 1, n.path));
    }
    return n;
  };
  const root = build(tag, 0, []);
  const leaves: Cone['leaves'] = [];
  const walk = (n: ConeNode) => {
    if (n.cycle) return;
    if (!n.children.length) leaves.push({ key: n.key, label: n.label, negated: n.negated, depth: n.depth });
    n.children.forEach(walk);
  };
  walk(root);
  return { root, leaves, truncated };
}

/** The demo's trigger map: alarm id -> trigger key, and the program logic. */
export function demoTriggerMap(): {
  triggerKeyOf: (id: string) => string | undefined;
  coneFor: (id: string) => Cone | undefined;
  states: StateConfig;
} {
  const map = JSON.parse(readDemo('trigger-map.json').toString('utf8')) as { alarms: Record<string, string>; logic: Logic };
  const states = JSON.parse(readDemo('state-config.json').toString('utf8')) as StateConfig;
  return {
    triggerKeyOf: (id) => map.alarms[id],
    coneFor: (id) => {
      const k = map.alarms[id];
      return k ? coneFromLogic(k.replace(/^tag:/, ''), map.logic) : undefined;
    },
    states,
  };
}

/** Minimal cone stub: root key with direct children keys (all inputs). */
export function stubCone(rootKey: string, childKeys: string[]): Cone {
  const children: ConeNode[] = childKeys.map((k) => ({
    key: k,
    label: k.replace(/^tag:/, ''),
    negated: false,
    path: [rootKey, k],
    depth: 1,
    writers: [],
    kind: 'input',
    children: [],
  }));
  return {
    root: { key: rootKey, label: rootKey.replace(/^tag:/, ''), negated: false, path: [rootKey], depth: 0, writers: [{ blockId: 'FB1', network: 0, text: 'x' }], kind: 'memory', children },
    leaves: children.map((c) => ({ key: c.key, label: c.label, negated: false, depth: 1 })),
    truncated: false,
  };
}
