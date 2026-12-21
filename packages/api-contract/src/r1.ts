/**
 * R1 contract: lifecycle watch (F12), I/O list and loop check (F9, offline part),
 * compliance page per serial (F13). All routes need a login unless marked public.
 * "admin" manages; "technician" reads, and runs loop checks.
 *
 * Rules that apply throughout:
 * - No scraping and no calls to Siemens or other vendor sites. Lifecycle data comes from
 *   a built-in catalogue (shipped with the code) and from signed feed bundles an admin uploads.
 * - Dates in the built-in catalogue come from third-party sources citing Siemens: every record
 *   carries `source` and `confirmed: false` until checked in SiePortal; the UI says so.
 */

// ================================================================ F12 lifecycle watch

/** Sales status, in order of severity. */
export type LifecycleStatus = 'active' | 'phase-out' | 'discontinued' | 'end-of-support' | 'unknown';

/** One catalogue record. Matches order numbers by exact value or by prefix ending in '*'. */
export interface CatalogueRecord {
  /** e.g. "6ES7315-2AH14-0AB0" or "6ES7315-*" (prefix). Normalised: no spaces. */
  orderNumber: string;
  family: string; // "SIMATIC S7-300"
  description?: string;
  status: LifecycleStatus;
  phaseOutDate?: string; // ISO date (PM400)
  discontinuedDate?: string; // PM410
  /** End of spare parts / repair service. */
  endOfSupportDate?: string;
  /** Recommended successor family or order number, e.g. "SIMATIC S7-1500". */
  successor?: string;
  /** Where the dates come from (URL or text). */
  source: string;
  /** Checked against the manufacturer's own data. */
  confirmed: boolean;
}

/**
 * A feed bundle: catalogue records + CSAF advisories, signed with Ed25519.
 * Upload: POST /api/lifecycle/feed (admin) multipart "bundle" (JSON, FeedBundle) and
 * "signature" (base64 Ed25519 signature over the exact bundle bytes) -> 201 FeedStatus.
 * Accepted only if the signature verifies against a key in TAGZON_FEED_KEYS
 * (comma-separated base64 raw 32-byte public keys) and `version` is newer than the current one.
 * Sign with: npm run feed:sign -- <bundle.json> <private-key.pem>  (key never in the repo).
 */
export interface FeedBundle {
  /** v0.21: bundles signed before the rename to Tagzon say "technician-feed/1" and are still accepted. */
  format: 'tagzon-feed/1' | 'technician-feed/1';
  /** Monotonic, e.g. "2026-12-08.1". Compared as string. */
  version: string;
  createdAt: string;
  catalogue: CatalogueRecord[];
  /** CSAF 2.0 documents (ProductCERT, CERT@VDE), as published. */
  advisories: unknown[];
}

/** GET /api/lifecycle/feed -> FeedStatus */
export interface FeedStatus {
  builtInRecords: number;
  /** Latest accepted bundle, if any. */
  bundle?: { version: string; createdAt: string; uploadedAt: string; records: number; advisories: number; keyId: string };
  advisories: number;
}

/** Match quality of an advisory against a hardware item. */
export type AdvisoryMatch =
  | 'affected' // order number and firmware both inside the advisory's affected range
  | 'possibly-affected' // order number matches; firmware unknown or range not machine-readable
  | 'review'; // only the product family / name matches

export interface AdvisoryHit {
  /** CSAF document tracking id, e.g. "SSA-123456". */
  id: string;
  title: string;
  /** Highest CVSS v3 base score in the document, if given. */
  cvss?: number;
  published?: string;
  url?: string;
  match: AdvisoryMatch;
  /** Why it matched, e.g. "model number 6ES7511-* and firmware V2.9 < V3.1". */
  reason: string;
  /** Firmware that fixes it, when the advisory says. */
  fixedIn?: string;
  /** Review state for this machine (audit-logged). */
  review?: AdvisoryReview;
}

export interface AdvisoryReview {
  state: 'not-applicable' | 'mitigated' | 'accepted' | 'fixed';
  note: string;
  byName: string;
  at: string;
}

