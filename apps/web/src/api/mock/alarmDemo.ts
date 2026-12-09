/**
 * Synthetic three-week alarm history for the demo conveyor (machine m1, program version m1-v2).
 * Deterministic (seeded). Trigger tags match the demo program in ./program.ts, so the real
 * @technician/analysis cones and @technician/alarms ranking produce meaningful stop cards.
 * All texts are generic; nothing here describes a real plant.
 */
import type { AlarmRecord, HmiAlarmDef, StopListEntry, TagSample } from '@technician/alarms';
import type { StateConfig } from '@technician/api-contract';

export const DEMO_TZ = 'Europe/Stockholm';

export const DEMO_HMI: HmiAlarmDef[] = [
  { id: '1', text: 'Nödstopp aktiverat', alarmClass: 'Errors', triggerTag: 'EStop_OK', triggerBit: 0 },
  { id: '2', text: 'Skyddslucka öppen', alarmClass: 'Errors', triggerTag: 'Guard_Closed', triggerBit: 0 },
  { id: '3', text: 'Motor 1: återkoppling saknas', alarmClass: 'Errors', triggerTag: 'Motor1_Fault', triggerBit: 0 },
  { id: '4', text: 'Gemensamt fel', alarmClass: 'Errors', triggerTag: 'Fault_Active', triggerBit: 0 },
  { id: '5', text: 'Nivå hög i tank', alarmClass: 'Warnings', triggerTag: 'Level_Alarm', triggerBit: 0 },
  { id: '6', text: 'Stopp från panel', alarmClass: 'Information', triggerTag: 'Stop_PB', triggerBit: 0 },
  { id: '7', text: 'Tryckluft låg', alarmClass: 'Errors' },
  { id: '8', text: 'Varvtal avviker från börvärde', alarmClass: 'Warnings' },
  { id: '9', text: 'Skiftbyte', alarmClass: 'Information' },
  { id: '10', text: 'Manuellt läge aktivt', alarmClass: 'Information', triggerTag: 'Auto_Mode', triggerBit: 0 },
  { id: '11', text: 'Kommunikation HMI–PLC störd', alarmClass: 'Errors' },
  { id: '12', text: 'Felkvittering från panel', alarmClass: 'Information', triggerTag: 'Fault_Ack', triggerBit: 0 },
];

export const DEMO_STATES: StateConfig = {
  runTag: 'System_Running',
  modeTag: 'Auto_Mode',
  modeMap: { '1': 'production', '0': 'setup' },
  minStopSeconds: 60,
  expectedOutsideProduction: ['10'],
  operatorKeys: ['tag:EStop_OK', 'tag:Guard_Closed', 'tag:Stop_PB'],
  confirmedBy: 'Admin (demo)',
  confirmedAt: '2026-12-01T09:12:00Z',
};

const S = 1000;
const MIN = 60 * S;
const H = 60 * MIN;
const DAY = 24 * H;
/** 2026-11-09 00:00 local (CET, UTC+1). */
export const DEMO_START = Date.UTC(2026, 10, 8, 23, 0, 0);
export const DEMO_DAYS = 21;
const END = DEMO_START + DEMO_DAYS * DAY;
const LOCAL = H; // CET all period

export interface DemoData {
  records: AlarmRecord[];
  tagLog: TagSample[];
  stopList: StopListEntry[];
}

type Cause = 'motor' | 'estop' | 'guard' | 'air' | 'unknown';
const CAUSE_TEXT: Record<Cause, string[]> = {
  motor: ['Motor 1: återkoppling saknas', 'Kontaktor K1 hänger, återkoppling saknas', 'Motor 1 återkoppling'],
  estop: ['Nödstopp aktiverat – låda i vägen', 'Nödstopp av operatör'],
  guard: ['Skyddslucka öppnad under drift'],
  air: ['Tryckluft låg – kompressor', 'Tryckluft låg'],
  unknown: ['Okänd orsak', ''],
};

