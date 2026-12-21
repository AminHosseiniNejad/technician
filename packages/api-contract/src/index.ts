/**
 * HTTP API contract between apps/api and apps/web (base product).
 * All routes are under /api. JSON in and out unless noted.
 * Auth: session cookie "tsid" set by POST /api/auth/login.
 * Everything except /api/auth/login, /api/health and /api/public/** needs a login.
 *
 * Rule (engineering rules, "QR labels"): a QR label carries no token. The public
 * page shows documents marked public only; code and versions always need a login.
 */
import type {
  AccessKind,
  AlarmText,
  Block,
  BlockKind,
  HardwareItem,
  Language,
  Operand,
  ParseDiagnostic,
  PlcInfo,
  SourceFile,
  SourceTool,
  Tag,
} from '@tagzon/program-model';

export type * from '@tagzon/program-model';

// ---------------------------------------------------------------- errors

/** Every non-2xx response body. */
export interface ApiError {
  error: string; // machine code: "not-found", "unauthorized", "forbidden", "bad-request", "conflict"
  message: string;
}

// ---------------------------------------------------------------- auth

/** viewer (v0.9): read-only, e.g. customer staff or the builder's service; can be limited to sites/machines. */
export type Role = 'admin' | 'technician' | 'viewer';

export interface User {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  /** UI language preference. */
  locale: 'sv' | 'en';
}

/** POST /api/auth/login */
export interface LoginRequest {
  username: string;
  password: string;
}
/** POST /api/auth/login -> 200 User (sets cookie) | 401 ApiError */
export type LoginResponse = User;
/** GET /api/auth/me -> 200 User | 401 */
/** POST /api/auth/logout -> 204 */

// ---------------------------------------------------------------- machines

export interface Machine {
  id: string;
  /** Random slug used in the public QR URL: /m/<publicSlug>. Not a secret, grants no access. */
  publicSlug: string;
  name: string;
  site?: string;
  line?: string;
  /** Machine serial number / asset id. */
  serial?: string;
  description?: string;
  createdAt: string; // ISO
  /** Latest program version, if any. */
  latestVersion?: VersionSummary;
  documentCount: number;
  /** v0.17: retired (decommissioned): hidden from the machine list by default, read-only, online connection off. */
  retired?: MachineRetirement;
  /** v0.17: deletion requested; the machine is retired and is deleted for good at dueAt unless cancelled. */
  deletion?: MachineDeletion;
}

export interface MachineRetirement {
  at: string;
  byName: string;
  reason?: string;
}

export interface MachineDeletion {
  requestedAt: string;
  dueAt: string;
  byName: string;
  reason: string;
  /** SHA-256 of the export the admin downloaded before asking (machines with logbook entries, annexes or written values). */
  exportSha256?: string;
}

/**
 * v0.17 retiring and deleting machines (admin):
 * GET    /api/machines?retired=include|only        default: retired machines are left out
 * POST   /api/machines/:machineId/retire           body { reason? } -> Machine. Read-only from then on: every change to
 *        the machine and its records is refused (409 'retired'); the online connection and its automations are switched off.
 * POST   /api/machines/:machineId/reinstate        -> Machine (409 while a deletion is pending). The online connection
 *        and automations stay off until an admin switches them on again.
 * GET    /api/machines/:machineId/export.zip       -> application/zip with manifest.json (SHA-256 of every file); the
 *        zip's own SHA-256 is in the X-Tagzon-Export-Sha256 header and is recorded for the deletion request.
 * POST   /api/machines/:machineId/deletion         body MachineDeletionInput -> Machine (retired, deletion pending)
 * DELETE /api/machines/:machineId/deletion         -> Machine: cancels the deletion; the machine stays retired.
 * GET    /api/deleted-machines                     -> DeletedMachine[] (what was deleted, by whom, why, export hash)
 * DELETE /api/machines/:machineId still deletes at once a machine without protected records (MachineRemoval.canRemove).
 */
export interface MachineDeletionInput {
  /** The machine's name, typed by the admin. */
  confirmName: string;
  /** Why (10..1000 characters); kept for good in the deleted-machines record and the audit log. */
  reason: string;
  /**
   * SHA-256 of the export zip as the browser received it. Required when the machine has protected records: it must be
   * an export of this machine made by the same admin within 24 hours, with no record changed since.
   */
  exportSha256?: string;
}

/** The permanent record left after a machine was deleted. */
export interface DeletedMachine {
  machineId: string;
  name: string;
  site?: string;
  line?: string;
  serial?: string;
  requestedAt?: string;
  requestedByName: string;
  reason?: string;
  exportSha256?: string;
  deletedAt: string;
  counts: Record<string, number>;
}

/** GET /api/machines?q= -> Machine[] (q filters name/site/line/serial) */
/** POST /api/machines (admin) body MachineInput -> 201 Machine */
/** GET /api/machines/:machineId -> Machine */
/** PATCH /api/machines/:machineId (admin) body Partial<MachineInput> -> Machine */
/** DELETE /api/machines/:machineId (admin) -> 204; 409 while MachineRemoval.blockers has records */
export interface MachineInput {
  name: string;
  site?: string;
  line?: string;
  serial?: string;
  description?: string;
}

