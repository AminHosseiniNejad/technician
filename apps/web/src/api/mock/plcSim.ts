/**
 * Deterministic process simulation of the demo conveyor (mock mode only). Every value is a pure
 * function of wall-clock time, so live values, trends (any range) and PLC events agree.
 *
 *   every 40 s   Motor1_Run toggles (28 s on, 12 s off) while the system runs; Speed_Actual ramps
 *   every 5 min  E-stop for 6 s (EStop_OK = 0), then a short Start_PB pulse restarts the system
 *   every 15 min motor 1 feedback fault for 60 s (alarm 3 + common fault 4), acknowledged after 55 s
 *   every 2 min  tank level ramps up; Level_High above 85 %
 */
import type { PlcEvent } from '@technician/api-contract';

export type SimValue = boolean | number | string | null;
export interface SimSample {
  value: SimValue;
  quality: string;
}

const ESTOP_PERIOD = 5 * 60_000;
const ESTOP_AT = 200_000;
const ESTOP_LEN = 6_000;
const RESTART_AT = ESTOP_AT + 14_000; // Start_PB pulse 400 ms
const FAULT_PERIOD = 15 * 60_000;
const FAULT_AT = 600_000;
const FAULT_LEN = 60_000;
const ACK_AT = FAULT_AT + 55_000;
const RUN_PERIOD = 40_000;
const RUN_ON = 28_000;
const LEVEL_PERIOD = 120_000;
const FULL = 27_648;

const mod = (t: number, p: number) => ((t % p) + p) % p;

function systemRunning(t: number): boolean {
  const e = mod(t, ESTOP_PERIOD);
  if (e >= ESTOP_AT && e < RESTART_AT + 400) return false;
  return !motorFault(t) || mod(t, FAULT_PERIOD) - FAULT_AT < 2_000; // a fault drops the system after 2 s
}
function sinceStart(t: number): number {
  const e = mod(t, ESTOP_PERIOD);
  if (e >= RESTART_AT + 400) return e - (RESTART_AT + 400);
  return e + (ESTOP_PERIOD - (RESTART_AT + 400));
}
function motorFault(t: number): boolean {
  const f = mod(t, FAULT_PERIOD);
  return f >= FAULT_AT && f < FAULT_AT + FAULT_LEN;
}
function faultActive(t: number): boolean {
  const f = mod(t, FAULT_PERIOD);
  return f >= FAULT_AT && f < ACK_AT + 500;
}
function motorRun(t: number): boolean {
  return systemRunning(t) && sinceStart(t) >= 5_000 && !motorFault(t) && mod(t, RUN_PERIOD) < RUN_ON;
}
function speedRaw(t: number): number {
  const p = mod(t, RUN_PERIOD);
  if (motorRun(t)) return Math.round(Math.min(1, p / 5_000) * 22_118 + Math.sin(t / 700) * 120);
  // run down after stop
  const since = p >= RUN_ON ? p - RUN_ON : p + (RUN_PERIOD - RUN_ON);
  return Math.max(0, Math.round(22_118 * (1 - since / 4_000)));
}
function levelPct(t: number): number {
  return (mod(t, LEVEL_PERIOD) / LEVEL_PERIOD) * 100;
}

