/**
 * Typed client for every route in @tagzon/api-contract.
 * `api` is the single instance the app uses; in mock mode (VITE_MOCK=1) main.tsx swaps
 * the in-memory implementation in before the first render.
 */
import type {
  LicenceStatus,
  AlarmNotification,
  AlarmNotifyOverview,
  AlarmRecipient,
  AlarmRecipientInput,
  DeletedMachine,
  MachineDeletionInput,
  AiCreditInput,
  AiUsageReport,
  AiDocumentDraft,
  AiDocumentDraftInput,
  AiDocumentDraftSummary,
  AiDocumentPublishInput,
  AnnexSignInput,
  AnnexSummary,
  MaintenanceAnnex,
  AssistantActivityDetail,
  AssistantActivityRow,
  AssistantAutomation,
  AssistantConversation,
  AssistantConversationDetail,
  AutomationInput,
  AutomationRun,
  WatchdogSettings,
  AssistantQuestion,
  AssistantRating,
  AssistantSettingsInput,
  AssistantStatus,
  AssistantTurn,
  AlarmCapture,
  Branding,
  AlarmCard,
  AlarmCategory,
  AlarmDataset,
  AlarmFile,
  AlarmFileKind,
  AlarmKpis,
  AlarmOccurrence,
  BacktestResult,
  Cone,
  Episode,
  MachineState,
  NetworkText,
  StateConfig,
  StateSuggestion,
  StopCard,
  TagCard,
  AdvisoryReview,
  ApiError,
  BulkMachineRow,
  FeedStatus,
  InstalledBase,
  IoPoint,
  LoopCheck,
  LoopCheckInput,
  LoopPointInput,
  LoopPointResult,
  MachineCompliance,
  PublicMachineR1,
  AuditEvent,
  AuditVerification,
  BlockDetail,
  BlockDiff,
  BlockDiffSummary,
  BlockSummary,
  CallTreeNode,
  DocumentVisibility,
  EntryInput,
  EntryPhoto,
  EntryStatus,
  EntryType,
  HardwareList,
  LogbookEntry,
  LogbookLinkCounts,
  LogbookRevision,
  LoginRequest,
  Machine,
  MachineDocument,
  MachineInput,
  MachineRemoval,
  Passkey,
  StepUp,
  WriteAction,
  WriteAllowEntry,
  WriteAllowInput,
  WriteLevel,
  WriteOverview,
  WriteRequest,
  WriteRequestInput,
  WriteSettingsInput,
  SaveEntryResponse,
  SearchHit,
  TagList,
  User,
  UserInput,
  UserWithStatus,
  VersionDetail,
  VersionSummary,
  XrefLocation,
  XrefResult,
  XrefTarget,
  DeviceNode,
  GatewayStatus,
  LiveValue,
  NodeMapping,
  OnlineConfig,
  GatewayPairing,
  OnlineConfigInput,
  PlcEvent,
  SampleSeries,
  TrendDef,
  WatchTable,
  ProgramStatus,
  UploadToken,
  UploadTokenCreated,
  HmiDeviceSummary,
  HmiScreenView,
  HmiUsage,
  AlarmAckInput,
  AlarmEnableInput,
  AlarmImportInput,
  AlarmImportResult,
  AlarmLogEntry,
  AlarmNodeInput,
  AlarmTree,
  AlarmTreeNode,
  ArchiveAddResult,
  ArchiveOverview,
  ArchivePolicyInput,
  ArchivePv,
  ArchivePvInput,
  ArchiveSeries,
} from '@tagzon/api-contract';

/** v0.16 alarm log query. kind: comma-separated AlarmLogKind values. */
export interface AlarmLogQuery {
  from?: string;
  to?: string;
  nodeId?: string;
  kind?: string;
  limit?: number;
}

/** v0.16 archive retrieval. process: raw | mean_<s> | ... | optimized_<n> (default optimized_1000). */
export interface ArchiveQuery {
  keys: string[];
  from: string;
  to: string;
  process?: string;
}

/**
 * The part of EventSource the live views use. The HTTP client returns a real EventSource
 * (`values` and `status` events, JSON in `data`); the mock returns a timer-driven stand-in.
 */
export interface LiveSource {
  addEventListener(type: 'values' | 'status' | 'error' | 'open', listener: (e: MessageEvent<string>) => void): void;
  removeEventListener(type: 'values' | 'status' | 'error' | 'open', listener: (e: MessageEvent<string>) => void): void;
  close(): void;
}

export interface WatchTableInput {
  name: string;
  keys: WatchTable['keys'];
}

export interface SampleQuery {
  keys: string[];
  from: string;
  to: string;
  maxPoints?: number;
}

export interface EventQuery {
  kind?: PlcEvent['kind'];
  from?: string;
  to?: string;
  limit?: number;
}

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

export function isApiError(e: unknown, status?: number): e is ApiRequestError {
  return e instanceof ApiRequestError && (status === undefined || e.status === status);
}

export interface UploadFile {
  file: Blob;
  /** File name sent in the multipart body; keeps the export-relative path (webkitRelativePath). */
  name: string;
}

export type Progress = (fraction: number) => void;

export interface DocumentUpload {
  file: File;
  title: string;
  category: string;
  visibility: DocumentVisibility;
  /** Made with AI outside Tagzon. */
  aiGenerated?: boolean;
}

export interface LogbookQuery {
  type?: EntryType;
  status?: EntryStatus;
  q?: string;
  /** Only entries linked to this ref (blockId, `${blockId}#${n}`, XrefKey ...). */
  linked?: string;
  limit?: number;
  /** ISO occurredAt: entries strictly older (paging). */
  before?: string;
}

/** PATCH /api/auth/me body (own settings). */
export interface MePatch {
  locale?: 'sv' | 'en';
  password?: string;
  currentPassword?: string;
}

/** GET /api/alarm-datasets/:id/occurrences query. */
export interface OccurrenceQuery {
  from?: string;
  to?: string;
  /** Only these categories (empty or undefined: all). */
  category?: AlarmCategory[];
  hideNominal?: boolean;
  alarmId?: string;
  limit?: number;
  offset?: number;
}

export interface OccurrencePage {
  total: number;
  items: AlarmOccurrence[];
  states: { start: string; end: string; state: MachineState }[];
}

export interface NewDataset {
  name: string;
  versionId: string;
  timezone: string;
}

/** GET /api/alarm-datasets/:id/occurrences query. */
export interface OccurrenceQuery {
  from?: string;
  to?: string;
  /** Only these categories (empty or undefined: all). */
  category?: AlarmCategory[];
  hideNominal?: boolean;
  alarmId?: string;
  limit?: number;
  offset?: number;
}

export interface OccurrencePage {
  total: number;
  items: AlarmOccurrence[];
  states: { start: string; end: string; state: MachineState }[];
}

export interface NewDataset {
  name: string;
  versionId: string;
  timezone: string;
}

export interface Api {
  login(req: LoginRequest): Promise<User>;
  /** null when not logged in (401). */
  me(): Promise<User | null>;
  logout(): Promise<void>;

