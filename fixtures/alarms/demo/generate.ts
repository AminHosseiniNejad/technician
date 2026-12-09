/**
 * Synthetic 35-day alarm dataset for the conveyor demo machine (deterministic, seeded).
 * Run: npx tsx fixtures/alarms/demo/generate.ts
 *
 * Writes next to this file:
 * - alarm-log.csv     WinCC Advanced alarm log CSV, Windows-1252, ';', TimeString "dd.mm.yyyy hh:mm:ss"
 *                     (local Europe/Stockholm time) + Time_ms (OLE date * 1e6) with milliseconds.
 * - tag-log.csv       WinCC tag logging CSV (UTF-8 with BOM): Line_Run (run bit), Line_Mode
 *                     (1 auto, 2 setup, 3 maintenance), EStop, Door_Closed, B2_PhotoEye, PS1_Air.
 * - stops.csv         Stop list (UTF-8, Swedish headers Start;Slut;Planerad;Orsak): every stop,
 *                     planned ja/nej, documented cause on most unplanned ones.
 * - hmi-alarms.csv    HMI alarm configuration: ID;Name;Alarm text;Class;Trigger tag;Trigger bit.
 * - trigger-map.json  The demo program's logic as "tag <- reads" (block, network, text). Tests build
 *                     stub cones from it: the cone of an alarm is its trigger tag expanded through
 *                     `logic` (tags without logic are inputs). This stands in for @technician/analysis.
 * - state-config.json The StateConfig a technician would confirm for this machine.
 *
 * Content: production 24/7 with background warnings, 23 unplanned stops (E-stop, motor overload,
 * blocked photo eye, low air, outfeed jam with a same-ms tie, pump dry run, speed monitor, unknown),
 * 9 planned stops (setup, maintenance), chattering bursts, one flood, standing alarms, fleeting
 * alarms, operator E-stops during setup, a maintenance across the repeated autumn hour
 * (2026-10-25 02:00-03:00 local), one buffer-overflow system message and one out-of-order row.
 * Texts are generic Swedish/English.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeWindows1252 } from '../../../packages/alarms/src/util.js';
import { toTimeMs, wallClock } from '../../../packages/alarms/src/time.js';

const TZ = 'Europe/Stockholm';
const OUT = dirname(fileURLToPath(import.meta.url));
const MIN = 60000;
const H = 3600000;
const DAY = 86400000;
const START = Date.UTC(2026, 9, 7, 22, 0, 0); // 2026-10-08 00:00 local (CEST)
const END = START + 35 * DAY + H; // +1 h for the autumn change: 2026-11-12 00:00 local

// ---------------------------------------------------------------- seeded random
let seed = 20261025;
function rnd(): number {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
}
const between = (a: number, b: number) => a + rnd() * (b - a);
const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!;

// ---------------------------------------------------------------- the machine
interface AlarmDef {
  id: number;
  name: string;
  text: string;
  cls: 'Errors' | 'Warnings' | 'Information';
  trigger: string;
}
const ALARMS: AlarmDef[] = [
  { id: 1, name: 'EStop_Alarm', text: 'Nödstopp aktiverad', cls: 'Errors', trigger: 'EStop' },
  { id: 2, name: 'Door_Alarm', text: 'Skyddslucka öppen', cls: 'Errors', trigger: 'Door_Closed' },
  { id: 3, name: 'M1_Overload_Alarm', text: 'Motor M1 överlast', cls: 'Errors', trigger: 'M1_Overload' },
  { id: 4, name: 'M1_Feedback_Alarm', text: 'Motor M1 no feedback', cls: 'Errors', trigger: 'M1_Fault' },
  { id: 5, name: 'Line_Stopped_Alarm', text: 'Transportband stoppat', cls: 'Errors', trigger: 'Line_Stopped' },
  { id: 6, name: 'B2_Alarm', text: 'Fotocell B2 blockerad', cls: 'Errors', trigger: 'B2_Blocked' },
  { id: 7, name: 'P1_DryRun_Alarm', text: 'Pump P1 dry run', cls: 'Errors', trigger: 'P1_DryRun' },
  { id: 8, name: 'Level_Low_Alarm', text: 'Nivå tank låg', cls: 'Warnings', trigger: 'Level_Low' },
  { id: 9, name: 'Air_Low_Alarm', text: 'Tryckluft låg', cls: 'Errors', trigger: 'Air_Low' },
  { id: 10, name: 'S3_Alarm', text: 'Speed monitor S3 fault', cls: 'Errors', trigger: 'S3_SpeedFault' },
  { id: 11, name: 'Lube_Alarm', text: 'Smörjning: service snart', cls: 'Warnings', trigger: 'Lube_Due' },
  { id: 13, name: 'Shift_Info', text: 'Skiftbyte', cls: 'Information', trigger: 'Shift_Change' },
  { id: 14, name: 'M2_Temp_Alarm', text: 'Motor M2 temperatur hög', cls: 'Warnings', trigger: 'M2_TempHigh' },
  { id: 15, name: 'Comm_Alarm', text: 'HMI–PLC communication disturbed', cls: 'Errors', trigger: 'HMI_CommFault' },
  { id: 16, name: 'Recipe_Info', text: 'Receptbyte pågår', cls: 'Information', trigger: 'Recipe_Change' },
  { id: 17, name: 'Manual_Info', text: 'Manual mode active', cls: 'Information', trigger: 'Manual_Active' },
  { id: 18, name: 'Safety_Alarm', text: 'Säkerhetsrelä ej återställt', cls: 'Errors', trigger: 'Safety_NotReset' },
  { id: 19, name: 'Belt_Alarm', text: 'Band B1 snedgång', cls: 'Errors', trigger: 'Belt_Align' },
  { id: 20, name: 'Outfeed_Alarm', text: 'Kollision utmatning', cls: 'Errors', trigger: 'Outfeed_Jam' },
  { id: 21, name: 'B5_Alarm', text: 'Givare B5 signalfel', cls: 'Errors', trigger: 'B5_SignalFault' },
  { id: 22, name: 'Hyd_Alarm', text: 'Hydraultryck varning', cls: 'Warnings', trigger: 'Hyd_PressWarn' },
  { id: 23, name: 'Filter_Alarm', text: 'Filter F1 smutsigt', cls: 'Warnings', trigger: 'Filter_Dirty' },
];
const CLASS_NO = { Errors: 1, Warnings: 2, Information: 2 } as const;

/** The program's logic: tag <- tags it is computed from (block, network index, rendered text). */
const LOGIC: Record<string, { block: string; network: number; reads: string[]; text: string }> = {
  M1_Fault: { block: 'FB10', network: 1, reads: ['M1_Contactor_FB', 'M1_Overload', 'Enable_SW'], text: '"M1_Fault" := "M1_Run_Cmd" AND NOT "M1_Contactor_FB" OR "M1_Overload"' },
  Line_Stopped: {
    block: 'FB1',
    network: 7,
    reads: ['M1_Fault', 'B2_Blocked', 'EStop', 'Air_Low', 'S3_SpeedFault', 'Outfeed_Jam', 'P1_DryRun'],
    text: '"Line_Stopped" := NOT "Line_Run"',
  },
  B2_Blocked: { block: 'FB1', network: 3, reads: ['B2_PhotoEye', 'Outfeed_Jam'], text: '"B2_Blocked" := NOT "B2_PhotoEye" AND "T_B2".Q OR "Outfeed_Jam"' },
  Outfeed_Jam: { block: 'FB1', network: 4, reads: ['B7_Outfeed'], text: '"Outfeed_Jam" := NOT "B7_Outfeed" AND "T_B7".Q' },
  P1_DryRun: { block: 'FB20', network: 2, reads: ['Level_Low', 'P1_Run_FB'], text: '"P1_DryRun" := "P1_Run_FB" AND "Level_Low"' },
  Level_Low: { block: 'FC5', network: 0, reads: ['Level_Raw'], text: '"Level_Low" := "Level_Raw" < 2000' },
  Air_Low: { block: 'FB1', network: 5, reads: ['PS1_Air'], text: '"Air_Low" := NOT "PS1_Air"' },
  S3_SpeedFault: { block: 'FB10', network: 3, reads: ['S3_Speed', 'M1_Run'], text: '"S3_SpeedFault" := "M1_Run" AND NOT "S3_Speed"' },
  Safety_NotReset: { block: 'FB1', network: 0, reads: ['EStop', 'Door_Closed', 'Safety_Reset_PB'], text: '"Safety_NotReset" := NOT "EStop" OR NOT "Door_Closed" OR NOT "Safety_Reset_PB"' },
  Lube_Due: { block: 'FC2', network: 2, reads: ['Lube_Counter'], text: '"Lube_Due" := "Lube_Counter" > 50000' },
  M2_TempHigh: { block: 'FC2', network: 4, reads: ['M2_Temp'], text: '"M2_TempHigh" := "M2_Temp" > 850' },
  Recipe_Change: { block: 'FC7', network: 0, reads: ['Recipe_No', 'Line_Mode'], text: '"Recipe_Change" := "Line_Mode" = 2' },
  Manual_Active: { block: 'FB1', network: 1, reads: ['Line_Mode'], text: '"Manual_Active" := "Line_Mode" = 3' },
  Belt_Align: { block: 'FB1', network: 6, reads: ['S7_BeltEdge'], text: '"Belt_Align" := "S7_BeltEdge"' },
  B5_SignalFault: { block: 'FC2', network: 5, reads: ['B5_Sensor'], text: '"B5_SignalFault" := NOT "B5_Sensor".OK' },
  Hyd_PressWarn: { block: 'FC2', network: 6, reads: ['PT2_Hyd'], text: '"Hyd_PressWarn" := "PT2_Hyd" < 120' },
  Filter_Dirty: { block: 'FC2', network: 7, reads: ['F1_DiffP'], text: '"Filter_Dirty" := "F1_DiffP"' },
};