/** Simulated values by XrefKey. Unknown keys: undefined (caller decides default / not mapped). */
const SIM: Record<string, (t: number) => SimValue> = {
  'tag:Start_PB': (t) => {
    const e = mod(t, ESTOP_PERIOD);
    return e >= RESTART_AT && e < RESTART_AT + 400;
  },
  'tag:Stop_PB': () => true,
  'tag:EStop_OK': (t) => {
    const e = mod(t, ESTOP_PERIOD);
    return !(e >= ESTOP_AT && e < ESTOP_AT + ESTOP_LEN);
  },
  'tag:Motor1_Feedback': (t) => !motorFault(t) && motorRun(t - 300),
  'tag:Auto_Mode': () => true,
  'tag:Jog_PB': () => false,
  'tag:Level_High': (t) => levelPct(t) > 85,
  'tag:Guard_Closed': () => true,
  'tag:Speed_Actual': speedRaw,
  'tag:Motor1_Run': motorRun,
  'tag:Lamp_Fault': motorFault,
  'tag:Valve_Open': (t) => levelPct(t) > 85 && !systemRunning(t),
  'tag:Safe_Enable': (t) => SIM['tag:EStop_OK']!(t) as boolean,
  'tag:Speed_Setpoint': () => 1200,
  'tag:Clock_1Hz': (t) => mod(t, 1000) < 500,
  'tag:System_Running': systemRunning,
  'tag:Fault_Ack': (t) => {
    const f = mod(t, FAULT_PERIOD);
    return f >= ACK_AT && f < ACK_AT + 500;
  },
  'tag:Fault_Active': faultActive,
  'tag:Start_Delay_Done': (t) => systemRunning(t) && sinceStart(t) >= 5_000,
  'tag:Motor1_Fault': motorFault,
  'tag:Level_Alarm': (t) => levelPct(t) > 85,
  'tag:Fault_Ack_Edge': (t) => SIM['tag:Fault_Ack']!(t) as boolean,
  'tag:Pointer_Index': () => 3,
  'tag:Start_Delay_ET': (t) => (systemRunning(t) ? Math.min(5_000, sinceStart(t)) : 0),
  'tag:Speed_Percent': (t) => Math.round((speedRaw(t) * 10_000) / FULL) / 100,
  'tag:Status_Word': (t) =>
    (systemRunning(t) ? 1 : 0) | (faultActive(t) ? 4 : 0) | (sinceStart(t) >= 5_000 && systemRunning(t) ? 8 : 0) | (motorFault(t) ? 16 : 0) | (levelPct(t) > 85 ? 32 : 0),
  'tag:Level_Raw': (t) => Math.round((levelPct(t) / 100) * FULL),
  'db:Motor1_DB.Enable': systemRunning,
  'db:Motor1_DB.Feedback': (t) => SIM['tag:Motor1_Feedback']!(t),
  'db:Motor1_DB.Run': motorRun,
  'db:Motor1_DB.Fault': motorFault,
  'db:Motor1_DB.State': (t) => (motorFault(t) ? 9 : motorRun(t) ? 1 : 0),
  'db:IEC_Timer_Start.IN': systemRunning,
  'db:IEC_Timer_Start.Q': (t) => systemRunning(t) && sinceStart(t) >= 5_000,
  'db:IEC_Timer_Start.ET': (t) => (systemRunning(t) ? Math.min(5_000, sinceStart(t)) : 0),
  'db:IEC_Timer_Start.PT': () => 5_000,
  'db:Drive_DB.Ready': systemRunning,
  'db:Recipe_DB.Active': () => 3,
};

/** Nodes the demo gateway "cannot find" (export vs online) and nodes the CPU lets us write. */
export const MISSING_KEYS = ['db:Drive_DB.Error'];
export const WRITABLE_KEYS = ['tag:Fault_Ack'];
/** Demo of a stale value: the gateway last saw this one 45 s ago. */
export const STALE_KEYS: Record<string, number> = { 'tag:Pointer_Index': 45_000 };

/**
 * Value of a key at time t. `datatype` (from the tag table / DB) gives a default for tags the
 * simulation does not model. Local variables and unknown keys are not mapped to a node.
 */
export function simSample(key: string, t: number, datatype?: string): SimSample {
  if (MISSING_KEYS.includes(key)) return { value: null, quality: 'Bad_NodeIdUnknown' };
  const f = SIM[key];
  if (f) return { value: f(t), quality: 'Good' };
  if (!datatype || !/^(tag|db|addr):/.test(key)) return { value: null, quality: 'Bad_NotMapped' };
  if (/^bool$/i.test(datatype)) return { value: false, quality: 'Good' };
  if (/^(s?int|d?int|word|dword|byte|time|u?[sd]?int|real|lreal)$/i.test(datatype)) return { value: 0, quality: 'Good' };
  if (/^w?string/i.test(datatype)) return { value: '', quality: 'Good' };
  return { value: null, quality: 'Bad_NotMapped' };
}