  /** retired: v0.17, retired machines are left out unless 'include' or 'only'. */
  listMachines(q?: string, retired?: 'include' | 'only'): Promise<Machine[]>;
  getMachine(machineId: string): Promise<Machine>;
  createMachine(input: MachineInput): Promise<Machine>;
  /** Admin: what removing the machine deletes, and what prevents it. */
  getMachineRemoval(machineId: string): Promise<MachineRemoval>;
  deleteMachine(machineId: string): Promise<void>;
  // v0.17 retiring and deleting machines (admin)
  retireMachine(machineId: string, reason?: string): Promise<Machine>;
  reinstateMachine(machineId: string): Promise<Machine>;
  /** Downloads the machine export (saved by the browser) and returns its SHA-256, checked against the server's. */
  downloadMachineExport(machineId: string): Promise<{ sha256: string; fileName: string; bytes: number }>;
  requestMachineDeletion(machineId: string, input: MachineDeletionInput): Promise<Machine>;
  cancelMachineDeletion(machineId: string): Promise<Machine>;
  listDeletedMachines(): Promise<DeletedMachine[]>;
  // v0.18 licence
  licence(): Promise<LicenceStatus>;
  installLicence(file: string): Promise<LicenceStatus>;
  removeLicence(): Promise<LicenceStatus>;
  setLicenceSeats(machineIds: string[]): Promise<LicenceStatus>;

  // v0.12 writing values (exclusive: write right, password + passkey per action, four eyes)
  listPasskeys(): Promise<Passkey[]>;
  /** WebAuthn creation options (PublicKeyCredentialCreationOptionsJSON). */
  passkeyOptions(): Promise<unknown>;
  addPasskey(name: string, password: string, response: unknown): Promise<{ id: string; name: string }>;
  removePasskey(id: string, stepUp: StepUp): Promise<void>;
  /** WebAuthn request options for exactly this action (PublicKeyCredentialRequestOptionsJSON). */
  writeChallenge(action: WriteAction): Promise<unknown>;
  getWrite(machineId: string): Promise<WriteOverview>;
  setWrite(machineId: string, input: WriteSettingsInput & { stepUp?: StepUp }): Promise<void>;
  addWriteAllow(machineId: string, input: WriteAllowInput & { stepUp: StepUp }): Promise<WriteAllowEntry[]>;
  removeWriteAllow(machineId: string, entryId: string): Promise<void>;
  listWriteRequests(machineId: string): Promise<WriteRequest[]>;
  requestWrite(machineId: string, input: WriteRequestInput): Promise<WriteRequest>;
  decideWrite(requestId: string, approve: boolean, input: { note?: string; stepUp: StepUp }): Promise<WriteRequest>;
  cancelWrite(requestId: string): Promise<void>;
  /** Admin, for another user. */
  setWriteLevel(userId: string, level: WriteLevel): Promise<void>;
  qrSvgUrl(machineId: string): string;

  listVersions(machineId: string): Promise<VersionSummary[]>;
  getVersion(versionId: string): Promise<VersionDetail>;
  uploadVersion(machineId: string, files: UploadFile[], label: string | undefined, onProgress?: Progress): Promise<VersionSummary>;

  listBlocks(versionId: string): Promise<BlockSummary[]>;
  getBlock(versionId: string, blockId: string): Promise<BlockDetail>;
  listTags(versionId: string): Promise<TagList>;
  listHardware(versionId: string): Promise<HardwareList>;
  search(versionId: string, q: string, limit?: number): Promise<SearchHit[]>;
  /** null on 404 (literal, unknown operand). */
  resolveXref(versionId: string, raw: string, blockId?: string): Promise<XrefTarget | null>;
  xref(versionId: string, key: string): Promise<XrefResult>;
  callTree(versionId: string): Promise<CallTreeNode[]>;
  unresolved(versionId: string): Promise<XrefLocation[]>;
  diff(versionId: string, otherVersionId: string): Promise<BlockDiffSummary[]>;
  blockDiff(versionId: string, otherVersionId: string, blockId: string): Promise<BlockDiff>;

  listDocuments(machineId: string): Promise<MachineDocument[]>;
  uploadDocument(machineId: string, doc: DocumentUpload, onProgress?: Progress): Promise<MachineDocument>;
  documentFileUrl(documentId: string): string;

  /** R1 shape; an older API may leave out compliance, hasSbom, version and sha256. */
  publicMachine(publicSlug: string): Promise<PublicMachineR1 | null>;
  publicDocumentUrl(publicSlug: string, documentId: string): string;
  publicSbomUrl(publicSlug: string): string;

  // R0: users (admin) and own settings
  listUsers(): Promise<UserWithStatus[]>;
  createUser(input: UserInput): Promise<User>;
  updateUser(userId: string, patch: Partial<UserInput>): Promise<User>;
  updateMe(patch: MePatch): Promise<User>;

  // R0: logbook
  listLogbook(machineId: string, query?: LogbookQuery): Promise<LogbookEntry[]>;
  listOpenEntries(): Promise<LogbookEntry[]>;
  getEntry(entryId: string): Promise<LogbookEntry>;
  entryRevisions(entryId: string): Promise<LogbookRevision[]>;
  /** Create or update (idempotent by id). Never triggers the login redirect: the offline queue handles 401. */
  saveEntry(entryId: string, input: EntryInput): Promise<SaveEntryResponse>;
  uploadEntryPhoto(entryId: string, file: Blob, fileName: string, onProgress?: Progress): Promise<EntryPhoto>;
  logbookPhotoUrl(photoId: string): string;
  acknowledgeEntry(entryId: string): Promise<LogbookEntry>;
  logbookLinkCounts(versionId: string): Promise<LogbookLinkCounts>;

  // R0: audit and export (admin)
  listAudit(opts?: { limit?: number; before?: number }): Promise<AuditEvent[]>;
  verifyAudit(): Promise<AuditVerification>;
  /** URL of the full data export (zip). */
  exportUrl(): string;

  // R1: lifecycle watch
  lifecycle(): Promise<InstalledBase>;
  machineLifecycle(machineId: string): Promise<InstalledBase>;
  reviewAdvisory(machineId: string, advisoryId: string, review: Pick<AdvisoryReview, 'state' | 'note'>): Promise<AdvisoryReview>;
  sbomUrl(machineId: string): string;
  /** v0.9 F12 weekly digest as a printable page (last `days` days). */
  lifecycleDigestUrl(days: number): string;
  feedStatus(): Promise<FeedStatus>;
  /** bundle: the JSON file as is; signature: base64 text of the .sig file. */
  uploadFeed(bundle: Blob, bundleName: string, signature: string, onProgress?: Progress): Promise<FeedStatus>;

