/**
 * v0.16 Archiver: long-term recording of chosen PLC values per machine, independent of trends.
 *
 * Trends keep every sampled value for the connection's retention (7..30 days). The archiver keeps a policy per
 * archived value ("PV"):
 *   method 'monitor'  store each change; numbers only when they moved more than `deadband` from the last stored value
 *   method 'scan'     store at most one value per `periodMs`
 *   rawDays           raw values are kept this long (1..3650)
 *   rollupDays        hourly rollups (count, min, max, mean, first, last) are kept this long (0 = none, up to 3650)
 * An hourly job rolls raw values up and applies both retentions. Archived values are always monitored by the gateway
 * (after the program checksum and write values, alarm points come next, then archived values, then open views,
 * trends and alarm cones), so they count against the connection's item budget; the overview says which ones did not fit.
 * Quality changes are stored too, so gaps and bad readings stay visible.
 *
 * Routes (scope rules of the machine apply; viewers read only):
 * GET    /api/machines/:machineId/archive/pvs                       -> ArchiveOverview
 * POST   /api/machines/:machineId/archive/pvs (admin)               body ArchivePvInput -> ArchiveAddResult (several keys at once)
 * PUT    /api/machines/:machineId/archive/pvs/:pvId (admin)         body ArchivePolicyInput -> ArchivePv
 * POST   /api/machines/:machineId/archive/pvs/:pvId/pause (admin)   -> ArchivePv
 * POST   /api/machines/:machineId/archive/pvs/:pvId/resume (admin)  -> ArchivePv
 * DELETE /api/machines/:machineId/archive/pvs/:pvId?deleteData=1 (admin) -> 204 (data kept unless deleteData=1)
 * GET    /api/machines/:machineId/archive/data?keys=a,b&from&to&process=optimized_1000 -> ArchiveSeries[]
 * GET    /api/machines/:machineId/archive/data.csv?keys&from&to&process                -> text/csv
 *
 * process (post-processing of the retrieval, per series):
 *   raw            every stored value (at most 100,000 per series)
 *   mean_<s> min_<s> max_<s> first_<s> last_<s> count_<s>   one value per bin of <s> seconds (s >= 1)
 *   optimized_<n>  raw when there are at most n values, else n/2 bins with mean and a min/max band (default, n = 1000)
 * Where the raw values have expired, the hourly rollups fill in (points marked source 'rollup'). The last value
 * before `from` is returned at `from`, so step-held values are drawn from the window's start.
 */

export type ArchiveMethod = 'monitor' | 'scan';

export interface ArchivePolicyInput {
  method?: ArchiveMethod;
  /** scan: one value per period (>= the connection's sampling, 100 ms .. 24 h). Default 10,000. */
  periodMs?: number;
  /** monitor, numbers: minimum change to store (>= 0). Default 0 = every change. */
  deadband?: number;
  /** Default 365. */
  rawDays?: number;
  /** Default 3650 (10 years). */
  rollupDays?: number;
}

export interface ArchivePvInput extends ArchivePolicyInput {
  keys: string[];
}

export interface ArchivePv {
  id: string;
  machineId: string;
  key: string;
  label: string;
  datatype?: string;
  method: ArchiveMethod;
  periodMs: number;
  deadband: number;
  rawDays: number;
  rollupDays: number;
  paused: boolean;
  createdAt: string;
  createdByName: string;
  status: ArchivePvStatus;
}

export interface ArchivePvStatus {
  /**
   * archiving        values arrive and are stored
   * paused           paused by an admin (nothing stored)
   * not-connected    no online connection, or the gateway is not connected
   * not-monitored    left out by the item budget (maxItems) or not mapped to a PLC node
   * not-in-plc       the PLC does not have this node (export and CPU differ)
   * never-connected  connected, but no value has arrived yet
   */
  state: 'archiving' | 'paused' | 'not-connected' | 'not-monitored' | 'not-in-plc' | 'never-connected';
  lastValue?: boolean | number | string | null;
  lastQuality?: string;
  lastStoredAt?: string;
  firstStoredAt?: string;
  storedRaw: number;
  stored24h: number;
  rollupHours: number;
}

export interface ArchiveOverview {
  machineId: string;
  pvs: ArchivePv[];
  totals: {
    pvs: number;
    archiving: number;
    paused: number;
    problems: number;
    storedRaw: number;
    rollupHours: number;
    /** Rough size in the database (rows x average row size). */
    approxBytes: number;
  };
  /** The connection's item budget and how many items alarm points and archived values take from it. */
  budget?: { maxItems: number; alarmPoints: number; archived: number; samplingMs: number };
}

export interface ArchiveAddResult {
  added: ArchivePv[];
  skipped: { key: string; reason: 'not-mapped' | 'already-archived' | 'not-in-plc' }[];
}

export interface ArchiveSeries {
  key: string;
  label: string;
  process: string;
  /** Same point shape as trends (SampleSeries), plus where a point came from. */
  points: { t: string; v: number | boolean | null; min?: number; max?: number; n?: number; q?: string; source?: 'raw' | 'rollup' }[];
  /** Bins / values were capped. */
  truncated?: boolean;
}
