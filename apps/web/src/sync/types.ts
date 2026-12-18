/**
 * Program sync (v0.6) fields the web app reads but that the frozen base types do not declare yet.
 * sync.ts says Machine carries `programStatus` and logbook entries/inputs carry `programChanged`; it does
 * not say where a version's source, token name and manifest are read. All optional, so an older API that
 * leaves them out still type-checks and the UI simply hides the parts.
 */
import type { EntryInput, ExportManifest, LogbookEntry, Machine, ProgramStatusState, VersionSummary } from '@technician/api-contract';

export type MachineSync = Machine & { programStatus?: ProgramStatusState };

export type EntryInputSync = EntryInput & { programChanged?: boolean };

export type LogbookEntrySync = LogbookEntry & {
  programChanged?: boolean;
  /** Set by the API on the entry it writes when the checksum drifted (not in the contract: see report). */
  detectedBy?: 'checksum';
};

/** "tia-export-helper" = uploaded by the export helper with an upload token; anything else = manual upload. */
export type VersionSource = 'manual' | 'tia-export-helper';

export type VersionSummarySync = VersionSummary & {
  source?: VersionSource;
  /** Name of the upload token used (helper uploads). */
  uploadTokenName?: string;
  manifest?: ExportManifest;
};