// ---------------------------------------------------------------- event store
interface AlarmEv {
  t: number;
  id: number | 'SYS';
  state: 0 | 1 | 2;
  seq: number;
}
interface TagEv {
  t: number;
  tag: string;
  value: string;
  seq: number;
}
let seq = 0;
const alarmEvs: AlarmEv[] = [];
const tagEvs: TagEv[] = [];
const busy: { a: number; b: number }[] = [];
const stops: { start: number; end: number; planned: boolean; cause?: string }[] = [];

const isBusy = (a: number, b: number) => busy.some((x) => a < x.b && b > x.a);

function alarm(id: number, t: number, dur?: number, ack = true): void {
  const def = ALARMS.find((a) => a.id === id)!;
  alarmEvs.push({ t: Math.round(t), id, state: 1, seq: seq++ });
  if (dur !== undefined) alarmEvs.push({ t: Math.round(t + dur), id, state: 0, seq: seq++ });
  if (ack && def.cls === 'Errors') alarmEvs.push({ t: Math.round(t + between(4000, 40000)), id, state: 2, seq: seq++ });
}
function tag(name: string, t: number, value: string | number): void {
  tagEvs.push({ t: Math.round(t), tag: name, value: String(value), seq: seq++ });
}

// initial values
tag('Line_Run', START, 1);
tag('Line_Mode', START, 1);
tag('EStop', START, 1);
tag('Door_Closed', START, 1);
tag('B2_PhotoEye', START, 1);
tag('PS1_Air', START, 1);

