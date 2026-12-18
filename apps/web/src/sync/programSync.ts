/**
 * Pure helpers for program sync (v0.6): banner selection, change-entry filter, helper command line,
 * checksum hex formatting. No React, no I/O: unit-tested in sync.test.ts.
 */
import type { LogbookEntry, ProgramStatus, VersionSummary } from '@technician/api-contract';
import type { MessageKey } from '../i18n';
import type { LogbookEntrySync } from './types';

// ---------------------------------------------------------------- banner

export interface BannerModel {
  state: 'change-logged' | 'drift' | 'unconfirmed' | 'no-version';
  tone: 'warn' | 'error' | 'info';
  icon: 'warn' | 'sync' | 'help' | 'upload';
  titleKey: MessageKey;
  textKey: MessageKey;
  /** Plain values; dates stay ISO (`sinceIso`, `dateIso`) and are formatted by the component. */
  vars: { version?: string; n?: number; sinceIso?: string; dateIso?: string };
  /** Version the confirm action would confirm (the latest), if any. */
  confirmVersionId?: string;
  /** Show the "upload new version" action. */
  upload: boolean;
}

type V = Pick<VersionSummary, 'id' | 'seq'>;

export const versionRef = (versions: V[], id: string | undefined): string => {
  const v = id ? versions.find((x) => x.id === id) : undefined;
  return v ? `#${v.seq}` : '#?';
};

/** True when a checksum hex is all zeros ("partial download, no valid checksum"). */
export const isZeroHex = (hex: string | undefined): boolean => !!hex && /^[0\s:-]+$/.test(hex.replace(/^0x/i, ''));

/** What the machine page shows above the tabs; null for 'ok' (or no status yet). */
export function programBanner(status: ProgramStatus | undefined, versions: V[]): BannerModel | null {
  if (!status) return null;
  const latest = status.latestVersionId ?? versions[0]?.id;
  switch (status.state) {
    case 'ok':
      return null;
    case 'no-version':
      return { state: 'no-version', tone: 'info', icon: 'upload', titleKey: 'sync.banner.noVersion.title', textKey: 'sync.banner.noVersion.text', vars: {}, upload: true };
    case 'change-logged': {
      const n = status.changesAfterUpload.length;
      return {
        state: 'change-logged',
        tone: 'warn',
        icon: 'warn',
        titleKey: 'sync.banner.changeLogged.title',
        textKey: n === 1 ? 'sync.banner.changeLogged.one' : 'sync.banner.changeLogged.many',
        vars: { n, version: versionRef(versions, latest), dateIso: status.latestVersionAt },
        upload: true,
      };
    }
    case 'drift': {
      const d = status.drift;
      const partial = isZeroHex(d?.current?.standard) || isZeroHex(d?.current?.safety);
      return {
        state: 'drift',
        tone: 'error',
        icon: 'sync',
        titleKey: 'sync.banner.drift.title',
        textKey: partial ? 'sync.banner.drift.partial' : 'sync.banner.drift.text',
        vars: { version: versionRef(versions, d?.baseline?.versionId), sinceIso: d?.driftSince },
        confirmVersionId: latest,
        upload: true,
      };
    }
    case 'unconfirmed':
      return {
        state: 'unconfirmed',
        tone: 'info',
        icon: 'help',
        titleKey: 'sync.banner.unconfirmed.title',
        textKey: 'sync.banner.unconfirmed.text',
        vars: { version: versionRef(versions, latest) },
        confirmVersionId: latest,
        upload: false,
      };
  }
}

/** Short label of a machine's state for list badges; null for ok / unknown. */
export function statusBadgeKey(state: ProgramStatus['state'] | undefined): MessageKey | null {
  switch (state) {
    case 'change-logged':
      return 'sync.badge.changeLogged';
    case 'drift':
      return 'sync.badge.drift';
    case 'unconfirmed':
      return 'sync.badge.unconfirmed';
    case 'no-version':
      return 'sync.badge.noVersion';
    default:
      return null;
  }
}

// ---------------------------------------------------------------- change entries

/** Contract default: programChanged is true for type 'change' unless set. */
export const programChangedOf = (e: Pick<LogbookEntrySync, 'type' | 'programChanged'>): boolean => e.programChanged ?? e.type === 'change';

/**
 * Entries that changed the PLC program and were written after the latest upload, newest first.
 * No upload yet (latestVersionAt undefined): every such entry counts.
 */
export function changesAfterUpload<E extends Pick<LogbookEntry, 'type' | 'createdAt'> & { programChanged?: boolean }>(entries: E[], latestVersionAt: string | undefined): E[] {
  const after = latestVersionAt ? Date.parse(latestVersionAt) : -Infinity;
  return entries.filter((e) => programChangedOf(e) && Date.parse(e.createdAt) > after).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// ---------------------------------------------------------------- export helper command line

export interface HelperCommand {
  projectPath: string;
  apiUrl: string;
  machineId: string;
  token: string;
}

/** Quote one PowerShell argument: bare when safe, else double quotes with ` escaping of `, " and $. */
export function psArg(value: string, alwaysQuote = false): string {
  if (!alwaysQuote && value !== '' && /^[A-Za-z0-9_.:/\\+=-]+$/.test(value)) return value;
  return `"${value.replace(/[`"$]/g, (c) => `\`${c}`)}"`;
}

/**
 * The ready-to-paste command line for tools/tia-export. Only formats: it never logs or stores the token.
 * The project path is always quoted (paths on engineering PCs usually contain spaces).
 */
export function buildHelperCommand(c: HelperCommand): string {
  return [
    '.\\Export-ToTechnician.ps1',
    '-ProjectPath',
    psArg(c.projectPath, true),
    '-ApiUrl',
    psArg(c.apiUrl.replace(/\/+$/, '')),
    '-MachineId',
    psArg(c.machineId),
    '-Token',
    psArg(c.token),
  ].join(' ');
}

// ---------------------------------------------------------------- checksums

/** Normalised lower-case hex without separators or 0x. */
export const normHex = (hex: string): string => hex.replace(/^0x/i, '').replace(/[\s:-]/g, '').toLowerCase();

/** "3fa1c2d4e5f60718" -> "3fa1…0718"; short values unchanged. */
export function shortHex(hex: string | undefined, head = 4, tail = 4): string {
  if (!hex) return '';
  const h = normHex(hex);
  if (h.length <= head + tail + 1) return h;
  return `${h.slice(0, head)}…${h.slice(-tail)}`;
}

export const sameHex = (a: string | undefined, b: string | undefined): boolean => (a === undefined && b === undefined) || (!!a && !!b && normHex(a) === normHex(b));

// ---------------------------------------------------------------- manifest

const SKIP_REASONS: Record<string, MessageKey> = {
  'know-how-protected': 'sync.skip.knowHow',
  'knowhow-protected': 'sync.skip.knowHow',
  'system-block': 'sync.skip.system',
  'export-error': 'sync.skip.error',
};

/** i18n key for a known skip reason (the helper writes free text), else null: show the text as is. */
export function skipReasonKey(reason: string): MessageKey | null {
  return SKIP_REASONS[reason.trim().toLowerCase().replace(/[\s_]+/g, '-')] ?? null;
}