  // R1: I/O list and loop check
  ioList(versionId: string): Promise<IoPoint[]>;
  ioCsvUrl(versionId: string): string;
  /** Excel workbook of the I/O list (empty in the demo mode). */
  ioXlsxUrl(versionId: string): string;
  listLoopChecks(machineId: string): Promise<LoopCheck[]>;
  createLoopCheck(machineId: string, input: LoopCheckInput): Promise<LoopCheck>;
  getLoopCheck(checkId: string): Promise<LoopCheck>;
  /** Never triggers the login redirect: the point queue keeps the result and retries. */
  saveLoopPoint(checkId: string, key: string, input: LoopPointInput): Promise<LoopCheck>;
  uploadLoopPhoto(checkId: string, key: string, file: Blob, fileName: string, onProgress?: Progress): Promise<{ id: string }>;
  loopPhotoUrl(photoId: string): string;
  /** All recordings of one point, oldest first (re-recording keeps the old result). */
  loopPointHistory(checkId: string, key: string): Promise<LoopPointResult[]>;
  completeLoopCheck(checkId: string): Promise<LoopCheck>;
  loopProtocolCsvUrl(checkId: string): string;
  /** Excel workbook of the protocol (empty in the demo mode). */
  loopProtocolXlsxUrl(checkId: string): string;

  // R1: compliance, bulk machines, label sheet
  getCompliance(machineId: string): Promise<MachineCompliance>;
  putCompliance(machineId: string, c: MachineCompliance): Promise<MachineCompliance>;
  compliancePackUrl(machineId: string): string;
  bulkCreateMachines(rows: BulkMachineRow[], template?: string): Promise<Machine[]>;
  labelsUrl(machineIds: string[]): string;

  // R2: code to text, condition cone, cards
  blockText(versionId: string, blockId: string): Promise<NetworkText[]>;
  cone(versionId: string, key: string, depth?: number): Promise<Cone>;
  tagCard(versionId: string, key: string): Promise<TagCard>;
  alarmCards(versionId: string): Promise<AlarmCard[]>;

  // R2: alarm datasets and the offline analysis
  listAlarmDatasets(machineId: string): Promise<AlarmDataset[]>;
  createAlarmDataset(machineId: string, input: NewDataset): Promise<AlarmDataset>;
  getAlarmDataset(datasetId: string): Promise<AlarmDataset>;
  uploadAlarmFile(datasetId: string, file: File, kind: AlarmFileKind, onProgress?: Progress): Promise<AlarmFile>;
  deleteAlarmFile(datasetId: string, fileId: string): Promise<void>;
  stateSuggestions(datasetId: string): Promise<StateSuggestion[]>;
  putStates(datasetId: string, states: StateConfig): Promise<AlarmDataset>;
  analyseDataset(datasetId: string): Promise<AlarmDataset>;
  occurrences(datasetId: string, q?: OccurrenceQuery): Promise<OccurrencePage>;
  episodes(datasetId: string): Promise<Episode[]>;
  stops(datasetId: string): Promise<StopCard[]>;
  alarmKpis(datasetId: string): Promise<AlarmKpis>;
  labelOccurrence(datasetId: string, occId: string, label: { category: AlarmCategory; cause?: string }): Promise<AlarmOccurrence>;
  labelStop(datasetId: string, stopId: string, label: { cause: string; toLogbook?: boolean }): Promise<StopCard>;
  backtest(datasetId: string): Promise<BacktestResult>;

  // R3: read-only online add-on. Nothing here can change a PLC value.
  /** null on 404 (no online connection configured). */
  getOnlineConfig(machineId: string): Promise<OnlineConfig | null>;
  /** versionId: program version the node mapping uses (default: latest). */
  putOnlineConfig(machineId: string, input: OnlineConfigInput & { versionId?: string }): Promise<OnlineConfig>;
  rotateGatewayToken(machineId: string): Promise<{ gatewayToken: string }>;
  /** v0.13 Admin: a one-time pairing code (15 min) for the gateway's first-run page. */
  createGatewayPairing(machineId: string): Promise<GatewayPairing>;
  deleteOnlineConfig(machineId: string): Promise<void>;
  /** Approve (pin) the server certificate; null revokes the approval. */
  approveCertificate(machineId: string, thumbprint: string | null): Promise<OnlineConfig>;
  nodeMappings(machineId: string): Promise<NodeMapping[]>;
  /** Opens the live stream (EventSource): `values` LiveValue[] and `status` GatewayStatus events. */
  openLive(machineId: string, keys: string[]): LiveSource;
  liveSnapshot(machineId: string, keys: string[]): Promise<LiveValue[]>;

  listWatchTables(machineId: string): Promise<WatchTable[]>;
  createWatchTable(machineId: string, input: WatchTableInput): Promise<WatchTable>;
  updateWatchTable(id: string, input: WatchTableInput): Promise<WatchTable>;
  deleteWatchTable(id: string): Promise<void>;
  watchTableFromXref(machineId: string, name: string, key: string): Promise<WatchTable>;
  importWatchTable(machineId: string, file: File, onProgress?: Progress): Promise<WatchTable>;

  listTrends(machineId: string): Promise<TrendDef[]>;
  createTrend(machineId: string, input: { key: string; samplingMs?: number; deadband?: number }): Promise<TrendDef>;
  deleteTrend(id: string): Promise<void>;
  samples(machineId: string, q: SampleQuery): Promise<SampleSeries[]>;
  samplesCsvUrl(machineId: string, q: SampleQuery): string;

  plcEvents(machineId: string, q?: EventQuery): Promise<PlcEvent[]>;
  /** v0.9 F1 live: samples around one alarm and its conditions at the alarm time. */
  alarmCapture(machineId: string, seq: number): Promise<AlarmCapture>;
  deviceTree(machineId: string): Promise<DeviceNode[]>;

  // v0.6 program sync. Nothing here writes to a PLC: confirm only stores the checksum already read.
  getProgramStatus(machineId: string): Promise<ProgramStatus>;
  /** Admin: the CPU runs this version (TIA Portal's offline/online compare showed no difference). 409 without a Good value. */
  confirmProgram(machineId: string, versionId: string): Promise<ProgramStatus>;
  listUploadTokens(machineId: string): Promise<UploadToken[]>;
  /** The token text is in this answer only, once. */
  createUploadToken(machineId: string, name: string): Promise<UploadTokenCreated>;
  revokeUploadToken(tokenId: string): Promise<void>;
  /** v0.14 admin: the TIA export kit (helper + launcher with a fresh upload token) as a zip. */
  downloadTiaExportKit(machineId: string): Promise<Blob>;

  // v0.8 customer branding: public read (login page), admin changes.
  getBranding(): Promise<Branding>;
  /** v0.9: what the login page offers (local passwords; single sign-on when configured). */
  authMethods(): Promise<{ local: boolean; sso: { label: string; startUrl: string } | null }>;