export function generateDemo(seed = 20261109): DemoData {
  let s = seed;
  const rnd = () => {
    s = (s + 0x6d2b79f5) | 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const between = (a: number, b: number) => a + rnd() * (b - a);
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const iso = (t: number) => new Date(Math.round(t)).toISOString();
  const def = (id: string) => DEMO_HMI.find((d) => d.id === id)!;

  const recs: Omit<AlarmRecord, 'row'>[] = [];
  const tags: Omit<TagSample, 'row'>[] = [];
  const stopList: Omit<StopListEntry, 'row'>[] = [];
  const alarm = (id: string, at: number, dur: number | undefined, ackAfter?: number) => {
    const d = def(id);
    recs.push({ fileId: 'f-log', alarmId: id, text: d.text, alarmClass: d.alarmClass, event: 'raise', at: iso(at) });
    if (ackAfter !== undefined) recs.push({ fileId: 'f-log', alarmId: id, text: d.text, alarmClass: d.alarmClass, event: 'ack', at: iso(at + ackAfter) });
    if (dur !== undefined) recs.push({ fileId: 'f-log', alarmId: id, text: d.text, alarmClass: d.alarmClass, event: 'clear', at: iso(at + dur) });
  };
  const tag = (name: string, at: number, value: string) => tags.push({ fileId: 'f-tags', tag: name, at: iso(at), value });

  tag('System_Running', DEMO_START, '1');
  tag('Auto_Mode', DEMO_START, '1');

  // Busy intervals (stops, setups) so events never overlap.
  const busy: [number, number][] = [];
  const free = (a: number, b: number) => busy.every(([x, y]) => b + 20 * MIN < x || a > y + 20 * MIN);

  // ---- planned setups: weekdays 10:00 local, 25..55 min, mode 0 (setup)
  for (let d = 0; d < DEMO_DAYS; d++) {
    const dayStart = DEMO_START + d * DAY;
    const weekday = new Date(dayStart + LOCAL + 12 * H).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const a = dayStart + 10 * H + between(-10, 10) * MIN;
    const b = a + between(25, 55) * MIN;
    busy.push([a, b]);
    tag('Auto_Mode', a, '0');
    tag('System_Running', a + 4 * S, '0');
    alarm('10', a + 1 * S, b - a);
    // The operator opens the guard during setup (expected outside production).
    alarm('2', a + between(3, 8) * MIN, between(2, 6) * MIN, 20 * S);
    if (rnd() < 0.3) alarm('1', a + between(10, 15) * MIN, between(30, 90) * S, 10 * S);
    tag('Auto_Mode', b, '1');
    tag('System_Running', b + 20 * S, '1');
    stopList.push({ fileId: 'f-stops', start: iso(a + 4 * S), end: iso(b + 20 * S), planned: true, cause: 'Omställning' });
  }

  // ---- unplanned stops
  const causes: Cause[] = ['motor', 'motor', 'motor', 'estop', 'estop', 'guard', 'air', 'air', 'unknown'];
  let made = 0;
  for (let tries = 0; made < 22 && tries < 400; tries++) {
    const at = DEMO_START + between(0.3, DEMO_DAYS - 0.3) * DAY;
    const dur = between(3, 18) * MIN;
    if (!free(at - 2 * MIN, at + dur)) continue;
    busy.push([at - 2 * MIN, at + dur]);
    made++;
    const cause = pick(causes);
    let runOff = at;
    switch (cause) {
      case 'motor':
        // Same-millisecond tie: the common fault is raised in the same scan as the motor fault;
        // the code says Motor1_Fault sets Fault_Active, so the motor alarm is first-out.
        alarm('4', at, dur - 30 * S, 15 * S);
        alarm('3', at, dur - 40 * S, 15 * S);
        runOff = at + 1200;
        alarm('12', at + dur - 45 * S, 2 * S);
        break;
      case 'estop':
        alarm('1', at, between(40, 200) * S, 8 * S);
        runOff = at + 300;
        break;
      case 'guard':
        alarm('2', at, between(60, 240) * S, 12 * S);
        runOff = at + 500;
        break;
      case 'air':
        alarm('7', at, dur - 60 * S, 30 * S);
        alarm('3', at + 18 * S, dur - 80 * S, 40 * S);
        alarm('4', at + 18 * S + 40, dur - 80 * S, 40 * S);
        runOff = at + 19 * S;
        alarm('12', at + dur - 70 * S, 2 * S);
        break;
      case 'unknown':
        runOff = at;
        alarm('6', at + 2 * S, 3 * S);
        break;
    }
    tag('System_Running', runOff, '0');
    tag('System_Running', at + dur, '1');
    const text = pick(CAUSE_TEXT[cause]);
    // About one stop in five has no documented cause in the stop list.
    stopList.push({ fileId: 'f-stops', start: iso(runOff), end: iso(at + dur), planned: false, ...(text && rnd() > 0.2 ? { cause: text } : {}) });
  }

  // ---- background
  for (let d = 0; d < DEMO_DAYS; d++) {
    const dayStart = DEMO_START + d * DAY;
    for (const h of [6, 14, 22]) alarm('9', dayStart + h * H, 1 * MIN);
    const levels = 1 + Math.floor(rnd() * 3);
    for (let i = 0; i < levels; i++) alarm('5', dayStart + between(0, 24) * H, between(2, 10) * MIN, between(30, 120) * S);
    if (d % 2 === 1) {
      // Chattering speed deviation: 5..8 raises within ~90 s.
      let t = dayStart + between(1, 23) * H;
      const n = 5 + Math.floor(rnd() * 4);
      for (let i = 0; i < n; i++) {
        alarm('8', t, between(2, 8) * S);
        t += between(8, 16) * S;
      }
    }
    if (d % 3 === 2) alarm('11', dayStart + between(0, 24) * H, between(800, 1900));
  }
  // One flood on day 12: many alarms within a few minutes, no stop.
  {
    let t = DEMO_START + 12 * DAY + 13 * H + 7 * MIN;
    alarm('11', t, 4 * MIN, 20 * S);
    for (let i = 0; i < 14; i++) {
      t += between(8, 20) * S;
      alarm(pick(['5', '8', '8', '7', '11']), t, between(5, 50) * S);
    }
  }
  // A standing alarm: raised 30 h before the end and never cleared.
  alarm('5', END - 30 * H, undefined, 5 * MIN);

  const byTime = <T extends { at: string }>(a: T, b: T) => a.at.localeCompare(b.at);
  const records = recs.sort(byTime).map((r, i) => ({ ...r, row: i + 1 }));
  // One buffer-overflow system message, as WinCC writes it.
  const ovAt = DEMO_START + 15 * DAY + 3 * H;
  records.push({ fileId: 'f-log', row: records.length + 1, alarmId: '110001', text: 'Meddelandebuffert överfull', alarmClass: 'System', event: 'raise', at: iso(ovAt), overflow: true });
  return {
    records,
    tagLog: tags.sort(byTime).map((x, i) => ({ ...x, row: i + 1 })),
    stopList: stopList.sort((a, b) => a.start.localeCompare(b.start)).map((x, i) => ({ ...x, row: i + 1 })),
  };
}

export const DEMO_END = END;
