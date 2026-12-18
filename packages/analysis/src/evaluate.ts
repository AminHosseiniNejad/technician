/**
 * F1 live: evaluate the condition cone of a target with recorded values ("what was true when the alarm came").
 * Three-valued: true, false, or undefined when a value is missing or the logic cannot be evaluated from outside the
 * PLC (edges, timers, counters, calls, opaque code). Nothing is guessed: unknown stays unknown.
 */
import type { Expr } from '@technician/api-contract';
import type { ProgramModel } from '@technician/program-model';
import { analysisFor } from './analysis.js';
import { cone } from './cone.js';

export type Tri = boolean | undefined;
export type RecordedValue = boolean | number | string | null | undefined;

const num = (v: RecordedValue): number | undefined => (typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
const bool = (v: RecordedValue): Tri => (typeof v === 'boolean' ? v : typeof v === 'number' ? v !== 0 : undefined);

function constValue(text: string): RecordedValue {
  const t = text.trim();
  if (/^true$/i.test(t)) return true;
  if (/^false$/i.test(t)) return false;
  const n = Number(t.replace(/^(?:INT|DINT|REAL|LREAL|WORD|DWORD|BYTE)#/i, '').replace(/^16#/, '0x'));
  return Number.isFinite(n) ? n : undefined;
}

/** Value of an expression; booleans for logic, numbers for operands of comparisons. */
export function evalValue(e: Expr, values: (key: string) => RecordedValue): RecordedValue {
  switch (e.op) {
    case 'ref': {
      const v = values(e.key);
      if (!e.negated) return v;
      const b = bool(v);
      return b === undefined ? undefined : !b;
    }
    case 'const':
      return constValue(e.value);
    default:
      return evalBool(e, values);
  }
}

export function evalBool(e: Expr, values: (key: string) => RecordedValue): Tri {
  switch (e.op) {
    case 'ref':
    case 'const':
      return bool(evalValue(e, values));
    case 'not': {
      const v = evalBool(e.arg, values);
      return v === undefined ? undefined : !v;
    }
    case 'and': {
      let unknown = false;
      for (const a of e.args) {
        const v = evalBool(a, values);
        if (v === false) return false;
        if (v === undefined) unknown = true;
      }
      return unknown ? undefined : true;
    }
    case 'or': {
      let unknown = false;
      for (const a of e.args) {
        const v = evalBool(a, values);
        if (v === true) return true;
        if (v === undefined) unknown = true;
      }
      return unknown ? undefined : false;
    }
    case 'xor': {
      let acc = false;
      for (const a of e.args) {
        const v = evalBool(a, values);
        if (v === undefined) return undefined;
        acc = acc !== v;
      }
      return acc;
    }
    case 'cmp': {
      const l = num(evalValue(e.left, values));
      const r = num(evalValue(e.right, values));
      if (l === undefined || r === undefined) return undefined;
      switch (e.cmp) {
        case '==':
          return l === r;
        case '<>':
          return l !== r;
        case '<':
          return l < r;
        case '<=':
          return l <= r;
        case '>':
          return l > r;
        case '>=':
          return l >= r;
      }
      return undefined;
    }
    // an edge is true for one PLC cycle, a timer/counter/call depends on state inside the PLC: not evaluable from samples
    case 'edge':
    case 'call':
    case 'opaque':
      return undefined;
  }
}

export interface EvaluatedWriter {
  blockId: string;
  network: number;
  kind: '=' | 'S' | 'R' | 'call-out';
  text: string;
  /** Result of the expression with the recorded values (undefined = not decidable). */
  result: Tri;
}

export interface EvaluatedCondition {
  key: string;
  label: string;
  /** NOT in front of it where it is used. */
  negated: boolean;
  depth: number;
  value: RecordedValue;
  /** Whether the condition, as used (negation applied), was fulfilled. */
  fulfilled: Tri;
  channel?: string;
}

export interface ConeEvaluation {
  key: string;
  label: string;
  value: RecordedValue;
  writers: EvaluatedWriter[];
  conditions: EvaluatedCondition[];
  /** Conditions without a recorded value. */
  missing: string[];
  truncated: boolean;
}

/** The trigger's writers and the cone leaves, each evaluated with `values` (e.g. the samples at the alarm time). */
export function evaluateCone(model: ProgramModel, key: string, values: Map<string, RecordedValue>, depth = 4): ConeEvaluation {
  const get = (k: string) => values.get(k);
  const c = cone(model, key, depth);
  const writers = (analysisFor(model).writers().get(key) ?? []).map((w) => ({ blockId: w.blockId, network: w.network, kind: w.kind, text: w.text, result: evalBool(w.expr, get) }));
  const conditions = c.leaves.map((l) => {
    const v = get(l.key);
    const b = bool(v);
    const out: EvaluatedCondition = { key: l.key, label: l.label, negated: l.negated, depth: l.depth, value: v ?? null, fulfilled: b === undefined ? undefined : l.negated ? !b : b };
    if (l.channel) out.channel = l.channel;
    return out;
  });
  return {
    key,
    label: c.root.label,
    value: get(key) ?? null,
    writers,
    conditions,
    missing: conditions.filter((x) => !values.has(x.key)).map((x) => x.key),
    truncated: c.truncated,
  };
}