/** GET /api/machines/:machineId/removal (admin) -> what removing the machine deletes, and what prevents it. */
export interface MachineRemoval {
  /** False while a blocker has records: logbook entries and maintenance annexes are kept, so is their machine. */
  canRemove: boolean;
  blockers: { logbookEntries: number; maintenanceAnnexes: number; writeRequests?: number };
  /** Deleted together with the machine. AI conversations are kept, without the link to the machine. */
  deletes: {
    versions: number;
    documents: number;
    loopChecks: number;
    alarmDatasets: number;
    documentDrafts: number;
    automations: number;
    uploadTokens: number;
    onlineConnection: boolean;
  };
  /** v0.17: protected records (logbook, annexes, written values) exist: deleting needs an export first and waits graceDays. */
  exportRequired?: boolean;
  /** v0.17: days between the deletion request and the deletion for good (a pending deletion can be cancelled meanwhile). */
  graceDays?: number;
  /** v0.17: a deletion is already pending. */
  pending?: MachineDeletion;
}

/**
 * GET /api/machines/:machineId/qr.svg -> image/svg+xml
 * QR code of `${PUBLIC_BASE_URL}/m/<publicSlug>` with the machine name under it,
 * sized for a 50 x 60 mm label.
 */

// ---------------------------------------------------------------- program versions

export interface VersionStats {
  blocks: number;
  blocksByKind: Partial<Record<BlockKind, number>>;
  networks: number;
  tags: number;
  hardware: number;
  alarms: number;
  unresolved: number;
  protectedBlocks: number;
  safetyBlocks: number;
  diagnostics: { info: number; warning: number; error: number };
}

export interface VersionSummary {
  id: string;
  machineId: string;
  /** Sequence per machine: 1, 2, 3 ... */
  seq: number;
  /** SHA-256 over the export's files: the program version identity. */
  exportHash: string;
  label?: string;
  tool: SourceTool;
  toolVersion?: string;
  plc: PlcInfo;
  createdAt: string;
  createdBy: string; // display name
  stats: VersionStats;
}

/**
 * GET /api/machines/:machineId/versions -> VersionSummary[] (newest first)
 * POST /api/machines/:machineId/versions (admin), multipart/form-data:
 *   field "label" (optional text), one or more "files" (export files, or one .zip of the export folder;
 *   file names keep their relative path when the browser sends it, e.g. via webkitRelativePath)
 *   -> 201 VersionSummary
 *   -> 409 ApiError { error: "conflict" } when the same export hash already exists for this machine
 */

/** GET /api/versions/:versionId -> VersionDetail */
export interface VersionDetail extends VersionSummary {
  files: SourceFile[];
  diagnostics: ParseDiagnostic[];
}

/** One row of the block tree (no code). GET /api/versions/:versionId/blocks -> BlockSummary[] */
export interface BlockSummary {
  id: string;
  kind: BlockKind;
  number?: number;
  name: string;
  title?: string;
  language: Language;
  protected: boolean;
  safety: boolean;
  instanceOf?: string;
  networks: number;
  /** Folder/family for grouping when the export has one. */
  family?: string;
}

/** GET /api/versions/:versionId/blocks/:blockId -> Block (full, from the program model) */
export type BlockDetail = Block;

/** GET /api/versions/:versionId/tags -> Tag[] */
export type TagList = Tag[];
/** GET /api/versions/:versionId/hardware -> HardwareItem[] */
export type HardwareList = HardwareItem[];
/** GET /api/versions/:versionId/alarms -> AlarmText[] */
export type AlarmList = AlarmText[];

// ---------------------------------------------------------------- search and cross-reference

/**
 * GET /api/versions/:versionId/search?q=&limit=50 -> SearchHit[]
 * Matches block names/titles/comments, tag names/comments/addresses, and code text.
 */
export interface SearchHit {
  type: 'block' | 'tag' | 'code' | 'hardware' | 'alarm';
  /** Display text of the hit. */
  label: string;
  /** Short context: tag address + comment, or the matching code line. */
  detail?: string;
  blockId?: string;
  network?: number;
  line?: number;
  /** Cross-reference key, when the hit is an operand (tags). */
  xrefKey?: string;
}

/**
 * Cross-reference key for an operand. Built by @tagzon/xref:
 *   tag:<name>                 global symbol (Classic symbol table / TIA tag), joined with its address
 *   addr:<normalised address>  absolute address without a symbol
 *   db:<db name>.<path>        DB member ("DB_Motor".Speed and DB10.Speed join when DB10 is named DB_Motor)
 *   local:<blockId>.<name>     block-local variable
 *   block:<blockId>            block (calls, OPN DB)
 *   udt:<type name>.<path>     PLC data type element: its uses through every member declared with the type
 * A db: or local: key of a structure also lists the uses of its sub-members.
 */
export type XrefKey = string;