// ---------------------------------------------------------------- planned stops
function plannedStop(start: number, dur: number, mode: 2 | 3, cause: string, extra: (s: number, e: number) => void): void {
  const end = start + dur;
  tag('Line_Run', start, 0);
  tag('Line_Mode', start + 15000, mode);
  tag('Line_Mode', end - 30000, 1);
  tag('Line_Run', end, 1);
  busy.push({ a: start - 3 * H, b: end + 3 * H });
  stops.push({ start, end, planned: true, cause });
  extra(start, end);
}

const SETUP_DAYS = [2, 8, 13, 19, 26, 31];
SETUP_DAYS.forEach((d, n) => {
  const s = START + d * DAY + 9 * H + Math.round(between(0, 90)) * MIN; // ~09:00-10:30 local
  const dur = n === 4 ? 150 * MIN : Math.round(between(35, 45)) * MIN; // one overlong setup -> recipe alarm X2
  plannedStop(s, dur, 2, 'Receptbyte', (a, e) => {
    alarm(16, a + 20000, e - a - 60000);
    if (n % 2 === 0) {
      // operator presses the E-stop while setting up (N3)
      const p = a + 5 * MIN + between(0, 60000);
      tag('EStop', p - 300, 0);
      alarm(1, p, 2 * MIN);
      alarm(18, p + 4000, 2 * MIN + 30000);
      tag('EStop', p + 2 * MIN - 500, 1);
    }
    const door = a + 9 * MIN + between(0, 60000);
    tag('Door_Closed', door - 200, 0);
    alarm(2, door, 3 * MIN);
    tag('Door_Closed', door + 3 * MIN, 1);
  });
});

