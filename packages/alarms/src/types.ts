/** Local (package-internal) record types. Contract types come from @technician/api-contract (r2.ts). */
import type { AlarmFile, Cone, MachineState, OccurrenceLabel, StateConfig } from '@technician/api-contract';

export type TimeFlag = 'dst-ambiguous' | 'out-of-order';

/** One state change of an alarm, read from an alarm log. */
export interface AlarmRecord {
  /** Set by the caller (importFile option) so data quality can be reported per file. */
  fileId?: string;
  /** 1-based data row in the file. */
  row: number;
  alarmId: string;
  text: string;
  alarmClass?: string;
  event: 'raise' | 'clear' | 'ack';
  /** UTC ISO time. */
  at: string;
  timeFlag?: TimeFlag;
  /** A buffer overflow / lost messages system message. */
  overflow?: boolean;
  plc?: string;
}

/** HMI alarm configuration row. */
export interface HmiAlarmDef {
  id: string;
  text: string;
  alarmClass?: string;
  triggerTag?: string;
  triggerBit?: number;
}

/** One tag logging value. */
export interface TagSample {
  fileId?: string;
  row: number;
  tag: string;
  at: string;
  value: string;
  timeFlag?: TimeFlag;
}

/** One stop list row. */
export interface StopListEntry {
  fileId?: string;
  row: number;
  start: string;
  end?: string;
  planned: boolean;
  cause?: string;
  timeFlag?: TimeFlag;
}

export interface ImportOptions {
  /** IANA zone of the HMI clock, e.g. "Europe/Stockholm". */
  timezone: string;
  /** Stamped on records for per-file data quality. */
  fileId?: string;
}

export type ImportedFile = Omit<AlarmFile, 'id' | 'uploadedAt'>;

export interface ImportResult<R> {
  file: ImportedFile;
  records: R[];
}

export interface LogbookPrior {
  key: string;
  count: number;
  entryIds: string[];
}

export interface StopLabel {
  cause: string;
  byName: string;
  at: string;
  logbookEntryId?: string;
}

export interface AnalyseInput {
  records: AlarmRecord[];
  hmiAlarms?: HmiAlarmDef[];
  tagLog?: TagSample[];
  stopList?: StopListEntry[];
  states: StateConfig;
  coneFor?: (alarmId: string) => Cone | undefined;
  triggerKeyOf?: (alarmId: string) => string | undefined;
  logbookPriors?: LogbookPrior[];
  labels?: {
    /** Key `${alarmId}@${raisedAt}`. */
    occurrence?: Map<string, OccurrenceLabel>;
    /** Key: stop start ISO. */
    stop?: Map<string, StopLabel>;
  };
  /** IANA zone, used for nothing but documentation today (weekly buckets are ISO weeks in UTC). */
  timezone?: string;
  /** End of the analysed period (for "standing"); default: last time seen in the data. */
  to?: string;
}

export interface StateSegment {
  start: string;
  end: string;
  state: MachineState;
}

export type Feature = 'firstOut' | 'coneDepth' | 'lastChange' | 'logbook' | 'windowOrder';

export interface RankingWeights {
  weights: Record<Feature, number>;
  learned: boolean;
  /** Labels used for the re-fit (0 when the defaults are used). */
  labelsUsed: number;
}
