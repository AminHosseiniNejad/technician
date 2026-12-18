import type { AlarmCondition, AlarmPointState, AlarmSeverity, AlarmState } from '@technician/api-contract';

/**
 * v0.16 alarm logic, pure (no database, no clock): the severity of a value, and how an alarm point's latched state
 * moves on a new value, an acknowledgement or an un-acknowledgement.
 *
 * Rules:
 *  - A worse severity than the latched one raises a new, unacknowledged alarm (also after an acknowledgement).
 *  - Back to normal: acknowledged alarms clear; unacknowledged ones clear unless the point latches. INVALID and
 *    UNDEFINED (bad quality, no connection) never latch: they clear when good values come back.
 *  - Better, but not normal: a latching point keeps the worse severity; a non-latching one follows the value.
 *  - delaySec: a non-OK value must last that long before it can raise or worsen the alarm.
 *  - Acknowledging an alarm whose value is already normal clears it.
 */

export const STATE_ORDER: AlarmState[] = ['OK', 'MINOR_ACK', 'MAJOR_ACK', 'INVALID_ACK', 'UNDEFINED_ACK', 'MINOR', 'MAJOR', 'INVALID', 'UNDEFINED'];
const SEVERITY_ORDER: AlarmSeverity[] = ['OK', 'MINOR', 'MAJOR', 'INVALID', 'UNDEFINED'];

export const stateRank = (s: AlarmState) => STATE_ORDER.indexOf(s);
export const severityRank = (s: AlarmSeverity) => SEVERITY_ORDER.indexOf(s);
export const severityOf = (s: AlarmState): AlarmSeverity => s.replace('_ACK', '') as AlarmSeverity;
export const isAcknowledged = (s: AlarmState) => s.endsWith('_ACK');
export const stateOf = (severity: AlarmSeverity, acknowledged: boolean): AlarmState =>
  severity === 'OK' ? 'OK' : ((acknowledged ? `${severity}_ACK` : severity) as AlarmState);
export const worstState = (states: Iterable<AlarmState>): AlarmState => {
  let w: AlarmState = 'OK';
  for (const s of states) if (stateRank(s) > stateRank(w)) w = s;
  return w;
};
/** Severities that come from the value itself (they may latch); INVALID / UNDEFINED come from the reading. */
const latchable = (s: AlarmSeverity) => s === 'MINOR' || s === 'MAJOR';

export type Missing = 'no-connection' | 'disconnected' | 'not-mapped' | 'not-monitored' | 'not-in-plc' | 'no-value';
export type Reading = { value: boolean | number | string | null; quality: string } | { missing: Missing };

const MISSING_TEXT: Record<Missing, string> = {
  'no-connection': 'No online connection',
  disconnected: 'Disconnected',
  'not-mapped': 'Not mapped to a PLC node',
  'not-monitored': 'Not monitored (item budget)',
  'not-in-plc': 'Not found in the PLC',
  'no-value': 'No value yet',
};

export interface Current {
  severity: AlarmSeverity;
  status: string;
  value?: boolean | number | string | null;
}

function asBool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v === 0 ? false : v === 1 ? true : undefined;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'true' || s === '1') return true;
    if (s === 'false' || s === '0') return false;
  }
  return undefined;
}

function asNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

/** Severity and status text of a reading. prevStatus: the current status before (for limit hysteresis). */
export function evaluateReading(cond: AlarmCondition, r: Reading, prevStatus?: string): Current {
  if ('missing' in r) return { severity: 'UNDEFINED', status: MISSING_TEXT[r.missing] };
  const value = r.value;
  if (!r.quality.startsWith('Good') && !r.quality.startsWith('Uncertain')) return { severity: 'INVALID', status: `Bad quality (${r.quality})`, value };
  if (cond.kind === 'bool') {
    const b = asBool(value);
    if (b === undefined) return { severity: 'INVALID', status: 'Not a bit value', value };
    return b === cond.alarmWhen ? { severity: cond.severity, status: 'STATE_ALARM', value } : { severity: 'OK', status: 'NO_ALARM', value };
  }
  const v = asNumber(value);
  if (v === undefined) return { severity: 'INVALID', status: 'Not a number', value };
  const h = Math.max(0, cond.hysteresis ?? 0);
  const was = (...s: string[]) => !!prevStatus && s.includes(prevStatus);
  const high = (lim: number | undefined, held: string[]) => lim !== undefined && (v >= lim || (was(...held) && v > lim - h));
  const low = (lim: number | undefined, held: string[]) => lim !== undefined && (v <= lim || (was(...held) && v < lim + h));
  if (high(cond.hihi, ['HIHI_ALARM'])) return { severity: 'MAJOR', status: 'HIHI_ALARM', value };
  if (low(cond.lolo, ['LOLO_ALARM'])) return { severity: 'MAJOR', status: 'LOLO_ALARM', value };
  if (high(cond.hi, ['HIGH_ALARM', 'HIHI_ALARM'])) return { severity: 'MINOR', status: 'HIGH_ALARM', value };
  if (low(cond.lo, ['LOW_ALARM', 'LOLO_ALARM'])) return { severity: 'MINOR', status: 'LOW_ALARM', value };
  return { severity: 'OK', status: 'NO_ALARM', value };
}

/** The persisted runtime of an alarm point (AlarmPointState with times as ISO text). */
export type Runtime = AlarmPointState;

export const initialRuntime = (): Runtime => ({ state: 'OK', currentSeverity: 'OK', status: 'NO_ALARM', currentStatus: 'NO_ALARM' });

export interface StepConfig {
  latching: boolean;
  delaySec: number;
  enabled: boolean;
}