function maintenance(start: number, dur: number): void {
  plannedStop(start, dur, 3, 'Planerat underhåll', (a, e) => {
    alarm(17, a + 25000, 40 * MIN);
    const door = a + 50 * MIN;
    tag('Door_Closed', door - 200, 0);
    alarm(2, door, 20 * MIN);
    tag('Door_Closed', door + 20 * MIN, 1);
    alarm(17, door + 25 * MIN, 15 * MIN);
    void e;
  });
}
maintenance(START + 6 * DAY + 11 * H, 2 * H);
maintenance(START + 28 * DAY + 11 * H, 2 * H);
// 2026-10-25 01:30 CEST (23:30 UTC on the 24th) .. 03:30 CET (02:30 UTC): spans the repeated hour.
{
  const a = Date.UTC(2026, 9, 24, 23, 30);
  const e = Date.UTC(2026, 9, 25, 2, 30);
  plannedStop(a, e - a, 3, 'Planerat underhåll (natt)', () => {
    alarm(17, Date.UTC(2026, 9, 25, 0, 10), 30 * MIN); // 02:10 .. 02:40 CEST
    tag('EStop', Date.UTC(2026, 9, 25, 0, 50), 0); // 02:50 CEST
    alarm(1, Date.UTC(2026, 9, 25, 0, 50, 0, 300), 15 * MIN); // cleared 02:05 CET
    tag('EStop', Date.UTC(2026, 9, 25, 1, 5), 1); // 02:05 CET (second pass)
    alarm(17, Date.UTC(2026, 9, 25, 1, 20), 20 * MIN); // 02:20 .. 02:40 CET
  });
}