export interface XrefTarget {
  key: XrefKey;
  label: string; // "Motor_Run (%Q4.0)"
  /** 'udt-member': an element of a PLC data type, used through every DB / block member declared with that type. */
  kind: 'tag' | 'address' | 'db-member' | 'local' | 'block' | 'udt-member';
  datatype?: string;
  comment?: string;
}

export interface XrefLocation {
  blockId: string;
  blockName: string;
  network: number;
  networkTitle?: string;
  language: Language;
  kind: AccessKind;
  line?: number;
  part?: string;
  /** Operand as written at this place. */
  raw: string;
  unresolved?: boolean;
  note?: string;
  /** True when found through address overlap (e.g. %MW10 written, %M10.3 read), not by exact key. */
  overlap?: boolean;
}

/** GET /api/versions/:versionId/xref?key=<XrefKey> -> XrefResult */
export interface XrefResult {
  target: XrefTarget;
  locations: XrefLocation[];
}

/** GET /api/versions/:versionId/xref/resolve?raw=<operand text>&blockId=<context block> -> XrefTarget | 404 */

/**
 * GET /api/versions/:versionId/calltree -> CallTreeNode[]
 * Roots are OBs (and blocks nobody calls). Recursion is cut with `recursive: true`.
 */
export interface CallTreeNode {
  blockId: string;
  name: string;
  kind: BlockKind;
  /** Instance DB used for this call, if any. */
  instance?: string;
  /** Network where the call sits in the parent. */
  network?: number;
  recursive?: boolean;
  /** Called block is not in the export (system block, library, missing). */
  external?: boolean;
  children: CallTreeNode[];
}

/** GET /api/versions/:versionId/unresolved -> XrefLocation[] (all "unresolved: may write here" places) */

// ---------------------------------------------------------------- diff between program versions

export type DiffStatus = 'added' | 'removed' | 'changed' | 'unchanged';

/** GET /api/versions/:versionId/diff/:otherVersionId -> BlockDiffSummary[] (other = older/base) */
export interface BlockDiffSummary {
  blockId: string;
  name: string;
  kind: BlockKind;
  status: DiffStatus;
  /** For changed blocks: which parts changed. */
  interfaceChanged?: boolean;
  networksChanged?: number[];
  networksAdded?: number;
  networksRemoved?: number;
}

/**
 * GET /api/versions/:versionId/diff/:otherVersionId/blocks/:blockId -> BlockDiff
 * Each network rendered to comparable text (graph networks as a canonical text form).
 */
export interface BlockDiff {
  blockId: string;
  status: DiffStatus;
  interface: { before: string; after: string };
  networks: { index: number; title?: string; status: DiffStatus; before: string; after: string }[];
}

// ---------------------------------------------------------------- documents

export type DocumentVisibility = 'public' | 'internal';

export interface MachineDocument {
  id: string;
  machineId: string;
  title: string;
  /** Free category: manual, circuit-diagram, doc (declaration of conformity), handover-report, other. */
  category: string;
  visibility: DocumentVisibility;
  fileName: string;
  contentType: string;
  bytes: number;
  sha256: string;
  /** Increments when a document with the same title is uploaded again. Old versions are kept. */
  version: number;
  createdAt: string;
  createdBy: string;
  /** Generated by AI (drafted in Tagzon and reviewed, or uploaded and declared as made with AI). */
  aiGenerated?: boolean;
  /** Model that wrote it, for documents drafted in Tagzon. */
  aiModel?: string;
  /** Who reviewed and published an AI draft. */
  reviewedBy?: string;
}

/**
 * GET /api/machines/:machineId/documents -> MachineDocument[] (latest version of each title)
 * POST /api/machines/:machineId/documents (admin), multipart: "file", "title", "category", "visibility" -> 201 MachineDocument
 * GET /api/documents/:documentId/file -> the file (inline; PDFs and images open in the browser)
 * PATCH /api/documents/:documentId (admin) body { title?, category?, visibility? } -> MachineDocument
 * DELETE /api/documents/:documentId (admin) -> 204
 */

// ---------------------------------------------------------------- public QR page (no login)

/** GET /api/public/m/:publicSlug -> PublicMachine | 404 */
export interface PublicMachine {
  name: string;
  site?: string;
  line?: string;
  serial?: string;
  documents: Pick<MachineDocument, 'id' | 'title' | 'category' | 'fileName' | 'contentType' | 'bytes' | 'createdAt' | 'aiGenerated'>[];
}
/** GET /api/public/m/:publicSlug/documents/:documentId/file -> the file (public documents only) */

// ---------------------------------------------------------------- misc

/** GET /api/health -> { ok: true, version: string } */
export interface Health {
  ok: true;
  version: string;
}

export type { AccessKind, Operand };
export type * from './r0.js';
export type * from './r1.js';
export * from './r2.js';
export type * from './r3.js';
export type * from './sync.js';
export type * from './hmi.js';
export * from './branding.js';
export type * from './r4.js';
export type * from './write.js';
export type * from './alarmTree.js';
export type * from './archiver.js';
export type * from './alarmNotify.js';
export * from './licence.js';
