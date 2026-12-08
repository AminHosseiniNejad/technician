/**
 * R2 contract: program graph and code-to-text (S-IR), offline alarm and stop analysis (F1, offline part).
 * Display only, after the fact: nothing here changes an HMI or a PLC, and nothing is hidden from history
 * (categories only decide what the default view folds away).
 *
 * Pure logic lives in two packages that the API calls:
 * - @technician/analysis: code-to-text, program graph, condition cone, tag and alarm cards.
 * - @technician/alarms: log importers, occurrences, states, stops, categories, episodes, ranking, KPIs.
 */

// ================================================================ S-IR: code to text, graph, cone

/** Boolean / value expression recovered from LAD, FBD, STL or SCL. */
export type Expr =
  | { op: 'ref'; key: string; label: string; negated?: boolean } // key = XrefKey (tag:, db:, addr:, local:)
  | { op: 'const'; value: string }
  | { op: 'and' | 'or' | 'xor'; args: Expr[] }
  | { op: 'not'; arg: Expr }
  | { op: 'edge'; kind: 'pos' | 'neg'; arg: Expr } // P / N contacts, FP / FN
  | { op: 'cmp'; cmp: '==' | '<>' | '<' | '<=' | '>' | '>='; left: Expr; right: Expr }
  | { op: 'call'; name: string; args: { name: string; value: Expr }[] } // box, timer, counter, FB/FC call
  | { op: 'opaque'; text: string }; // could not be expressed; text shows the original

/** One assignment found in a network: `"Motor_Run" := ("Start_PB" OR "Motor_Run") AND NOT "Stop_PB"`. */
export interface Assignment {
  /** What is written. */
  target: { key: string; label: string };
  /** '=' coil/assign, 'S' set, 'R' reset, 'call-out' an output parameter of a call. */
  kind: '=' | 'S' | 'R' | 'call-out';
  expr: Expr;
  /** Rendered text, Siemens-style quotes, AND/OR/NOT, parentheses only where needed. */
  text: string;
  blockId: string;
  /** Network.index: 1-based, as in the editor, the cross-reference and logbook refs (FB10#3). */
  network: number;
}

/** Code-to-text for one network. */
export interface NetworkText {
  network: number;
  title?: string;
  language: string; // LAD, FBD, STL, SCL, GRAPH ...
  assignments: Assignment[];
  /** SCL: the source; STL: the source with each line's access annotated ("// reads Start_PB"). */
  source?: string;
  /** Why some or all of the network could not be turned into expressions. */
  notes: string[];
}

/** Typed links of the program graph. */
export type GraphEdgeKind = 'reads' | 'writes' | 'calls' | 'triggers-alarm' | 'wired-to-channel';

/**
 * One step back from a target: the conditions behind an output, ordered by the expression's own
 * order (left to right, outer to inner), each with what writes it, recursively up to `depth`.
 */
export interface ConeNode {
  key: string;
  label: string;
  /** How this operand enters the parent's expression. */
  negated: boolean;
  /** Path from the root target, e.g. ["tag:Motor_Run", "tag:Start_Enable"]. */
  path: string[];
  depth: number;
  /** Where it is written (assignments), empty for inputs/HMI commands/constants. */
  writers: { blockId: string; network: number; text: string }[];
  /** Physical input channel, if any (location key from the I/O list). */
  channel?: string;
  kind: 'input' | 'output' | 'memory' | 'db' | 'local' | 'other';
  children: ConeNode[];
  /** Cycle: this key already appears higher up the path (latches, seal-ins). */
  cycle?: boolean;
}

/** GET /api/versions/:versionId/cone?key=<XrefKey>&depth=4 -> Cone */
export interface Cone {
  root: ConeNode;
  /** Flattened leaves (inputs and commands) in order: the "why not" checklist. */
  leaves: { key: string; label: string; negated: boolean; channel?: string; depth: number }[];
  truncated: boolean;
}

/**
 * GET /api/versions/:versionId/blocks/:blockId/text -> NetworkText[]
 * GET /api/versions/:versionId/tag-card?key=<XrefKey> -> TagCard
 * GET /api/versions/:versionId/alarm-cards -> AlarmCard[]
 */
export interface TagCard {
  key: string;
  label: string;
  address?: string;
  datatype?: string;
  comment?: string;
  channel?: string;
  writers: Assignment[];
  readers: { blockId: string; network: number }[];
  alarms: { id: string; text: string }[];
  logbookEntries: number;
}