// ---------------------------------------------------------------- unplanned stops
type Scenario = { kind: string; causes: (string | undefined)[]; run: (s: number) => void };
const SCENARIOS: Scenario[] = [
  {
    kind: 'estop',
    causes: ['Nödstopp aktiverad av operatör', undefined, 'Nödstopp aktiverad – låda i vägen', 'Operatör tryckte nödstopp aktiverad'],
    run: (s) => {
      tag('EStop', s - 600, 0);
      alarm(1, s - 500, 3 * MIN);
      alarm(5, s + 1200, 5 * MIN);
      alarm(18, s + 2000, 4 * MIN);
      tag('EStop', s + 3 * MIN - 600, 1);
    },
  },
  {
    kind: 'm1',
    causes: ['Motor M1 överlast, motorskydd återställt', 'Motor M1 överlast', 'Motor M1 överlast – lager kärvar'],
    run: (s) => {
      alarm(3, s - 2100, 8 * MIN);
      alarm(4, s - 1000, 8 * MIN);
      alarm(5, s + 1100, 9 * MIN);
    },
  },
  {
    kind: 'b2',
    causes: ['B2_PhotoEye smutsig, rengjord', undefined, 'Smuts på B2_PhotoEye', 'B2_PhotoEye feljusterad'],
    run: (s) => {
      tag('B2_PhotoEye', s - 6000, 0);
      alarm(6, s - 3200, 4 * MIN);
      alarm(5, s + 1000, 5 * MIN);
      tag('B2_PhotoEye', s + 4 * MIN, 1);
    },
  },
  {
    kind: 'air',
    causes: ['Tryckluft låg i hallen', 'Tryckluft låg – kompressor stoppad', 'Tryckluft låg'],
    run: (s) => {
      tag('PS1_Air', s - 9000, 0);
      alarm(9, s - 4000, 6 * MIN);
      alarm(5, s + 1000, 7 * MIN);
      tag('PS1_Air', s + 6 * MIN, 1);
    },
  },
  {
    kind: 'outfeed',
    causes: ['Kollision utmatning, låda fastnade', 'Kollision utmatning', 'Outfeed: kollision utmatning, rensat'],
    run: (s) => {
      // same millisecond: the code decides (Outfeed_Jam is in the cone of B2_Blocked)
      alarm(6, s - 2500, 6 * MIN);
      alarm(20, s - 2500, 6 * MIN);
      alarm(5, s + 1000, 7 * MIN);
      const door = s + 2 * MIN;
      tag('Door_Closed', door - 200, 0);
      alarm(2, door, 3 * MIN);
      tag('Door_Closed', door + 3 * MIN, 1);
    },
  },
  {
    kind: 'pump',
    causes: ['Nivå tank låg, påfyllning sen', 'Nivå tank låg'],
    run: (s) => {
      alarm(8, s - 30000, 10 * MIN);
      alarm(7, s - 1500, 9 * MIN);
      alarm(5, s + 1000, 10 * MIN);
    },
  },
  {
    kind: 's3',
    causes: ['S3_Speed givare lös', 'Givare S3_Speed bytt'],
    run: (s) => {
      alarm(10, s - 1800, 12 * MIN);
      alarm(5, s + 1000, 12 * MIN);
    },
  },
  {
    kind: 'unknown',
    causes: ['Okänd orsak, återstartad', undefined],
    run: (s) => {
      alarm(5, s + 1000, 4 * MIN);
    },
  },
];
const unplannedPlan: { sc: Scenario; cause: string | undefined }[] = [];
for (const sc of SCENARIOS) for (const c of sc.causes) unplannedPlan.push({ sc, cause: c });
// shuffle deterministically
for (let i = unplannedPlan.length - 1; i > 0; i--) {
  const j = Math.floor(rnd() * (i + 1));
  [unplannedPlan[i], unplannedPlan[j]] = [unplannedPlan[j]!, unplannedPlan[i]!];
}
const FLOOD_AT = START + 18 * DAY + 8 * H; // 10:00 local
busy.push({ a: FLOOD_AT - 2 * H, b: FLOOD_AT + 2 * H });
const DST_DAY = { a: Date.UTC(2026, 9, 24, 18), b: Date.UTC(2026, 9, 25, 8) };
busy.push(DST_DAY);
for (const { sc, cause } of unplannedPlan) {
  let s = 0;
  for (let tries = 0; tries < 1000; tries++) {
    s = Math.round(between(START + 6 * H, END - 6 * H) / 1000) * 1000 + Math.round(between(0, 999));
    if (!isBusy(s - 3 * H, s + 3 * H)) break;
  }
  const dur = Math.round(between(4, 25)) * MIN + Math.round(between(0, 59)) * 1000;
  tag('Line_Run', s, 0);
  tag('Line_Run', s + dur, 1);
  sc.run(s);
  busy.push({ a: s - 3 * H, b: s + dur + 3 * H });
  stops.push({ start: s, end: s + dur, planned: false, cause });
}
// re-mark busy with real stop intervals only (for background placement)
const stopIntervals = stops.map((s) => ({ a: s.start - 4 * MIN, b: s.end + 2 * MIN }));
const inStop = (t: number) => stopIntervals.some((x) => t >= x.a && t <= x.b);