/** One hardware item of a machine's latest program version, with lifecycle data. */
export interface InstalledItem {
  machineId: string;
  machineName: string;
  versionId: string;
  hardwareId: string;
  name: string;
  type: string; // HardwareType
  orderNumber?: string;
  firmware?: string;
  station?: string;
  rack?: number;
  slot?: number;
  status: LifecycleStatus;
  record?: CatalogueRecord;
  advisories: AdvisoryHit[];
}

/**
 * GET /api/lifecycle -> InstalledBase (all machines, latest version each)
 * GET /api/machines/:machineId/lifecycle -> InstalledBase (one machine)
 * PUT /api/machines/:machineId/advisories/:advisoryId/review (admin) body { state, note } -> AdvisoryReview
 * GET /api/machines/:machineId/sbom -> CycloneDX 1.5 JSON: one component per hardware item
 *   (type "device", name, version = firmware, purl-less; properties for order number, station, rack, slot).
 */
export interface InstalledBase {
  items: InstalledItem[];
  counts: Record<LifecycleStatus, number>;
  /** Items with at least one affected / possibly-affected advisory without a review. */
  openAdvisories: number;
  feed: FeedStatus;
}

// ================================================================ F9 I/O list and loop check

/** A location key survives symbol renames: "<station>/<rack>/<slot>/<subslot>/<channel>". */
export type LocationKey = string;

export interface IoPoint {
  key: LocationKey;
  station?: string;
  rack?: number;
  slot?: number;
  subslot?: number;
  /** Channel number on the module, 0-based. */
  channel: number;
  moduleName?: string;
  moduleOrderNumber?: string;
  direction: 'input' | 'output';
  signal: 'digital' | 'analog';
  /** Normalised address, %I4.3 or %IW256. */
  address: string;
  symbol?: string;
  comment?: string;
  datatype?: string;
  /** Fail-safe module or F-address: shown separately, never checked from here. */
  safety: boolean;
  /** Read/write places in the program (cross-reference count). */
  uses: number;
  /** Tag has an address but no module in the hardware config covers it. */
  noModule?: boolean;
}

/**
 * GET /api/versions/:versionId/io -> IoPoint[] sorted by station, rack, slot, subslot, channel
 * GET /api/versions/:versionId/io.csv -> text/csv (UTF-8 with BOM, semicolon-separated, Swedish Excel friendly)
 */

export type LoopResult = 'ok' | 'nok' | 'na';

export interface LoopPointResult {
  key: LocationKey;
  result: LoopResult;
  note?: string;
  /** Photo ids (GET /api/loop-checks/photos/:id). */
  photos: string[];
  /** Person at the field device and person at the PLC/HMI. Both required for ok/nok. */
  checkedByName: string;
  witnessName: string;
  at: string;
  /** Symbol and address at the time of the check (for the record). */
  symbol?: string;
  address: string;
  /** v0.9 F9 live input check: what the gateway saw on this input while it was watched (server-verified). */
  liveEvidence?: LoopLiveEvidence;
}

/**
 * Value changes of the point's tag seen by the gateway between "watch" and saving, from the stored samples (not from
 * the tablet). changes = 0 means the gateway saw no change; the result is still the people's call. Pulses shorter
 * than the sampling interval are invisible.
 */
export interface LoopLiveEvidence {
  key: string;
  watchedFrom: string;
  watchedTo: string;
  changes: number;
  from?: boolean | number | string | null;
  to?: boolean | number | string | null;
  /** Time of the first change (PLC source time when known). */
  firstChangeAt?: string;
}

export interface LoopCheck {
  id: string;
  machineId: string;
  versionId: string;
  title: string;
  status: 'in-progress' | 'completed';
  createdByName: string;
  createdAt: string;
  completedAt?: string;
  /** Only the points chosen when starting (default: all non-safety points). */
  pointKeys: LocationKey[];
  results: LoopPointResult[];
  counts: { total: number; ok: number; nok: number; na: number; open: number };
  /** Set on completion: the immutable protocol stored as an internal machine document. */
  protocolDocumentId?: string;
  /** Set on completion: the logbook entry (type inspection) that links the protocol. */
  logbookEntryId?: string;
}

