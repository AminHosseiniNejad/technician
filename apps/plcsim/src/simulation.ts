/**
 * Deterministic process simulation of the conveyor-pump line, advanced in 100 ms ticks.
 * Same seed => same sequence of values and events, so CI runs are reproducible.
 *
 * Cycle (ticks of 100 ms):
 *   - every 60 s: Start_PB pulse at t=2 s (Motor_Run latches), Stop_PB pulse at t=45 s
 *   - tank: drains while the conveyor runs, the pump fills it below 30 % and stops at 90 %; Level_Low < 15 %
 *   - Drive_Speed ramps to 80 % of 27648 while running, back to 0 when stopped
 *   - E-stop: a seeded chance per cycle that EStop_OK drops for 5 s (Motor_Run and Safe_Enable drop)
 *   - motor fault every 3 min (Motor_Fault, Alarm_Lamp, alarm event), acknowledged 10 s later
 *   - module fault (diagnostic event) every 5 min on the ET200SP DI module, gone 20 s later
 */

export type Value = boolean | number;

export interface SimEvent {
  kind: 'alarm' | 'diagnostic';
  id: string;
  text: string;
  severity: number;
  active: boolean;
  /** Browse name of the source (tag or hardware item). */
  source: string;
}

export const TICK_MS = 100;
const CYCLE = 600; // 60 s
const FAULT_PERIOD = 1800; // 3 min
const FAULT_OFFSET = 300;
const MODULE_PERIOD = 3000; // 5 min
const MODULE_OFFSET = 1200;
const FULL_SCALE = 27648;