  // R4 F11 assistant (off until an admin switches it on).
  assistantStatus(): Promise<AssistantStatus>;
  setAssistant(input: AssistantSettingsInput): Promise<AssistantStatus>;
  askAssistant(q: AssistantQuestion): Promise<AssistantTurn>;
  /** v0.14: with machineId, only that machine's conversations. */
  assistantConversations(machineId?: string): Promise<AssistantConversation[]>;
  assistantConversation(id: string): Promise<AssistantConversationDetail>;
  rateAssistant(conversationId: string, seq: number, rating: AssistantRating): Promise<void>;
  saveAssistantToLogbook(conversationId: string, seq: number, machineId?: string): Promise<{ entryId: string }>;
  /** v0.15: the HTML copy of the conversation behind an assistant note (404 for other notes). */
  logbookConversationUrl(entryId: string): string;
  /** v0.15 admin: AI usage, the credit left and the Console's figures. */
  aiUsage(q: { from?: string; to?: string }): Promise<AiUsageReport>;
  setAiCredit(input: AiCreditInput): Promise<unknown>;
  // v0.10: watchdog holds, activity record, unattended runs
  decideAssistantHold(conversationId: string, decision: 'continue' | 'stop'): Promise<AssistantConversation>;
  getWatchdog(): Promise<WatchdogSettings>;
  saveWatchdog(s: WatchdogSettings): Promise<WatchdogSettings>;
  assistantActivity(q: { flagged?: boolean }): Promise<AssistantActivityRow[]>;
  assistantActivityDetail(conversationId: string, seq: number): Promise<AssistantActivityDetail>;
  listAutomations(): Promise<AssistantAutomation[]>;
  createAutomation(input: AutomationInput): Promise<AssistantAutomation>;
  updateAutomation(id: string, input: AutomationInput): Promise<AssistantAutomation>;
  deleteAutomation(id: string): Promise<void>;
  runAutomation(id: string): Promise<AutomationRun>;
  rotateAutomationToken(id: string): Promise<{ hookToken: string }>;
  automationRuns(id: string): Promise<AutomationRun[]>;

  // R4 F6 maintenance annex
  listAnnexes(machineId: string): Promise<AnnexSummary[]>;
  createAnnex(machineId: string, input: { language: 'sv' | 'en'; versionId?: string }): Promise<MaintenanceAnnex>;
  getAnnex(id: string): Promise<MaintenanceAnnex>;
  saveAnnexSection(id: string, sectionId: string, paragraphs: { text: string; sources?: string[]; safety?: boolean }[]): Promise<MaintenanceAnnex>;
  submitAnnex(id: string): Promise<MaintenanceAnnex>;
  signAnnex(id: string, input: AnnexSignInput): Promise<MaintenanceAnnex>;
  annexHtmlUrl(id: string): string;

  // AI-generated documents
  listDocumentDrafts(machineId: string): Promise<AiDocumentDraftSummary[]>;
  createDocumentDraft(machineId: string, input: AiDocumentDraftInput): Promise<AiDocumentDraft>;
  getDocumentDraft(id: string): Promise<AiDocumentDraft>;
  saveDocumentDraft(id: string, input: { title?: string; body?: string }): Promise<AiDocumentDraft>;
  publishDocumentDraft(id: string, input: AiDocumentPublishInput): Promise<MachineDocument>;
  deleteDocumentDraft(id: string): Promise<void>;
  /** Admin: set the company name and/or upload a logo (PNG, JPEG, SVG, WebP, GIF; at most 1 MB). */
  saveBranding(input: { companyName?: string; logo?: File }): Promise<Branding>;
  /** Admin: remove the logo; the company name stays. */
  removeBrandingLogo(): Promise<Branding>;

  // v0.7 HMI screens. Display only: no route accepts an HMI action.
  /** HMI devices of a version (empty array when the version has no HMI). */
  hmiDevices(versionId: string): Promise<HmiDeviceSummary[]>;
  hmiScreen(versionId: string, device: string, screen: string): Promise<HmiScreenView>;
  /** Where a PLC operand (XrefKey) appears on the HMI. */
  hmiUsage(versionId: string, key: string): Promise<HmiUsage[]>;

  // v0.16 alarm tree and tables. Acknowledging and shelving change Tagzon's alarm state only, never the PLC.
  alarmTree(machineId: string): Promise<AlarmTree>;
  createAlarmNode(machineId: string, input: AlarmNodeInput): Promise<AlarmTreeNode>;
  updateAlarmNode(machineId: string, nodeId: string, input: AlarmNodeInput): Promise<AlarmTreeNode>;
  deleteAlarmNode(machineId: string, nodeId: string): Promise<void>;
  importAlarms(machineId: string, input: AlarmImportInput): Promise<AlarmImportResult>;
  ackAlarms(machineId: string, input: AlarmAckInput): Promise<AlarmTree>;
  unackAlarms(machineId: string, input: AlarmAckInput): Promise<AlarmTree>;
  enableAlarms(machineId: string, input: AlarmEnableInput): Promise<AlarmTree>;
  alarmLog(machineId: string, q?: AlarmLogQuery): Promise<AlarmLogEntry[]>;
  alarmLogCsvUrl(machineId: string, q?: AlarmLogQuery): string;

  // v0.16 archiver
  archiveOverview(machineId: string): Promise<ArchiveOverview>;
  addArchivePvs(machineId: string, input: ArchivePvInput): Promise<ArchiveAddResult>;
  updateArchivePv(machineId: string, pvId: string, input: ArchivePolicyInput): Promise<ArchivePv>;
  setArchivePvPaused(machineId: string, pvId: string, paused: boolean): Promise<ArchivePv>;
  deleteArchivePv(machineId: string, pvId: string, deleteData: boolean): Promise<void>;
  archiveData(machineId: string, q: ArchiveQuery): Promise<ArchiveSeries[]>;
  archiveCsvUrl(machineId: string, q: ArchiveQuery): string;
  // v0.17 alarm notifications (email / SMS of major alarms)
  alarmNotify(machineId: string): Promise<AlarmNotifyOverview>;
  addAlarmRecipient(machineId: string, input: AlarmRecipientInput): Promise<AlarmRecipient>;
  updateAlarmRecipient(recipientId: string, patch: Partial<AlarmRecipientInput>): Promise<AlarmRecipient>;
  removeAlarmRecipient(recipientId: string): Promise<void>;
  testAlarmRecipient(recipientId: string): Promise<AlarmNotification>;
}

export type { GatewayStatus };

// ---------------------------------------------------------------- 401 handling

let onUnauthorized: () => void = () => {};
/** Called once by the app: navigate to the login page and come back afterwards. */
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn;
}
export function notifyUnauthorized(): void {
  onUnauthorized();
}

// ---------------------------------------------------------------- HTTP implementation

const BASE = '/api';

/** Lower-case hex SHA-256 (the machine export's checksum). */
export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', data as BufferSource);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Hand a blob to the browser as a download. */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
const enc = encodeURIComponent;

async function toError(res: Response): Promise<ApiRequestError> {
  let body: Partial<ApiError> = {};
  try {
    body = (await res.json()) as ApiError;
  } catch {
    /* not JSON */
  }
  return new ApiRequestError(res.status, body.error ?? `http-${res.status}`, body.message ?? res.statusText);
}