/**
 * GET /api/machines/:machineId/loop-checks -> LoopCheck[] newest first
 * POST /api/machines/:machineId/loop-checks body { versionId, title, pointKeys? } -> 201 LoopCheck
 * GET /api/loop-checks/:id -> LoopCheck
 * PUT /api/loop-checks/:id/points/:key body { result, note?, checkedByName, witnessName } -> LoopCheck
 *   (key URL-encoded; re-recording a point keeps the old result in the history; refused when completed)
 * POST /api/loop-checks/:id/points/:key/photos multipart "file" -> 201 { id } (same image rules as logbook photos)
 * GET /api/loop-checks/photos/:photoId -> image
 * POST /api/loop-checks/:id/complete -> LoopCheck
 *   Writes the protocol (CSV + printable HTML in one zip, with SHA-256 manifest) as an internal machine
 *   document "Loop check <title> <date>", category "loop-check", and a logbook entry of type inspection
 *   linking it (kind 'document'). Open points stay open in the protocol. Afterwards read-only.
 * GET /api/loop-checks/:id/protocol.csv -> text/csv
 * A later loop check on a newer version can copy results by key: POST body { ..., recheckOf: <loopCheckId> }
 * pre-selects only the points that were nok or open there.
 */
export interface LoopCheckInput {
  versionId: string;
  title: string;
  pointKeys?: LocationKey[];
  recheckOf?: string;
}
export interface LoopPointInput {
  result: LoopResult;
  note?: string;
  checkedByName: string;
  witnessName: string;
  /** v0.9: ISO time the live watch started for this point (at most 30 minutes ago); adds liveEvidence. */
  liveSince?: string;
}

// ================================================================ F13 compliance page per serial

/** Nameplate and declaration-of-conformity data, kept as structured fields per machine. */
export interface MachineCompliance {
  manufacturer?: string;
  manufacturerAddress?: string;
  /** Type / model designation. */
  model?: string;
  yearOfConstruction?: number;
  /** Public contact for service and safety questions. */
  contactEmail?: string;
  contactPhone?: string;
  ceMarked?: boolean;
  doc?: {
    directives: string[]; // "2006/42/EC Machinery Directive", "2014/30/EU EMC"
    standards: string[]; // "EN ISO 12100:2010"
    place?: string;
    date?: string; // ISO date
    /** Signatory role only, e.g. "Managing director". Names are in the signed PDF. */
    signatoryRole?: string;
  };
  /** Show the hardware SBOM on the public page. Default false. */
  publicSbom?: boolean;
}

/**
 * GET /api/machines/:machineId/compliance -> MachineCompliance
 * PUT /api/machines/:machineId/compliance (admin) body MachineCompliance -> MachineCompliance (audit-logged)
 * GET /api/machines/:machineId/compliance-pack (admin) -> application/zip: compliance.json,
 *   public documents with hashes, sbom.json, manifest.json (per-serial export).
 *
 * Bulk serials for machine builders:
 * POST /api/machines/bulk (admin) body { rows: BulkMachineRow[], template?: string (machineId to copy compliance + public documents from) }
 *   -> 201 Machine[] (all or nothing; duplicate serials refused)
 */
export interface BulkMachineRow {
  name: string;
  serial: string;
  site?: string;
  line?: string;
}

/**
 * Public page (no login, no token, no code), extends the base PublicMachine:
 * GET /api/public/m/:publicSlug -> PublicMachineR1
 * GET /api/public/m/:publicSlug/sbom -> CycloneDX JSON, only when publicSbom is true, else 404
 */
export interface PublicMachineR1 {
  name: string;
  site?: string;
  line?: string;
  serial?: string;
  compliance: Omit<MachineCompliance, 'publicSbom'>;
  hasSbom: boolean;
  documents: {
    id: string;
    title: string;
    category: string;
    fileName: string;
    contentType: string;
    bytes: number;
    createdAt: string;
    version: number;
    sha256: string;
    /** Generated by AI (AI Act Art. 50 marking). */
    aiGenerated?: boolean;
  }[];
}

/**
 * Label sheet for many machines: GET /api/labels?machineIds=a,b,c -> image/svg+xml, A4 sheet of
 * 50x60 mm labels (3x4 per page area; more ids = taller SVG, print with "fit to page off").
 * Each QR sits in a printed frame with a small "info" mark, after IEC 61406-1's framed-identification idea
 * (the standard itself is not yet bought; flagged in README as to be checked).
 */
