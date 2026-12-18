/**
 * R0 contract: machine logbook (F7), user management, audit hash chain, data export.
 * All routes need a login. "admin" manages users and machines; "technician" reads and logs.
 */
import type { Role, User } from './index.js';

// ---------------------------------------------------------------- users (admin)

/** GET /api/users (admin) -> User[] */
/** POST /api/users (admin) body UserInput -> 201 User */
/** PATCH /api/users/:id (admin) body Partial<UserInput> -> User (password optional: sets a new one) */
/** PATCH /api/auth/me body { locale?, password?, currentPassword? } -> User (own settings; password change needs currentPassword) */
export interface UserInput {
  username: string;
  displayName: string;
  role: Role;
  locale?: 'sv' | 'en';
  password?: string; // required on create, 8+ characters
  /** Disabled users cannot log in; their entries stay. */
  disabled?: boolean;
  /** v0.9: limit to these sites / machine ids (both empty = all machines). Ignored for admins. */
  scope?: UserScope;
}
export interface UserScope {
  sites: string[];
  machines: string[];
}
export interface UserWithStatus extends User {
  disabled: boolean;
  createdAt: string;
  /** Always sent by the server (empty lists = all machines). */
  scope?: UserScope;
  /** v0.9: 'oidc' users are managed at the identity provider. */
  authSource?: 'local' | 'oidc';
  /** v0.12: right to request and approve writes (set by another admin, never by the user). */
  writeLevel?: 'none' | 'plant' | 'remote';
  /** v0.12: registered passkeys / security keys. */
  passkeys?: number;
}

// ---------------------------------------------------------------- logbook

export type EntryType = 'fault' | 'fix' | 'change' | 'inspection' | 'handover' | 'note';
export type EntryStatus = 'open' | 'closed';

/** What an entry points at. `versionId` = the program version the technician was looking at. */
export interface EntryLink {
  kind: 'block' | 'tag' | 'network' | 'hardware' | 'alarm' | 'document';
  /** block: blockId; network: `${blockId}#${index}`; tag: XrefKey (tag:Name, db:..., addr:...); hardware: item id; alarm: id; document: id */
  ref: string;
  /** Display text at the time of linking, e.g. "FB10 Motor_FB · NW 3". */
  label: string;
  versionId?: string;
}

/**
 * A logbook entry. Entries are never overwritten: every save creates a new
 * revision; the entry shows its latest revision. Ids are created on the device
 * (UUID v4), so an entry saved offline and synced twice is stored once.
 */
export interface LogbookEntry {
  id: string;
  machineId: string;
  type: EntryType;
  status: EntryStatus;
  title: string;
  body: string;
  /** When it happened (ISO); defaults to creation time. */
  occurredAt: string;
  /** Machine downtime caused, minutes. */
  downtimeMinutes?: number;
  /** Safety-relevant (guarding, E-stop, safety program): highlighted, never hidden. */
  safety: boolean;
  links: EntryLink[];
  /** Program version current when the entry was written. */
  versionId?: string;
  revision: number;
  authorName: string;
  /** User id of the author, for comparisons (names can repeat or change). */
  authorId?: string;
  createdAt: string;
  updatedAt: string;
  updatedByName: string;
  photos: EntryPhoto[];
  /** Shift handover: who acknowledged it and when. Only for type 'handover'. */
  acknowledgements: { userId?: string; userName: string; at: string }[];
  /**
   * Linked blocks whose code changed between the entry's version and the
   * machine's latest version ("changed since"). Filled by the server on read.
   */
  changedSince: string[];
}

export interface EntryPhoto {
  id: string;
  fileName: string;
  contentType: string;
  bytes: number;
  /** URL: GET /api/logbook/photos/:id */
  createdAt: string;
}

/**
 * GET /api/machines/:machineId/logbook?type=&status=&q=&linked=<ref>&limit=100&before=<ISO>
 *   linked=FB10 also matches network links FB10#n.
 *   -> LogbookEntry[] newest first (by occurredAt)
 * GET /api/logbook/open -> LogbookEntry[] open entries of all machines (shift view), newest first
 * GET /api/logbook/entries/:id -> LogbookEntry
 * GET /api/logbook/entries/:id/revisions -> LogbookRevision[] oldest first
 *
 * PUT /api/logbook/entries/:id body EntryInput -> 200|201 LogbookEntry
 *   Create (id not seen before) or update. Updates must send baseRevision = the revision the
 *   client edited; if the server has a newer one, the save is still stored as a new revision
 *   but the response has conflict: true and the UI shows "edited by someone else at the same time".
 *   Same body as the latest revision -> no new revision (idempotent sync).
 *
 * POST /api/logbook/entries/:id/photos multipart "file" (image/jpeg|png|webp, max 15 MB) -> 201 EntryPhoto
 *   JPEG metadata (EXIF incl. GPS) is removed before storing.
 * GET /api/logbook/photos/:photoId -> image
 * POST /api/logbook/entries/:id/acknowledge -> LogbookEntry (handover entries only)
 */
export interface EntryInput {
  machineId: string;
  type: EntryType;
  status?: EntryStatus;
  title: string;
  body?: string;
  occurredAt?: string;
  downtimeMinutes?: number;
  safety?: boolean;
  links?: EntryLink[];
  versionId?: string;
  /** Required on update: the revision this edit started from. */
  baseRevision?: number;
}

export interface SaveEntryResponse extends LogbookEntry {
  conflict?: boolean;
}

export interface LogbookRevision {
  revision: number;
  title: string;
  body: string;
  type: EntryType;
  status: EntryStatus;
  occurredAt: string;
  downtimeMinutes?: number;
  safety: boolean;
  links: EntryLink[];
  authorName: string;
  createdAt: string;
  /** This revision was saved on top of an older base (parallel edit). */
  conflict: boolean;
}

/**
 * GET /api/versions/:versionId/logbook-links -> { [blockId]: number }
 * Count of logbook entries linked to each block (any version of the same machine),
 * so the code viewer can show "3 logbook entries" on a block or network.
 */
export type LogbookLinkCounts = Record<string, number>;

// ---------------------------------------------------------------- audit

/**
 * Append-only audit log with a SHA-256 hash chain: hash = sha256(prevHash + canonical JSON of the event).
 * GET /api/audit?limit=200&before=<seq> (admin) -> AuditEvent[] newest first
 * GET /api/audit/verify (admin) -> AuditVerification
 */
export interface AuditEvent {
  seq: number;
  at: string;
  userName: string;
  /** e.g. "machine.create", "version.upload", "document.delete", "logbook.save", "user.update", "auth.login" */
  action: string;
  objectType: string;
  objectId?: string;
  summary: string;
  hash: string;
  prevHash: string;
}
export interface AuditVerification {
  ok: boolean;
  events: number;
  /** First sequence number whose hash does not match, if any. */
  brokenAt?: number;
  lastHash: string;
}

// ---------------------------------------------------------------- export

/**
 * GET /api/export (admin) -> application/zip
 * Everything the customer owns: machines.json, users.json (no password hashes),
 * versions/<id>.json (program models), documents/ (files + index), logbook.json
 * (all revisions), photos/, audit.json, manifest.json with counts and SHA-256 of every file.
 */