export type StepEvent = 'alarm' | 'clear' | undefined;

/**
 * Next runtime after a reading at `at` (ISO, PLC time when known); `now` (ms) runs the delay.
 * Returns the event to log: 'alarm' when the latched severity rose or changed, 'clear' when it went back to OK.
 */
export function step(prev: Runtime, cur: Current, cfg: StepConfig, now: number, at: string): { next: Runtime; event: StepEvent } {
  const next: Runtime = { ...prev, currentSeverity: cur.severity, currentStatus: cur.status, currentValue: cur.value };
  if (!cfg.enabled) {
    delete next.pendingSince;
    if (prev.state === 'OK') return { next, event: undefined };
    return { next: { ...next, state: 'OK', status: 'Disabled', time: at }, event: 'clear' };
  }
  const latched = severityOf(prev.state);
  const acked = isAcknowledged(prev.state);

  // delay: a non-OK value that would raise or worsen the alarm must last delaySec first
  let eff = cur.severity;
  if (eff !== 'OK' && severityRank(eff) > severityRank(latched) && cfg.delaySec > 0) {
    const since = next.pendingSince ? Date.parse(next.pendingSince) : NaN;
    if (!Number.isFinite(since)) {
      next.pendingSince = new Date(now).toISOString();
      eff = latched === 'OK' ? 'OK' : latched;
    } else if (now - since < cfg.delaySec * 1000) {
      eff = latched === 'OK' ? 'OK' : latched;
    } else delete next.pendingSince;
  } else delete next.pendingSince;
  // while pending, a value that is still bad must not count as "back to normal"
  const pending = !!next.pendingSince;

  const raise = (): { next: Runtime; event: StepEvent } => {
    delete next.ackBy;
    delete next.ackAt;
    return { next: { ...next, state: stateOf(eff, false), status: cur.status, value: cur.value, time: at }, event: 'alarm' };
  };
  const clear = (): { next: Runtime; event: StepEvent } => {
    delete next.ackBy;
    delete next.ackAt;
    return { next: { ...next, state: 'OK', status: 'NO_ALARM', value: cur.value, time: at }, event: 'clear' };
  };

  if (severityRank(eff) > severityRank(latched)) return raise();
  if (eff === 'OK') {
    if (latched === 'OK' || pending) return { next, event: undefined };
    if (acked || !cfg.latching || !latchable(latched)) return clear();
    return { next, event: undefined }; // latched until acknowledged
  }
  if (severityRank(eff) < severityRank(latched) && (!cfg.latching || !latchable(latched))) {
    return { next: { ...next, state: stateOf(eff, acked), status: cur.status, value: cur.value, time: at }, event: 'alarm' };
  }
  return { next, event: undefined };
}

/** Acknowledge: an alarm whose value is normal again clears; otherwise it becomes acknowledged. */
export function acknowledge(prev: Runtime, by: string, at: string): { next: Runtime; changed: boolean; cleared: boolean } {
  if (prev.state === 'OK' || isAcknowledged(prev.state)) return { next: prev, changed: false, cleared: false };
  if (prev.currentSeverity === 'OK' && !prev.pendingSince) {
    const next: Runtime = { ...prev, state: 'OK', status: 'NO_ALARM', time: at, ackBy: by, ackAt: at };
    return { next, changed: true, cleared: true };
  }
  return { next: { ...prev, state: stateOf(severityOf(prev.state), true), ackBy: by, ackAt: at }, changed: true, cleared: false };
}

export function unacknowledge(prev: Runtime): { next: Runtime; changed: boolean } {
  if (!isAcknowledged(prev.state)) return { next: prev, changed: false };
  const next: Runtime = { ...prev, state: stateOf(severityOf(prev.state), false) };
  delete next.ackBy;
  delete next.ackAt;
  return { next, changed: true };
}

/** Clean an AlarmCondition from a request; throws a message on anything invalid. */
export function cleanCondition(c: unknown): AlarmCondition {
  const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
  if (o.kind === 'bool') {
    const severity = o.severity === 'MINOR' ? 'MINOR' : o.severity === 'MAJOR' || o.severity === undefined ? 'MAJOR' : undefined;
    if (!severity) throw new Error('condition.severity must be MINOR or MAJOR');
    if (o.alarmWhen !== undefined && typeof o.alarmWhen !== 'boolean') throw new Error('condition.alarmWhen must be true or false');
    return { kind: 'bool', alarmWhen: o.alarmWhen === undefined ? true : o.alarmWhen, severity };
  }
  if (o.kind === 'limits') {
    const out: AlarmCondition = { kind: 'limits' };
    for (const k of ['hihi', 'hi', 'lo', 'lolo', 'hysteresis'] as const) {
      const v = o[k];
      if (v === undefined || v === null || v === '') continue;
      const n = Number(v);
      if (!Number.isFinite(n)) throw new Error(`condition.${k} must be a number`);
      out[k] = n;
    }
    if (out.hihi === undefined && out.hi === undefined && out.lo === undefined && out.lolo === undefined) throw new Error('Give at least one limit (hihi, hi, lo, lolo)');
    if ((out.hysteresis ?? 0) < 0) throw new Error('condition.hysteresis must not be negative');
    const order = [out.lolo, out.lo, out.hi, out.hihi].filter((x): x is number => x !== undefined);
    for (let i = 1; i < order.length; i++) if (order[i]! <= order[i - 1]!) throw new Error('Limits must rise: lolo < lo < hi < hihi');
    return out;
  }
  throw new Error("condition.kind must be 'bool' or 'limits'");
}