export function isSimulated(key: string): boolean {
  return key in SIM;
}

/**
 * PLC alarms and diagnostics in [from, to], newest first. Alarm ids match the demo HMI alarm
 * definitions (3 motor feedback, 4 common fault, 1 E-stop) so "Öppna kod" finds the trigger.
 */
export function simEvents(from: number, to: number): Omit<PlcEvent, 'seq'>[] {
  const out: Omit<PlcEvent, 'seq'>[] = [];
  const iso = (t: number) => new Date(t).toISOString();
  const ev = (kind: PlcEvent['kind'], id: string, text: string, severity: number, state: PlcEvent['state'], t: number, hardwareId?: string) => {
    if (t >= from && t <= to) out.push({ kind, id, text, severity, state, sourceTime: iso(t), serverTime: iso(t + 180), ...(hardwareId ? { hardwareId } : {}) });
  };
  for (let base = Math.floor(from / ESTOP_PERIOD) * ESTOP_PERIOD; base <= to; base += ESTOP_PERIOD) {
    ev('alarm', '1', 'Nödstopp aktiverat', 800, 'raised', base + ESTOP_AT, 'hw6');
    ev('alarm', '1', 'Nödstopp aktiverat', 800, 'cleared', base + ESTOP_AT + ESTOP_LEN, 'hw6');
  }
  for (let base = Math.floor(from / FAULT_PERIOD) * FAULT_PERIOD; base <= to; base += FAULT_PERIOD) {
    ev('alarm', '3', 'Motor 1: återkoppling saknas', 700, 'raised', base + FAULT_AT, 'hw3');
    ev('alarm', '4', 'Gemensamt fel', 600, 'raised', base + FAULT_AT + 20, 'hw4');
    ev('alarm', '3', 'Motor 1: återkoppling saknas', 700, 'acked', base + ACK_AT);
    ev('alarm', '4', 'Gemensamt fel', 600, 'cleared', base + ACK_AT + 500);
    ev('alarm', '3', 'Motor 1: återkoppling saknas', 700, 'cleared', base + FAULT_AT + FAULT_LEN);
  }
  // AI module: wire break on channel 2 for 3 minutes every 30 minutes.
  const WB = 30 * 60_000;
  for (let base = Math.floor(from / WB) * WB; base <= to; base += WB) {
    ev('diagnostic', 'DIAG-0x0006', 'AI 4xU/I: ledningsbrott kanal 2', 500, 'raised', base + 120_000, 'hw8');
    ev('diagnostic', 'DIAG-0x0006', 'AI 4xU/I: ledningsbrott kanal 2', 500, 'cleared', base + 300_000, 'hw8');
  }
  return out.sort((a, b) => b.sourceTime.localeCompare(a.sourceTime));
}

/** Diagnostic events still active at time t, by hardware id. */
export function activeDiagnostics(t: number): Map<string, Omit<PlcEvent, 'seq'>[]> {
  const out = new Map<string, Omit<PlcEvent, 'seq'>[]>();
  const recent = simEvents(t - 60 * 60_000, t).reverse(); // oldest first
  const active = new Map<string, Omit<PlcEvent, 'seq'>>();
  for (const e of recent) {
    if (e.kind !== 'diagnostic') continue;
    const k = `${e.kind}|${e.id}|${e.hardwareId ?? ''}`;
    if (e.state === 'raised') active.set(k, e);
    else if (e.state === 'cleared') active.delete(k);
  }
  for (const e of active.values()) {
    if (!e.hardwareId) continue;
    const list = out.get(e.hardwareId) ?? [];
    list.push(e);
    out.set(e.hardwareId, list);
  }
  return out;
}
