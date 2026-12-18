/**
 * Program sync contract (v0.6): keeping the stored program versions in step with the CPU.
 *
 * 1. Export helper (tools/tia-export): a PowerShell script using TIA Portal Openness on the engineering PC
 *    exports blocks, types, tags and hardware and uploads them as a new program version with an upload token.
 * 2. Logbook reminder: a logbook "change" entry that changed the PLC program, written after the latest upload,
 *    marks the machine "program record may be out of date" until a new version is uploaded.
 * 3. Drift check (with the R3 gateway): a small PLC block calls GetChecksum and writes the program checksum to
 *    a DB; the gateway reads it like any other value. A change of the checksum after the version it was
 *    confirmed for means the program in the CPU changed: warning + logbook entry. Read-only as before.
 *
 * GetChecksum facts (TIA Portal V20 docs): Scope 1 = standard blocks, 2 = safety blocks, 3 = text lists; result
 * ARRAY[0..7] OF BYTE; recalculated on a full compile; a partial download resets it to 0 until the next full
 * download. Whether it equals the value shown in TIA Portal's CPU properties is not documented: we never compare
 * against a value from the project, only against the value the CPU itself reported earlier.
 */

// ================================================================ 1. upload tokens (for the export helper)

/**
 * A token that can do exactly one thing: upload program versions for one machine.
 * POST /api/machines/:machineId/upload-tokens (admin) body { name } -> 201 UploadTokenCreated (token shown once)
 * GET /api/machines/:machineId/upload-tokens (admin) -> UploadToken[]
 * DELETE /api/upload-tokens/:id (admin) -> 204 (revoked)
 * POST /api/machines/:machineId/versions accepts `Authorization: Bearer <token>` in place of a session
 *   (multipart as before: files or one zip, "label"; optional "source" = "tia-export-helper"; optional "manifest"
 *   = the helper's manifest.json text). Any other route refuses upload tokens.
 * Uploading an export identical to an existing version answers 409 duplicate with that version's id, as before.
 */
export interface UploadToken {
  id: string;
  machineId: string;
  name: string; // e.g. "Engineering PC line 1"
  createdByName: string;
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
}
export interface UploadTokenCreated extends UploadToken {
  token: string;
}

/** manifest.json written by the export helper (stored with the version, shown in Versioner). */
export interface ExportManifest {
  tool: 'technician-tia-export';
  toolVersion: string;
  tiaVersion: string; // "V20"
  project: string; // project name (no path)
  exportedAt: string;
  /** Who ran it (Windows user name), shown only to admins. */
  exportedBy?: string;
  plcs: { name: string; blocks: number; types: number; tagTables: number }[];
  hardware: boolean;
  /** Blocks not exported and why: know-how protected, system block, export error. */
  skipped: { plc: string; name: string; reason: string }[];
}

// ================================================================ 2 + 3. program status per machine

export type ProgramStatusState =
  | 'ok' // nothing suggests the record is out of date
  | 'change-logged' // a program change was logged after the latest upload
  | 'drift' // the CPU's checksum changed since the confirmed version
  | 'unconfirmed' // a checksum is read, but no version has been confirmed against it yet
  | 'no-version'; // nothing uploaded yet

export interface ProgramStatus {
  state: ProgramStatusState;
  latestVersionId?: string;
  latestVersionAt?: string;
  /** Logbook entries with programChanged = true written after the latest upload, newest first. */
  changesAfterUpload: { entryId: string; title: string; occurredAt: string; authorName: string }[];
  drift?: DriftStatus;
}

/**
 * GET /api/machines/:machineId/program-status -> ProgramStatus
 * Machine (base contract) also carries `programStatus?: ProgramStatusState` for list badges.
 */

/** Checksum drift, only when the machine has an R3 online connection and the checksum DB exists in the program. */
export interface DriftStatus {
  /** Hex of the 8 bytes, e.g. "3fa1…"; all zeros = "partial download, no valid checksum". */
  current?: { standard?: string; safety?: string; at: string; quality: string };
  /** The values confirmed to belong to `versionId`. */
  baseline?: { standard?: string; safety?: string; versionId: string; confirmedAt: string; confirmedByName: string };
  /** When the current values first differed from the baseline. */
  driftSince?: string;
  /** Logbook entry written automatically when drift was detected. */
  logbookEntryId?: string;
  /** Node ids the gateway reads for the checksum (from the program model). */
  nodes: { standard?: string; safety?: string };
}

/**
 * Confirm that the CPU runs a given version (after TIA Portal's offline/online compare showed no difference):
 * POST /api/machines/:machineId/program-status/confirm (admin) body { versionId } -> ProgramStatus
 *   Takes the current checksum values as the baseline for that version. Refused (409) without a current Good value.
 * Uploading a new version does NOT confirm it automatically: an export comes from the project, not the CPU.
 * Exception: the export helper may pass "confirmOnline=1" with the upload when the operator ticked
 * "project and CPU compared equal" — still recorded as confirmed by the token's name.
 *
 * Drift rule: when the latest Good checksum (standard or safety) differs from the baseline for 2 consecutive
 * readings, state = 'drift', driftSince = first differing reading; once per drift episode the API writes a logbook
 * entry (type 'change', safety = true if the safety checksum changed, title "Programmet i CPU:n har ändrats",
 * links to the machine's latest version) and an audit event. All-zero checksum counts as a difference.
 * When the values return to the baseline, the state goes back to 'ok' (entry stays).
 */

/** Logbook: EntryInput and LogbookEntry gain `programChanged?: boolean` (default true for type 'change'). */

/**
 * The PLC side, shipped as an SCL source in tools/plc/Technician_Checksum.scl (imported by the customer's
 * engineer into the program during migration; never added by Technician itself):
 *   DATA_BLOCK "Technician_Checksum" (non-optimised not required) with
 *     Standard : Array[0..7] of Byte; Safety : Array[0..7] of Byte; StatusStandard : Word; StatusSafety : Word;
 *     UpdatedAt : DTL (optional)
 *   FUNCTION_BLOCK "Technician_ChecksumReader" calling GetChecksum for Scope 1 and 2 every few seconds
 *   (one call in progress at a time), copying Done results into the DB. Called from a cyclic interrupt OB or OB1.
 * Node ids then follow the usual S7 form: ns=3;s="Technician_Checksum"."Standard".
 */
