/** Raise/clear/ack records -> occurrences (one per raise). */
import type { AlarmOccurrence } from '@technician/api-contract';
import type { AlarmRecord, HmiAlarmDef } from './types.js';
import { compareIds, hash, ms } from './util.js';

export interface PairingStats {
  /** Raise followed by another raise of the same alarm without a clear in between. */
  missingClears: number;
  /** Clear with no open raise (the alarm was active before the log starts, or rows are lost). */
  orphanClears: number;
  /** Still active at the end of the log. */
  openAtEnd: number;
  overflowMessages: number;
}

const EVENT_ORDER = { raise: 0, ack: 1, clear: 2 } as const;

/** Sort records chronologically; stable and independent of input order. */
export function sortRecords(records: AlarmRecord[]): AlarmRecord[] {
  return [...records].sort(
    (a, b) =>
      ms(a.at) - ms(b.at) ||
      compareIds(a.alarmId, b.alarmId) ||
      EVENT_ORDER[a.event] - EVENT_ORDER[b.event] ||
      (a.fileId ?? '').localeCompare(b.fileId ?? '') ||
      a.row - b.row,
  );
}

/**
 * Pair records by alarm id. A raise while the alarm is open closes the open one without a clear
 * (missing clear). Acks go to the open occurrence, or to the latest unacknowledged one.
 * State and category are placeholders, filled by analyse().
 */
export function buildOccurrences(
  records: AlarmRecord[],
  hmiAlarms: HmiAlarmDef[] = [],
): { occurrences: AlarmOccurrence[]; stats: PairingStats; flags: Map<string, AlarmRecord> } {
  const defs = new Map(hmiAlarms.map((d) => [d.id, d]));
  const sorted = sortRecords(records);
  const open = new Map<string, AlarmOccurrence>();
  const lastOf = new Map<string, AlarmOccurrence>();
  const occurrences: AlarmOccurrence[] = [];
  const seen = new Map<string, number>();
  const raiseRecord = new Map<string, AlarmRecord>();
  const stats: PairingStats = { missingClears: 0, orphanClears: 0, openAtEnd: 0, overflowMessages: 0 };

  for (const r of sorted) {
    if (r.overflow && r.event === 'raise') stats.overflowMessages++;
    if (r.event === 'raise') {
      if (open.has(r.alarmId)) {
        stats.missingClears++;
        open.delete(r.alarmId);
      }
      const k = `${r.alarmId}@${r.at}`;
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      const def = defs.get(r.alarmId);
      const occ: AlarmOccurrence = {
        id: `occ_${hash(r.alarmId, r.at, n)}`,
        alarmId: r.alarmId,
        text: r.text || def?.text || r.alarmId,
        raisedAt: r.at,
        state: 'unknown',
        category: 'X2',
        reason: '',
      };
      const cls = r.alarmClass ?? def?.alarmClass;
      if (cls) occ.alarmClass = cls;
      if (r.timeFlag) occ.timeFlag = r.timeFlag;
      occurrences.push(occ);
      open.set(r.alarmId, occ);
      lastOf.set(r.alarmId, occ);
      raiseRecord.set(occ.id, r);
    } else if (r.event === 'clear') {
      const occ = open.get(r.alarmId);
      if (!occ) {
        stats.orphanClears++;
        continue;
      }
      occ.clearedAt = r.at;
      occ.durationMs = Math.max(0, ms(r.at) - ms(occ.raisedAt));
      open.delete(r.alarmId);
    } else {
      const occ = open.get(r.alarmId) ?? lastOf.get(r.alarmId);
      if (occ && !occ.ackedAt) occ.ackedAt = r.at;
    }
  }
  stats.openAtEnd = open.size;
  return { occurrences, stats, flags: raiseRecord };
}