async function request<T>(method: string, path: string, body?: unknown, opts: { auth401?: boolean } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    // fetch rejects only when the request never got an answer (offline, DNS, server down).
    throw new ApiRequestError(0, 'network', 'Network error');
  }
  if (!res.ok) {
    if (res.status === 401 && opts.auth401 !== false) notifyUnauthorized();
    throw await toError(res);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function upload<T>(path: string, form: FormData, onProgress?: Progress, opts: { auth401?: boolean; method?: 'POST' | 'PUT' } = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(opts.method ?? 'POST', BASE + path);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new ApiRequestError(0, 'network', 'Network error'));
    xhr.onload = () => {
      let body: unknown = undefined;
      try {
        body = xhr.responseText ? JSON.parse(xhr.responseText) : undefined;
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(1);
        resolve(body as T);
      } else {
        if (xhr.status === 401 && opts.auth401 !== false) notifyUnauthorized();
        const err = (body ?? {}) as Partial<ApiError>;
        reject(new ApiRequestError(xhr.status, err.error ?? `http-${xhr.status}`, err.message ?? xhr.statusText));
      }
    };
    xhr.send(form);
  });
}

const v = (versionId: string) => `/versions/${enc(versionId)}`;
const ds = (datasetId: string) => `/alarm-datasets/${enc(datasetId)}`;