// ---------------------------------------------------------------- flood (no stop)
{
  let t = FLOOD_AT;
  alarm(15, t, 50000);
  const seqIds = [14, 22, 23, 19, 21, 8, 10, 9, 14, 22, 6, 23, 19, 21];
  for (const id of seqIds) {
    t += between(4000, 15000);
    alarm(id, t, between(20000, 90000));
  }
}

// ---------------------------------------------------------------- nuisance and noise
// standing: lubrication warning for 4 days, and one never cleared near the end
alarm(11, START + 4 * DAY + 8 * H, 4 * DAY + 3 * H);
alarm(11, START + 31 * DAY + 14 * H + 17 * MIN, undefined);
// chattering bursts of B5
for (let n = 0; n < 6; n++) {
  let t = 0;
  do t = between(START + DAY, END - DAY);
  while (inStop(t) || isBusy(t, t) || Math.abs(t - FLOOD_AT) < 3 * H);
  for (let k = 0; k < 4; k++) {
    alarm(21, t, between(2500, 6000));
    t += between(9000, 14000);
  }
}
// fleeting comm faults
for (let n = 0; n < 50; n++) {
  const t = between(START + 2 * H, END - 2 * H);
  if (inStop(t)) continue;
  alarm(15, t, between(300, 1500), false);
}
// background warnings every 12..32 min in production, shift change info at 06, 14, 22 local
for (let t = START + 7 * MIN; t < END - 10 * MIN; t += between(12, 32) * MIN) {
  if (inStop(t)) continue;
  if (rnd() < 0.05) alarm(19, t, between(2, 5) * MIN);
  else alarm(pick([14, 14, 22, 23]), t, between(15000, 50000));
}
for (let d = 0; d < 35; d++) {
  for (const hh of [6, 14, 22]) {
    const local = START + d * DAY + hh * H;
    const t = local - (wallClock(local, TZ) - local - 2 * H) + 5000; // keep the local hour after the change
    if (!inStop(t)) alarm(13, t, 10000, false);
  }
}
// an alarm active before the log starts: clear only
alarmEvs.push({ t: START + 5 * MIN, id: 23, state: 0, seq: seq++ });

// ---------------------------------------------------------------- write files
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
function localString(utc: number): { ts: string; tms: string } {
  const w = wallClock(utc, TZ);
  const d = new Date(w);
  const ts = `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  return { ts, tms: toTimeMs(w) };
}
const q = (s: string | number) => `"${String(s).replace(/"/g, '""')}"`;