/** mulberry32: tiny seeded PRNG. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class ProcessSim {
  tick = 0;
  private rnd: () => number;
  private level = 0.6; // 0..1
  private speed = 0; // 0..1
  private estopUntil = -1;
  private faultAckAt = -1;
  private hours = 0;
  private runMs = 0;
  readonly values = new Map<string, Value>();
  private lowLevelActive = false;
  private moduleFaultUntil = -1;

  constructor(seed = 1, initial: Iterable<[string, Value]> = []) {
    this.rnd = prng(seed);
    for (const [k, v] of initial) this.values.set(k, v);
    this.set('tag:EStop_OK', true);
    this.set('db:Plant_Data.Limits.Max_Level', 90);
    this.set('db:Plant_Data.Limits.Min_Level', 15);
    this.set('db:Motor_1_DB.Settings.Max_Speed', FULL_SCALE);
    this.set('db:Motor_1_DB.Settings.Ramp', 2000);
  }

  private set(key: string, v: Value) {
    this.values.set(key, v);
  }
  private get(key: string): Value {
    return this.values.get(key) ?? false;
  }
  private bool(key: string): boolean {
    return this.get(key) === true;
  }

  /** Advance one 100 ms tick. Returns the events raised or cleared in this tick. */
  step(): SimEvent[] {
    const t = ++this.tick;
    const c = t % CYCLE;
    const events: SimEvent[] = [];

    // ---- operator buttons
    const start = c >= 20 && c < 23;
    const stop = c >= 450 && c < 453;
    // ---- E-stop (decided once per cycle, seeded)
    if (c === 300 && this.rnd() < 0.3) this.estopUntil = t + 50;
    const estopOk = t >= this.estopUntil;
    // ---- motor fault
    let fault = this.bool('tag:Motor_Fault');
    if (t % FAULT_PERIOD === FAULT_OFFSET) {
      fault = true;
      this.faultAckAt = t + 100;
      events.push({ kind: 'alarm', id: 'ALM-1001', text: 'Conveyor motor fault (contactor feedback missing)', severity: 800, active: true, source: 'Motor_Fault' });
    }
    const ack = t >= this.faultAckAt && t < this.faultAckAt + 3 && this.faultAckAt > 0;
    if (ack && fault) {
      fault = false;
      events.push({ kind: 'alarm', id: 'ALM-1001', text: 'Conveyor motor fault (contactor feedback missing)', severity: 800, active: false, source: 'Motor_Fault' });
    }
    // ---- motor latch
    let run = this.bool('tag:Motor_Run');
    if (start && estopOk && !fault && !run) {
      run = true;
      this.set('db:Plant_Data.StartCount', ((this.get('db:Plant_Data.StartCount') as number) || 0) + 1);
      this.set('db:Motor_1_DB.Start_Count', ((this.get('db:Motor_1_DB.Start_Count') as number) || 0) + 1);
    }
    if (stop || !estopOk || fault) run = false;

    // ---- drive speed ramp (2 s to full)
    const target = run ? 0.8 : 0;
    this.speed += Math.max(-0.05, Math.min(0.05, target - this.speed));
    // ---- tank level
    const pumpWasOn = this.bool('tag:Pump_Run');
    let pump = pumpWasOn;
    if (this.level < 0.3) pump = true;
    if (this.level > 0.9) pump = false;
    this.level += (pump ? 0.0025 : 0) - (run ? 0.0012 : 0.0003) + (this.rnd() - 0.5) * 0.0004;
    this.level = Math.max(0, Math.min(1, this.level));
    const levelLow = this.level < 0.15;
    if (levelLow !== this.lowLevelActive) {
      this.lowLevelActive = levelLow;
      events.push({ kind: 'alarm', id: 'ALM-2001', text: 'Tank level low', severity: 500, active: levelLow, source: 'Level_Low' });
    }
    // ---- module fault (diagnostic)
    if (t % MODULE_PERIOD === MODULE_OFFSET) {
      this.moduleFaultUntil = t + 200;
      events.push({ kind: 'diagnostic', id: 'DIAG-DI8-WB', text: 'DI 8x24VDC ST_1: wire break channel 3', severity: 600, active: true, source: 'DI 8x24VDC ST_1' });
    }
    if (t === this.moduleFaultUntil) {
      events.push({ kind: 'diagnostic', id: 'DIAG-DI8-WB', text: 'DI 8x24VDC ST_1: wire break channel 3', severity: 600, active: false, source: 'DI 8x24VDC ST_1' });
    }

    if (run) {
      this.runMs += TICK_MS;
      this.hours = Math.floor(this.runMs / 3_600_000);
    }
    const levelRaw = Math.round(this.level * FULL_SCALE);
    const speedRaw = Math.round(this.speed * FULL_SCALE);

    // ---- tags
    this.set('tag:Start_PB', start);
    this.set('tag:Stop_PB', stop);
    this.set('tag:Ack_PB', ack);
    this.set('tag:EStop_OK', estopOk);
    this.set('tag:Motor_Run', run);
    this.set('tag:Motor_Fbk', run);
    this.set('tag:Motor_Fault', fault);
    this.set('tag:Alarm_Lamp', fault || levelLow || !estopOk);
    this.set('tag:Pump_Run', pump);
    this.set('tag:Safe_Enable', run && estopOk);
    this.set('tag:Drive_Speed', speedRaw);
    this.set('tag:Level_Raw', levelRaw);
    this.set('tag:Level_Low', levelLow);
    this.set('tag:Low_Level_Flag', levelLow);
    // ---- Plant_Data
    this.set('db:Plant_Data.StartPulse', start);
    this.set('db:Plant_Data.Level', Math.round(this.level * 100));
    this.set('db:Plant_Data.Pump_Speed', pump ? 75.5 : 0);
    this.set('db:Plant_Data.Conveyor.Running', run);
    this.set('db:Plant_Data.Conveyor.Speed', speedRaw);
    this.set('db:Plant_Data.Conveyor.Hours', this.hours);
    // ---- Motor_1_DB (instance of Motor_FB)
    this.set('db:Motor_1_DB.Start', start);
    this.set('db:Motor_1_DB.Stop', stop);
    this.set('db:Motor_1_DB.Feedback', run);
    this.set('db:Motor_1_DB.Reset', ack);
    this.set('db:Motor_1_DB.Speed_SP', Math.round(0.8 * FULL_SCALE));
    this.set('db:Motor_1_DB.Run', run);
    this.set('db:Motor_1_DB.Fault', fault);
    this.set('db:Motor_1_DB.Run_Time', this.runMs % 2_147_483_647);
    this.set('db:Motor_1_DB.Running', run);
    this.set('db:Motor_1_DB.Start_Mem', run);
    return events;
  }
}