export const httpApi: Api = {
  login: (req) => request<User>('POST', '/auth/login', req, { auth401: false }),
  me: async () => {
    try {
      return await request<User>('GET', '/auth/me', undefined, { auth401: false });
    } catch (e) {
      if (isApiError(e, 401)) return null;
      throw e;
    }
  },
  logout: () => request<void>('POST', '/auth/logout', undefined, { auth401: false }),

  listMachines: (q, retired) => {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (retired) p.set('retired', retired);
    const s = p.toString();
    return request('GET', `/machines${s ? `?${s}` : ''}`);
  },
  getMachine: (id) => request('GET', `/machines/${enc(id)}`),
  createMachine: (input) => request('POST', '/machines', input),
  getMachineRemoval: (id) => request('GET', `/machines/${enc(id)}/removal`),
  deleteMachine: (id) => request('DELETE', `/machines/${enc(id)}`),
  retireMachine: (id, reason) => request('POST', `/machines/${enc(id)}/retire`, { reason }),
  reinstateMachine: (id) => request('POST', `/machines/${enc(id)}/reinstate`),
  downloadMachineExport: async (id) => {
    let res: Response;
    try {
      res = await fetch(`${BASE}/machines/${enc(id)}/export.zip`, { credentials: 'same-origin', headers: { Accept: 'application/zip' } });
    } catch {
      throw new ApiRequestError(0, 'network', 'Network error');
    }
    if (!res.ok) {
      if (res.status === 401) notifyUnauthorized();
      throw await toError(res);
    }
    const blob = await res.blob();
    const sha256 = await sha256Hex(await blob.arrayBuffer());
    const server = res.headers.get('X-Tagzon-Export-Sha256');
    if (server && server !== sha256) throw new ApiRequestError(0, 'export-corrupt', 'The downloaded export does not match the server’s checksum; download it again');
    const fileName = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? `machine-${id}.zip`;
    saveBlob(blob, fileName);
    return { sha256, fileName, bytes: blob.size };
  },
  requestMachineDeletion: (id, input) => request('POST', `/machines/${enc(id)}/deletion`, input),
  cancelMachineDeletion: (id) => request('DELETE', `/machines/${enc(id)}/deletion`),
  listDeletedMachines: () => request('GET', '/deleted-machines'),
  licence: () => request('GET', '/licence'),
  installLicence: (file) => request('PUT', '/licence', { file }),
  removeLicence: () => request('DELETE', '/licence'),
  setLicenceSeats: (machineIds) => request('PUT', '/licence/seats', { machineIds }),

  listPasskeys: () => request('GET', '/auth/passkeys'),
  passkeyOptions: () => request('POST', '/auth/passkeys/options'),
  addPasskey: (name, password, response) => request('POST', '/auth/passkeys', { name, password, response }),
  removePasskey: (id, stepUp) => request('POST', `/auth/passkeys/${enc(id)}/remove`, { stepUp }),
  writeChallenge: (action) => request('POST', '/write/challenge', { action }),
  getWrite: (mid) => request('GET', `/machines/${enc(mid)}/write`),
  setWrite: (mid, input) => request('PUT', `/machines/${enc(mid)}/write`, input),
  addWriteAllow: (mid, input) => request('POST', `/machines/${enc(mid)}/write/allow`, input),
  removeWriteAllow: (mid, id) => request('DELETE', `/machines/${enc(mid)}/write/allow/${enc(id)}`),
  listWriteRequests: (mid) => request('GET', `/machines/${enc(mid)}/write/requests`),
  requestWrite: (mid, input) => request('POST', `/machines/${enc(mid)}/write/requests`, input),
  decideWrite: (id, approve, input) => request('POST', `/write/requests/${enc(id)}/${approve ? 'approve' : 'reject'}`, input),
  cancelWrite: (id) => request('POST', `/write/requests/${enc(id)}/cancel`),
  setWriteLevel: (uid, level) => request('PUT', `/users/${enc(uid)}/write-level`, { level }),
  qrSvgUrl: (id) => `${BASE}/machines/${enc(id)}/qr.svg`,

  listVersions: (mid) => request('GET', `/machines/${enc(mid)}/versions`),
  getVersion: (vid) => request('GET', v(vid)),
  uploadVersion: (mid, files, label, onProgress) => {
    const form = new FormData();
    if (label) form.append('label', label);
    for (const f of files) form.append('files', f.file, f.name);
    return upload(`/machines/${enc(mid)}/versions`, form, onProgress);
  },

  listBlocks: (vid) => request('GET', `${v(vid)}/blocks`),
  getBlock: (vid, bid) => request('GET', `${v(vid)}/blocks/${enc(bid)}`),
  listTags: (vid) => request('GET', `${v(vid)}/tags`),
  listHardware: (vid) => request('GET', `${v(vid)}/hardware`),
  search: (vid, q, limit = 50) => request('GET', `${v(vid)}/search?q=${enc(q)}&limit=${limit}`),
  resolveXref: async (vid, raw, blockId) => {
    try {
      return await request<XrefTarget>('GET', `${v(vid)}/xref/resolve?raw=${enc(raw)}${blockId ? `&blockId=${enc(blockId)}` : ''}`);
    } catch (e) {
      if (isApiError(e, 404)) return null;
      throw e;
    }
  },
  xref: (vid, key) => request('GET', `${v(vid)}/xref?key=${enc(key)}`),
  callTree: (vid) => request('GET', `${v(vid)}/calltree`),
  unresolved: (vid) => request('GET', `${v(vid)}/unresolved`),
  diff: (vid, other) => request('GET', `${v(vid)}/diff/${enc(other)}`),
  blockDiff: (vid, other, bid) => request('GET', `${v(vid)}/diff/${enc(other)}/blocks/${enc(bid)}`),

  listDocuments: (mid) => request('GET', `/machines/${enc(mid)}/documents`),
  uploadDocument: (mid, doc, onProgress) => {
    const form = new FormData();
    form.append('title', doc.title);
    form.append('category', doc.category);
    form.append('visibility', doc.visibility);
    if (doc.aiGenerated) form.append('aiGenerated', 'true');
    form.append('file', doc.file, doc.file.name);
    return upload(`/machines/${enc(mid)}/documents`, form, onProgress);
  },
  documentFileUrl: (id) => `${BASE}/documents/${enc(id)}/file`,

  publicMachine: async (slug) => {
    try {
      return await request<PublicMachineR1>('GET', `/public/m/${enc(slug)}`, undefined, { auth401: false });
    } catch (e) {
      if (isApiError(e, 404)) return null;
      throw e;
    }
  },
  publicDocumentUrl: (slug, id) => `${BASE}/public/m/${enc(slug)}/documents/${enc(id)}/file`,
  publicSbomUrl: (slug) => `${BASE}/public/m/${enc(slug)}/sbom`,

  listUsers: () => request('GET', '/users'),
  createUser: (input) => request('POST', '/users', input),
  updateUser: (id, patch) => request('PATCH', `/users/${enc(id)}`, patch),
  updateMe: (patch) => request('PATCH', '/auth/me', patch),

  listLogbook: (mid, query = {}) => request('GET', `/machines/${enc(mid)}/logbook${queryString(query)}`),
  listOpenEntries: () => request('GET', '/logbook/open'),
  getEntry: (id) => request('GET', `/logbook/entries/${enc(id)}`),
  entryRevisions: (id) => request('GET', `/logbook/entries/${enc(id)}/revisions`),
  saveEntry: (id, input) => request('PUT', `/logbook/entries/${enc(id)}`, input, { auth401: false }),
  uploadEntryPhoto: (id, file, fileName, onProgress) => {
    const form = new FormData();
    form.append('file', file, fileName);
    return upload(`/logbook/entries/${enc(id)}/photos`, form, onProgress, { auth401: false });
  },
  logbookPhotoUrl: (photoId) => `${BASE}/logbook/photos/${enc(photoId)}`,
  acknowledgeEntry: (id) => request('POST', `/logbook/entries/${enc(id)}/acknowledge`),
  logbookLinkCounts: (vid) => request('GET', `${v(vid)}/logbook-links`),

  listAudit: (opts = {}) => request('GET', `/audit${queryString(opts)}`),
  verifyAudit: () => request('GET', '/audit/verify'),
  exportUrl: () => `${BASE}/export`,

  lifecycle: () => request('GET', '/lifecycle'),
  machineLifecycle: (mid) => request('GET', `/machines/${enc(mid)}/lifecycle`),
  reviewAdvisory: (mid, aid, review) => request('PUT', `/machines/${enc(mid)}/advisories/${enc(aid)}/review`, review),
  sbomUrl: (mid) => `${BASE}/machines/${enc(mid)}/sbom`,
  lifecycleDigestUrl: (days) => `${BASE}/lifecycle/digest?format=html&days=${days}`,
  feedStatus: () => request('GET', '/lifecycle/feed'),
  uploadFeed: (bundle, bundleName, signature, onProgress) => {
    const form = new FormData();
    form.append('bundle', bundle, bundleName);
    form.append('signature', signature.trim());
    return upload('/lifecycle/feed', form, onProgress);
  },

  ioList: (vid) => request('GET', `${v(vid)}/io`),
  ioCsvUrl: (vid) => `${BASE}${v(vid)}/io.csv`,
  ioXlsxUrl: (vid) => `${BASE}${v(vid)}/io.xlsx`,
  listLoopChecks: (mid) => request('GET', `/machines/${enc(mid)}/loop-checks`),
  createLoopCheck: (mid, input) => request('POST', `/machines/${enc(mid)}/loop-checks`, input),
  getLoopCheck: (id) => request('GET', `/loop-checks/${enc(id)}`),
  saveLoopPoint: (id, key, input) => request('PUT', `/loop-checks/${enc(id)}/points/${enc(key)}`, input, { auth401: false }),
  uploadLoopPhoto: (id, key, file, fileName, onProgress) => {
    const form = new FormData();
    form.append('file', file, fileName);
    return upload(`/loop-checks/${enc(id)}/points/${enc(key)}/photos`, form, onProgress);
  },
  loopPhotoUrl: (pid) => `${BASE}/loop-checks/photos/${enc(pid)}`,
  loopPointHistory: (id, key) => request('GET', `/loop-checks/${enc(id)}/points/${enc(key)}/history`),
  completeLoopCheck: (id) => request('POST', `/loop-checks/${enc(id)}/complete`),
  loopProtocolCsvUrl: (id) => `${BASE}/loop-checks/${enc(id)}/protocol.csv`,
  loopProtocolXlsxUrl: (id) => `${BASE}/loop-checks/${enc(id)}/protocol.xlsx`,

  getCompliance: (mid) => request('GET', `/machines/${enc(mid)}/compliance`),
  putCompliance: (mid, c) => request('PUT', `/machines/${enc(mid)}/compliance`, c),
  compliancePackUrl: (mid) => `${BASE}/machines/${enc(mid)}/compliance-pack`,
  bulkCreateMachines: (rows, template) => request('POST', '/machines/bulk', template ? { rows, template } : { rows }),
  labelsUrl: (ids) => `${BASE}/labels?machineIds=${ids.map(enc).join(',')}`,

  blockText: (vid, bid) => request('GET', `${v(vid)}/blocks/${enc(bid)}/text`),
  cone: (vid, key, depth = 4) => request('GET', `${v(vid)}/cone?key=${enc(key)}&depth=${depth}`),
  tagCard: (vid, key) => request('GET', `${v(vid)}/tag-card?key=${enc(key)}`),
  alarmCards: (vid) => request('GET', `${v(vid)}/alarm-cards`),

  listAlarmDatasets: (mid) => request('GET', `/machines/${enc(mid)}/alarm-datasets`),
  createAlarmDataset: (mid, input) => request('POST', `/machines/${enc(mid)}/alarm-datasets`, input),
  getAlarmDataset: (id) => request('GET', ds(id)),
  uploadAlarmFile: (id, file, kind, onProgress) => {
    const form = new FormData();
    form.append('kind', kind);
    form.append('file', file, file.name);
    return upload(`${ds(id)}/files`, form, onProgress);
  },
  deleteAlarmFile: (id, fid) => request('DELETE', `${ds(id)}/files/${enc(fid)}`),
  stateSuggestions: (id) => request('GET', `${ds(id)}/state-suggestions`),
  putStates: (id, states) => request('PUT', `${ds(id)}/states`, states),
  analyseDataset: (id) => request('POST', `${ds(id)}/analyse`),
  occurrences: (id, q = {}) => request('GET', `${ds(id)}/occurrences${occurrenceQueryString(q)}`),
  episodes: (id) => request('GET', `${ds(id)}/episodes`),
  stops: (id) => request('GET', `${ds(id)}/stops`),
  alarmKpis: (id) => request('GET', `${ds(id)}/kpis`),
  labelOccurrence: (id, occId, label) => request('PUT', `${ds(id)}/occurrences/${enc(occId)}/label`, label),
  labelStop: (id, stopId, label) => request('PUT', `${ds(id)}/stops/${enc(stopId)}/label`, label),
  backtest: (id) => request('GET', `${ds(id)}/backtest`),

  getOnlineConfig: async (mid) => {
    try {
      return await request<OnlineConfig>('GET', `/machines/${enc(mid)}/online`);
    } catch (e) {
      if (isApiError(e, 404)) return null;
      throw e;
    }
  },
  putOnlineConfig: (mid, input) => request('PUT', `/machines/${enc(mid)}/online`, input),
  rotateGatewayToken: (mid) => request('POST', `/machines/${enc(mid)}/online/rotate-token`),
  createGatewayPairing: (mid) => request('POST', `/machines/${enc(mid)}/online/pairing`),
  deleteOnlineConfig: (mid) => request('DELETE', `/machines/${enc(mid)}/online`),
  approveCertificate: (mid, thumbprint) => request('PUT', `/machines/${enc(mid)}/online/certificate`, { thumbprint }),
  nodeMappings: (mid) => request('GET', `/machines/${enc(mid)}/online/nodes`),
  openLive: (mid, keys) => new EventSource(`${BASE}/machines/${enc(mid)}/live?keys=${keys.map(enc).join(',')}`, { withCredentials: true }) as unknown as LiveSource,
  liveSnapshot: (mid, keys) => request('GET', `/machines/${enc(mid)}/live/snapshot?keys=${keys.map(enc).join(',')}`),

  listWatchTables: (mid) => request('GET', `/machines/${enc(mid)}/watch-tables`),
  createWatchTable: (mid, input) => request('POST', `/machines/${enc(mid)}/watch-tables`, input),
  updateWatchTable: (id, input) => request('PUT', `/watch-tables/${enc(id)}`, input),
  deleteWatchTable: (id) => request('DELETE', `/watch-tables/${enc(id)}`),
  watchTableFromXref: (mid, name, key) => request('POST', `/machines/${enc(mid)}/watch-tables/from-xref`, { name, key }),
  importWatchTable: (mid, file, onProgress) => {
    const form = new FormData();
    form.append('file', file, file.name);
    return upload(`/machines/${enc(mid)}/watch-tables/import`, form, onProgress);
  },

  listTrends: (mid) => request('GET', `/machines/${enc(mid)}/trends`),
  createTrend: (mid, input) => request('POST', `/machines/${enc(mid)}/trends`, input),
  deleteTrend: (id) => request('DELETE', `/trends/${enc(id)}`),
  samples: (mid, q) => request('GET', `/machines/${enc(mid)}/samples${sampleQueryString(q)}`),
  samplesCsvUrl: (mid, q) => `${BASE}/machines/${enc(mid)}/samples.csv${sampleQueryString({ ...q, maxPoints: undefined })}`,

  plcEvents: (mid, q = {}) => request('GET', `/machines/${enc(mid)}/online/events${queryString(q)}`),
  alarmCapture: (mid, seq) => request('GET', `/machines/${enc(mid)}/online/events/${seq}/capture`),
  deviceTree: (mid) => request('GET', `/machines/${enc(mid)}/online/device-tree`),

  getProgramStatus: (mid) => request('GET', `/machines/${enc(mid)}/program-status`),
  confirmProgram: (mid, versionId) => request('POST', `/machines/${enc(mid)}/program-status/confirm`, { versionId }),
  listUploadTokens: (mid) => request('GET', `/machines/${enc(mid)}/upload-tokens`),
  createUploadToken: (mid, name) => request('POST', `/machines/${enc(mid)}/upload-tokens`, { name }),
  revokeUploadToken: (id) => request('DELETE', `/upload-tokens/${enc(id)}`),
  downloadTiaExportKit: async (mid) => {
    let res: Response;
    try {
      res = await fetch(`${BASE}/machines/${enc(mid)}/tia-export-kit`, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/zip' } });
    } catch {
      throw new ApiRequestError(0, 'network', 'Network error');
    }
    if (!res.ok) {
      if (res.status === 401) notifyUnauthorized();
      throw await toError(res);
    }
    return res.blob();
  },

  getBranding: () => request('GET', '/public/branding', undefined, { auth401: false }),
  authMethods: () => request('GET', '/public/auth/methods', undefined, { auth401: false }),
  assistantStatus: () => request('GET', '/assistant/status'),
  setAssistant: (input) => request('PUT', '/admin/assistant', input),
  askAssistant: (q) => request('POST', '/assistant/ask', q),
  assistantConversations: (machineId) => request('GET', `/assistant/conversations${machineId ? `?machineId=${enc(machineId)}` : ''}`),
  assistantConversation: (id) => request('GET', `/assistant/conversations/${encodeURIComponent(id)}`),
  rateAssistant: (id, seq, rating) => request('PUT', `/assistant/conversations/${encodeURIComponent(id)}/turns/${seq}/rating`, rating),
  listAnnexes: (machineId) => request('GET', `/machines/${encodeURIComponent(machineId)}/annexes`),
  createAnnex: (machineId, input) => request('POST', `/machines/${encodeURIComponent(machineId)}/annexes`, input),
  getAnnex: (id) => request('GET', `/annexes/${encodeURIComponent(id)}`),
  saveAnnexSection: (id, sectionId, paragraphs) => request('PUT', `/annexes/${encodeURIComponent(id)}/sections/${encodeURIComponent(sectionId)}`, { paragraphs }),
  submitAnnex: (id) => request('POST', `/annexes/${encodeURIComponent(id)}/submit`),
  signAnnex: (id, input) => request('POST', `/annexes/${encodeURIComponent(id)}/sign`, input),
  annexHtmlUrl: (id) => `${BASE}/annexes/${encodeURIComponent(id)}/html`,

  listDocumentDrafts: (machineId) => request('GET', `/machines/${encodeURIComponent(machineId)}/document-drafts`),
  createDocumentDraft: (machineId, input) => request('POST', `/machines/${encodeURIComponent(machineId)}/document-drafts`, input),
  getDocumentDraft: (id) => request('GET', `/document-drafts/${encodeURIComponent(id)}`),
  saveDocumentDraft: (id, input) => request('PUT', `/document-drafts/${encodeURIComponent(id)}`, input),
  publishDocumentDraft: (id, input) => request('POST', `/document-drafts/${encodeURIComponent(id)}/publish`, input),
  deleteDocumentDraft: (id) => request('DELETE', `/document-drafts/${encodeURIComponent(id)}`),
  saveAssistantToLogbook: (id, seq, machineId) => request('POST', `/assistant/conversations/${encodeURIComponent(id)}/turns/${seq}/logbook`, machineId ? { machineId } : {}),
  logbookConversationUrl: (entryId) => `${BASE}/logbook/entries/${encodeURIComponent(entryId)}/conversation`,
  aiUsage: (q) => request('GET', `/admin/ai-usage?${new URLSearchParams(Object.entries(q).filter(([, v]) => !!v) as [string, string][]).toString()}`),
  setAiCredit: (input) => request('PUT', '/admin/ai-credit', input),
  decideAssistantHold: (id, decision) => request('POST', `/assistant/conversations/${encodeURIComponent(id)}/hold`, { decision }),
  getWatchdog: () => request('GET', '/admin/assistant/watchdog'),
  saveWatchdog: (s) => request('PUT', '/admin/assistant/watchdog', s),
  assistantActivity: (q) => request('GET', `/admin/assistant/activity${q.flagged ? '?flagged=true' : ''}`),
  assistantActivityDetail: (id, seq) => request('GET', `/admin/assistant/activity/${encodeURIComponent(id)}/${seq}`),
  listAutomations: () => request('GET', '/admin/assistant/automations'),
  createAutomation: (input) => request('POST', '/admin/assistant/automations', input),
  updateAutomation: (id, input) => request('PUT', `/admin/assistant/automations/${encodeURIComponent(id)}`, input),
  deleteAutomation: (id) => request('DELETE', `/admin/assistant/automations/${encodeURIComponent(id)}`),
  runAutomation: (id) => request('POST', `/admin/assistant/automations/${encodeURIComponent(id)}/run`),
  rotateAutomationToken: (id) => request('POST', `/admin/assistant/automations/${encodeURIComponent(id)}/rotate-token`),
  automationRuns: (id) => request('GET', `/admin/assistant/automations/${encodeURIComponent(id)}/runs`),
  saveBranding: ({ companyName, logo }) => {
    const form = new FormData();
    if (companyName !== undefined) form.append('companyName', companyName);
    if (logo) form.append('logo', logo, logo.name);
    return upload('/admin/branding', form, undefined, { method: 'PUT' });
  },
  removeBrandingLogo: () => request('DELETE', '/admin/branding/logo'),

  hmiDevices: (vid) => request('GET', `${v(vid)}/hmi`),
  hmiScreen: (vid, device, screen) => request('GET', `${v(vid)}/hmi/${enc(device)}/screens/${enc(screen)}`),
  hmiUsage: (vid, key) => request('GET', `${v(vid)}/hmi/usage?key=${enc(key)}`),

  alarmTree: (mid) => request('GET', `/machines/${enc(mid)}/alarm-tree`),
  createAlarmNode: (mid, input) => request('POST', `/machines/${enc(mid)}/alarm-tree/nodes`, input),
  updateAlarmNode: (mid, id, input) => request('PUT', `/machines/${enc(mid)}/alarm-tree/nodes/${enc(id)}`, input),
  deleteAlarmNode: (mid, id) => request('DELETE', `/machines/${enc(mid)}/alarm-tree/nodes/${enc(id)}`),
  importAlarms: (mid, input) => request('POST', `/machines/${enc(mid)}/alarm-tree/import`, input),
  ackAlarms: (mid, input) => request('POST', `/machines/${enc(mid)}/alarm-tree/ack`, input),
  unackAlarms: (mid, input) => request('POST', `/machines/${enc(mid)}/alarm-tree/unack`, input),
  enableAlarms: (mid, input) => request('POST', `/machines/${enc(mid)}/alarm-tree/enable`, input),
  alarmLog: (mid, q = {}) => request('GET', `/machines/${enc(mid)}/alarm-tree/log${queryString(q)}`),
  alarmLogCsvUrl: (mid, q = {}) => `${BASE}/machines/${enc(mid)}/alarm-tree/log.csv${queryString({ ...q, limit: undefined })}`,

  archiveOverview: (mid) => request('GET', `/machines/${enc(mid)}/archive/pvs`),
  addArchivePvs: (mid, input) => request('POST', `/machines/${enc(mid)}/archive/pvs`, input),
  updateArchivePv: (mid, id, input) => request('PUT', `/machines/${enc(mid)}/archive/pvs/${enc(id)}`, input),
  setArchivePvPaused: (mid, id, paused) => request('POST', `/machines/${enc(mid)}/archive/pvs/${enc(id)}/${paused ? 'pause' : 'resume'}`),
  deleteArchivePv: (mid, id, deleteData) => request('DELETE', `/machines/${enc(mid)}/archive/pvs/${enc(id)}${deleteData ? '?deleteData=1' : ''}`),
  archiveData: (mid, q) => request('GET', `/machines/${enc(mid)}/archive/data${archiveQueryString(q)}`),
  archiveCsvUrl: (mid, q) => `${BASE}/machines/${enc(mid)}/archive/data.csv${archiveQueryString(q)}`,
  alarmNotify: (mid) => request('GET', `/machines/${enc(mid)}/alarm-notify`),
  addAlarmRecipient: (mid, input) => request('POST', `/machines/${enc(mid)}/alarm-notify/recipients`, input),
  updateAlarmRecipient: (id, patch) => request('PATCH', `/alarm-recipients/${enc(id)}`, patch),
  removeAlarmRecipient: (id) => request('DELETE', `/alarm-recipients/${enc(id)}`),
  testAlarmRecipient: (id) => request('POST', `/alarm-recipients/${enc(id)}/test`),
};

/** `?keys=a,b&from=..&to=..&process=..` (keys comma-separated, each encoded). */
export function archiveQueryString(q: ArchiveQuery): string {
  const rest = queryString({ from: q.from, to: q.to, process: q.process });
  return `?keys=${q.keys.map(enc).join(',')}${rest ? `&${rest.slice(1)}` : ''}`;
}

/** `?keys=a,b&from=..&to=..&maxPoints=..` (keys comma-separated, each encoded). */
export function sampleQueryString(q: SampleQuery): string {
  const rest = queryString({ from: q.from, to: q.to, maxPoints: q.maxPoints });
  return `?keys=${q.keys.map(enc).join(',')}${rest ? `&${rest.slice(1)}` : ''}`;
}

/** Query string of the occurrences route (categories comma-separated, hideNominal=1). */
export function occurrenceQueryString(q: OccurrenceQuery): string {
  return queryString({
    from: q.from,
    to: q.to,
    category: q.category?.length ? q.category.join(',') : undefined,
    hideNominal: q.hideNominal ? 1 : undefined,
    alarmId: q.alarmId,
    limit: q.limit,
    offset: q.offset,
  });
}

/** `?a=1&b=x` from the defined, non-empty values of an object ('' when none). */
export function queryString(params: object): string {
  const parts = Object.entries(params)
    .filter(([, val]) => val !== undefined && val !== null && val !== '')
    .map(([k, val]) => `${enc(k)}=${enc(String(val))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

/** The instance used everywhere. Methods never use `this`, so swapping is a plain assign. */
export const api: Api = { ...httpApi };

export function installApi(impl: Api): void {
  Object.assign(api, impl);
}

export const isMock = import.meta.env.VITE_MOCK === '1';