alarmEvs.sort((a, b) => a.t - b.t || a.seq - b.seq);
const alarmLines = [
  ['Time_ms', 'MsgProc', 'StateAfter', 'MsgClass', 'MsgNumber', 'Var1', 'Var2', 'Var3', 'Var4', 'Var5', 'Var6', 'Var7', 'Var8', 'TimeString', 'MsgText', 'PLC']
    .map(q)
    .join(';'),
];
const overflowAt = START + 22 * DAY + 12 * H + 3 * MIN;
let overflowWritten = false;
let outOfOrderWritten = false;
let lastWritten = START;
for (const e of alarmEvs) {
  if (!overflowWritten && e.t > overflowAt) {
    const { ts, tms } = localString(overflowAt);
    alarmLines.push([tms, 3, 1, 3, 110001, '', '', '', '', '', '', '', '', ts, 'Larmbuffert överfyllning – meddelanden förlorade', ''].map(q).join(';'));
    const c = localString(overflowAt + 4000);
    alarmLines.push([c.tms, 3, 0, 3, 110001, '', '', '', '', '', '', '', '', c.ts, 'Larmbuffert överfyllning – meddelanden förlorade', ''].map(q).join(';'));
    overflowWritten = true;
  }
  const def = e.id === 'SYS' ? undefined : ALARMS.find((a) => a.id === e.id)!;
  let t = e.t;
  // one row written with a clock behind (out of order)
  if (!outOfOrderWritten && e.t > START + 12 * DAY + 10 * H && e.state === 1 && def && def.cls === 'Warnings') {
    t = lastWritten - 30000; // clock 30 s behind the previous row
    outOfOrderWritten = true;
  }
  lastWritten = e.t;
  const { ts, tms } = localString(t);
  alarmLines.push([tms, 1, e.state, CLASS_NO[def!.cls], def!.id, '', '', '', '', '', '', '', '', ts, def!.text, 'PLC_1'].map(q).join(';'));
}
writeFileSync(join(OUT, 'alarm-log.csv'), encodeWindows1252(alarmLines.join('\r\n') + '\r\n'));

tagEvs.sort((a, b) => a.t - b.t || a.seq - b.seq);
const tagLines = [['VarName', 'TimeString', 'VarValue', 'Validity', 'Time_ms'].map(q).join(';')];
for (const e of tagEvs) {
  const { ts, tms } = localString(e.t);
  tagLines.push([e.tag, ts, e.value, 1, tms].map(q).join(';'));
}
writeFileSync(join(OUT, 'tag-log.csv'), '﻿' + tagLines.join('\r\n') + '\r\n', 'utf8');

stops.sort((a, b) => a.start - b.start);
const minute = (u: number) => {
  const { ts } = localString(u);
  const [d, tm] = ts.split(' ');
  const [dd, mm, yy] = d!.split('.');
  return `${yy}-${mm}-${dd} ${tm!.slice(0, 5)}`;
};
const stopLines = ['Start;Slut;Planerad;Orsak'];
for (const s of stops) stopLines.push([minute(s.start), minute(s.end), s.planned ? 'ja' : 'nej', s.cause ?? ''].join(';'));
writeFileSync(join(OUT, 'stops.csv'), stopLines.join('\r\n') + '\r\n', 'utf8');

const hmiLines = ['ID;Name;Alarm text;Class;Trigger tag;Trigger bit'];
for (const a of ALARMS) hmiLines.push([a.id, a.name, a.text, a.cls, a.trigger, 0].join(';'));
writeFileSync(join(OUT, 'hmi-alarms.csv'), hmiLines.join('\r\n') + '\r\n', 'utf8');

writeFileSync(
  join(OUT, 'trigger-map.json'),
  JSON.stringify({ alarms: Object.fromEntries(ALARMS.map((a) => [String(a.id), `tag:${a.trigger}`])), logic: LOGIC }, null, 2) + '\n',
);
writeFileSync(
  join(OUT, 'state-config.json'),
  JSON.stringify(
    {
      runTag: 'Line_Run',
      modeTag: 'Line_Mode',
      modeMap: { '1': 'production', '2': 'setup', '3': 'maintenance' },
      minStopSeconds: 60,
      expectedOutsideProduction: ['17'],
      operatorKeys: ['tag:EStop', 'tag:Door_Closed'],
    },
    null,
    2,
  ) + '\n',
);
const unplanned = stops.filter((s) => !s.planned);
console.log(
  `alarm rows ${alarmLines.length - 1}, tag rows ${tagLines.length - 1}, stops ${stops.length} (unplanned ${unplanned.length}, documented ${unplanned.filter((s) => s.cause).length})`,
);