export interface AlarmCard {
  /** Alarm definition id: Classic message number, TIA Program_Alarm id, or HMI alarm id. */
  id: string;
  text: string;
  alarmClass?: string;
  source: 'program' | 'hmi';
  /** Trigger operand when known (HMI trigger tag + bit, or the Program_Alarm SIG input). */
  trigger?: { key: string; label: string };
  /** Assignments that write the trigger. */
  writers: Assignment[];
  /** Raised in the last analysed dataset (0 when none). */
  occurrences: number;
}

// ================================================================ F1: alarm datasets

/** Imported files of a dataset. */
export type AlarmFileKind =
  | 'alarm-log' // WinCC Comfort/Advanced CSV (or converted RDB), WinCC flexible CSV, WinCC Unified CSV
  | 'hmi-alarms' // HMI alarm configuration export: id, text, class, trigger tag, trigger bit
  | 'tag-log' // tag logging CSV: time, tag, value (state bits, run bit, mode)
  | 'stops'; // optional stop list CSV: start, end, planned (yes/no), cause text

export interface AlarmFile {
  id: string;
  kind: AlarmFileKind;
  fileName: string;
  /** Detected format, e.g. "wincc-advanced-csv", "wincc-unified-csv", "generic-csv". */
  format: string;
  rows: number;
  firstAt?: string;
  lastAt?: string;
  /** Problems found while reading: unknown columns, unparsable times, duplicate autumn hour. */
  warnings: string[];
  uploadedAt: string;
}

/**
 * How machine states are found. The wizard suggests mode/run bits from the code
 * (names and comments like Auto, Run, Drift, Produktion, Manuell, Mode); a technician confirms.
 */
export interface StateConfig {
  /** Tag-log key of the run bit: 1 = producing. Required for stops unless a stop list is imported. */
  runTag?: string;
  /** Optional: value of a mode tag mapped to a state. */
  modeTag?: string;
  modeMap?: Record<string, MachineState>;
  /** Minimum stop length to count as a stop, seconds (default 60). */
  minStopSeconds?: number;
  /** Alarms (ids) that are expected outside production (N1 hints), in addition to learned ones. */
  expectedOutsideProduction?: string[];
  /** Operator-action triggers (E-stop, door, mode switch): XrefKeys; suggested from the code. */
  operatorKeys?: string[];
  confirmedBy?: string;
  confirmedAt?: string;
}

export type MachineState = 'production' | 'setup' | 'maintenance' | 'stopped' | 'manual' | 'unknown';

export interface StateSuggestion {
  key: string;
  label: string;
  comment?: string;
  role: 'run' | 'mode' | 'operator';
  reason: string;
}

export type AlarmCategory = 'N1' | 'N2' | 'N3' | 'N4' | 'N5' | 'X1' | 'X2';
export const NOMINAL: readonly AlarmCategory[] = ['N1', 'N2', 'N3', 'N4'];

export interface AlarmOccurrence {
  id: string;
  alarmId: string;
  text: string;
  alarmClass?: string;
  raisedAt: string;
  clearedAt?: string;
  ackedAt?: string;
  durationMs?: number;
  state: MachineState;
  category: AlarmCategory;
  /** Which rule fired and why, e.g. "N5 chattering: 4 raises in 60 s". */
  reason: string;
  /** N2: the occurrence this one is a consequence of. */
  parentId?: string;
  episodeId?: string;
  stopId?: string;
  /** Time flagged: in the repeated autumn hour, or out of order in the file. */
  timeFlag?: 'dst-ambiguous' | 'out-of-order';
  label?: OccurrenceLabel;
}

export interface OccurrenceLabel {
  category: AlarmCategory;
  /** Free cause text or a cone key. */
  cause?: string;
  byName: string;
  at: string;
}

export interface Episode {
  id: string;
  kind: 'flood' | 'stop-window';
  start: string;
  end: string;
  count: number;
  /** First-out: earliest occurrence; ties (same timestamp) broken by the code (upstream in the cone wins). */
  firstOutId: string;
  tieBrokenByCode: boolean;
}

