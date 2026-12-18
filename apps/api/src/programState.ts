import type { ProgramStatusState } from '@technician/api-contract';
import type { Db } from './db.js';

/**
 * Program status per machine (sync contract, parts 2 + 3), computed from the database only so the machine list
 * can show a badge without loading program models:
 *   no-version     nothing uploaded
 *   drift          the drift tracker has an open episode (program_checksum_state.drift_since)
 *   change-logged  a logbook entry with programChanged = true occurred after the latest upload (machine-written
 *                  drift entries excluded: they belong to the drift state)
 *   unconfirmed    a Good checksum is read, but the latest version has not been confirmed against it
 *   ok             otherwise
 */
export const ORIGIN_DRIFT = 'checksum-drift';

export interface StateInputs {
  hasVersion: boolean;
  drifting: boolean;
  changesAfterUpload: number;
  /** The machine has an online connection and a Good checksum value was read. */
  checksumRead: boolean;
  /** A baseline exists for the latest version. */
  latestConfirmed: boolean;
}

export function stateOf(s: StateInputs): ProgramStatusState {
  if (!s.hasVersion) return 'no-version';
  if (s.drifting) return 'drift';
  if (s.changesAfterUpload > 0) return 'change-logged';
  if (s.checksumRead && !s.latestConfirmed) return 'unconfirmed';
  return 'ok';
}

/** SQL (FROM + condition): entries (head revision) that changed the program after the machine's latest upload. */
export const CHANGES_FROM = `logbook_entries e
  JOIN logbook_revisions r ON r.entry_id = e.id AND r.revision = e.head_revision
  JOIN LATERAL (SELECT v.created_at FROM program_versions v WHERE v.machine_id = e.machine_id ORDER BY v.seq DESC LIMIT 1) lv ON true`;
export const CHANGES_WHERE = `coalesce(r.program_changed, r.type = 'change') AND e.occurred_at > lv.created_at AND e.origin IS DISTINCT FROM '${ORIGIN_DRIFT}'`;

/** Program status of several machines at once (machine list badges). */
export async function programStates(db: Db, machineIds: string[]): Promise<Map<string, ProgramStatusState>> {
  const out = new Map<string, ProgramStatusState>();
  if (!machineIds.length) return out;
  const { rows } = await db.query<{
    id: string;
    latest_id: string | null;
    changes: string | number;
    has_online: boolean;
    drift_since: unknown;
    checksum_read: boolean | null;
    baseline_version: string | null;
  }>(
    `SELECT m.id,
       (SELECT v.id FROM program_versions v WHERE v.machine_id = m.id ORDER BY v.seq DESC LIMIT 1) AS latest_id,
       (SELECT count(*) FROM ${CHANGES_FROM} WHERE ${CHANGES_WHERE} AND e.machine_id = m.id) AS changes,
       EXISTS (SELECT 1 FROM online_configs c WHERE c.machine_id = m.id) AS has_online,
       s.drift_since,
       (s.standard_quality = 'Good' OR s.safety_quality = 'Good') AS checksum_read,
       b.version_id AS baseline_version
     FROM machines m
     LEFT JOIN program_checksum_state s ON s.machine_id = m.id
     LEFT JOIN program_baselines b ON b.machine_id = m.id
     WHERE m.id = ANY($1::uuid[])`,
    [machineIds],
  );
  for (const r of rows) {
    out.set(
      r.id,
      stateOf({
        hasVersion: !!r.latest_id,
        drifting: !!r.has_online && !!r.drift_since,
        changesAfterUpload: Number(r.changes),
        checksumRead: !!r.has_online && !!r.checksum_read,
        latestConfirmed: !!r.baseline_version && r.baseline_version === r.latest_id,
      }),
    );
  }
  return out;
}