export interface Stop {
  id: string;
  start: string;
  end?: string;
  durationMs?: number;
  planned: boolean;
  source: 'run-tag' | 'stop-list';
  /** Cause text from the stop list, when imported (ground truth for the back-test). */
  documentedCause?: string;
}

/** "Why did it stop?" */
export interface StopCard {
  stop: Stop;
  firstAlarm?: AlarmOccurrence;
  /** Top 3 candidate causes, best first. */
  causes: CauseCandidate[];
  /** Alarms in the window (-60 s .. +10 s around the stop start), nominal ones included but marked. */
  window: AlarmOccurrence[];
  label?: { cause: string; byName: string; at: string; logbookEntryId?: string };
}

export interface CauseCandidate {
  /** Cone key (an input or command) or an alarm id. */
  key: string;
  label: string;
  score: number; // 0..1
  /** Human-readable evidence lines, each pointing at code, an alarm or the logbook. */
  evidence: { text: string; blockId?: string; network?: number; alarmId?: string; logbookEntryId?: string }[];
}

export interface AlarmKpis {
  from: string;
  to: string;
  /** ISA-18.2 / EEMUA 191 as reference only. */
  avgPer10Min: number;
  peakPer10Min: number;
  percentTimeInFlood: number;
  floods: number;
  standing: number; // active > 24 h at the end
  chattering: { alarmId: string; text: string; count: number }[];
  /** Top 10 by raise count. */
  badActors: { alarmId: string; text: string; count: number; category: AlarmCategory }[];
  byCategory: Record<AlarmCategory, number>;
  /** Share of rows the default view folds away (N1–N4). */
  hiddenShare: number;
  /** Per file 0..100 with reasons: gaps, clock drift / out-of-order, buffer overflow messages. */
  dataQuality: { fileId: string; score: number; issues: string[] }[];
  weekly: { week: string; count: number; stops: number; x1: number }[];
}

export interface AlarmDataset {
  id: string;
  machineId: string;
  name: string;
  /** Program version the logs belong to. */
  versionId: string;
  /** IANA zone of the HMI clock, e.g. "Europe/Stockholm". */
  timezone: string;
  files: AlarmFile[];
  states: StateConfig;
  analysedAt?: string;
  summary?: { occurrences: number; stops: number; x1: number; x2: number; hiddenShare: number };
  createdByName: string;
  createdAt: string;
}

/**
 * GET /api/machines/:machineId/alarm-datasets -> AlarmDataset[]
 * POST /api/machines/:machineId/alarm-datasets (admin) body { name, versionId, timezone } -> 201 AlarmDataset
 * GET /api/alarm-datasets/:id -> AlarmDataset
 * POST /api/alarm-datasets/:id/files (admin) multipart "file" + "kind" -> 201 AlarmFile
 * DELETE /api/alarm-datasets/:id/files/:fileId (admin) -> 204
 * GET /api/alarm-datasets/:id/state-suggestions -> StateSuggestion[]
 * PUT /api/alarm-datasets/:id/states (admin) body StateConfig -> AlarmDataset
 * POST /api/alarm-datasets/:id/analyse -> AlarmDataset (runs the deterministic analysis, stores results)
 * GET /api/alarm-datasets/:id/occurrences?from&to&category=X1,X2&hideNominal=1&alarmId&limit=500&offset=0
 *   -> { total: number; items: AlarmOccurrence[]; states: { start: string; end: string; state: MachineState }[] }
 * GET /api/alarm-datasets/:id/episodes -> Episode[]
 * GET /api/alarm-datasets/:id/stops -> StopCard[] newest first
 * GET /api/alarm-datasets/:id/kpis -> AlarmKpis
 * PUT /api/alarm-datasets/:id/occurrences/:occId/label body { category, cause? } -> AlarmOccurrence
 * PUT /api/alarm-datasets/:id/stops/:stopId/label body { cause, toLogbook?: boolean } -> StopCard
 *   (toLogbook: also writes a logbook fault entry linked to the cause's code)
 * GET /api/alarm-datasets/:id/backtest -> BacktestResult (stops with documentedCause)
 * Labels survive re-analysis (keyed by alarmId + raisedAt, and stop start).
 */
export interface BacktestResult {
  stopsWithCause: number;
  top1: number;
  top3: number;
  /** Share in 0..1. Target offline: top3 >= 0.6. */
  top3Share: number;
  misses: { stopId: string; documentedCause: string; candidates: string[] }[];
}
