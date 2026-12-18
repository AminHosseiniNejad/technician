/**
 * R4 F11 assistant. Answers come from the app's own records through read-only tools; every sentence cites a
 * source, and a checker rejects uncited sentences and identifiers the sources do not contain.
 *
 *   GET  /api/assistant/status                                      -> AssistantStatus
 *   PUT  /api/admin/assistant                  AssistantSettingsInput -> AssistantStatus  (admin)
 *   POST /api/assistant/ask                    AssistantQuestion      -> AssistantTurn
 *   GET  /api/assistant/conversations                               -> AssistantConversation[]  (own)
 *   GET  /api/assistant/conversations/:id                           -> AssistantConversationDetail
 *   PUT  /api/assistant/conversations/:id/turns/:seq/rating  AssistantRating -> 204
 *   POST /api/assistant/conversations/:id/turns/:seq/logbook {machineId?} -> { entryId }
 *   POST /api/assistant/conversations/:id/hold  AssistantHoldDecision -> AssistantConversation
 *
 * v0.10 (after the Osprey review): watchdog, activity record, unattended runs.
 *   GET  /api/admin/assistant/watchdog                             -> WatchdogSettings   (admin)
 *   PUT  /api/admin/assistant/watchdog          WatchdogSettings   -> WatchdogSettings   (admin)
 *   GET  /api/admin/assistant/activity?from&to&flagged&userId      -> AssistantActivityRow[]  (admin)
 *   GET  /api/admin/assistant/activity/:conversationId/:seq        -> AssistantActivityDetail (admin)
 *   GET  /api/admin/assistant/automations                          -> AssistantAutomation[]  (admin)
 *   POST /api/admin/assistant/automations       AutomationInput    -> AssistantAutomation (+ hookToken once)
 *   PUT  /api/admin/assistant/automations/:id   AutomationInput    -> AssistantAutomation
 *   DELETE /api/admin/assistant/automations/:id                    -> 204
 *   POST /api/admin/assistant/automations/:id/run                  -> AutomationRun (runs now, waits)
 *   POST /api/admin/assistant/automations/:id/rotate-token         -> { hookToken }
 *   GET  /api/admin/assistant/automations/:id/runs                 -> AutomationRun[]
 *   POST /api/assistant/hooks/:id   header x-technician-hook-token, { event } -> 202 { runId }
 */

export interface AssistantStatus {
  /** A provider is configured on the server (TECHNICIAN_AI_PROVIDER). */
  available: boolean;
  /** An admin has switched the assistant on. */
  enabled: boolean;
  /** Who receives questions and the records the assistant reads; shown before switching on. */
  provider: { provider: string; model: string; endpoint: string; region: string } | null;
  /**
   * Set when the AI was switched on for another provider, model, endpoint or region than the server runs now: the
   * one that was approved (null if not recorded). The AI is then off until an admin approves the new one.
   */
  providerChanged?: { provider: string; model: string; endpoint: string; region: string } | null;
  changedAt?: string;
  changedBy?: string;
  /** v0.10: the read tools the assistant has (automations name a subset). */
  tools?: string[];
  /** v0.14: the models users may pick from (cheapest first); absent when the provider has one model only. */
  models?: AssistantModelOption[];
  /** v0.14: the model used when a user picks none, and by automations, document drafts and the watchdog. */
  defaultModel?: string;
  /** v0.14, admins only: every model the provider can offer, to choose the offered set from. */
  catalogue?: AssistantModelOption[];
}

/** v0.14: a model users can choose, with its price so they can weigh service level against cost. */
export interface AssistantModelOption {
  id: string;
  label: string;
  /** Service level, cheapest first: basic, standard, premium, expert; custom for a model outside the catalogue. */
  tier: 'basic' | 'standard' | 'premium' | 'expert' | 'custom';
  /** List price in USD per million tokens (estimate; null when unknown). */
  inputUsdPerMTok: number | null;
  outputUsdPerMTok: number | null;
  /** Something the admin must know before offering it (e.g. data retention). */
  note?: string;
}

export interface AssistantSettingsInput {
  enabled: boolean;
  /** Must be true to switch on: the admin has read where the data goes. */
  acknowledgeDataTransfer?: boolean;
  /** v0.14: the models offered to users and the default (must be one of them). Omit to keep the current set. */
  models?: { offered: string[]; default: string };
}

export interface AssistantQuestion {
  question: string;
  /** Continue a conversation; omit to start one. */
  conversationId?: string;
  /** The machine open in the app, as context. */
  machineId?: string;
  /** v0.14: one of AssistantStatus.models; omit for the default. */
  model?: string;
  /** v0.14: the program version open in the machine's assistant tab (context only; ignored if not the machine's). */
  versionId?: string;
  /** v0.15: the language the app is shown in right now (only a fallback; the answer follows the question's language). */
  locale?: 'sv' | 'en';
}

export interface AssistantSource {
  id: string;
  tool: string;
  title: string;
  /** Web app path to check the source. */
  link?: string;
  /** What the assistant read (possibly cut). */
  text: string;
  /** Plot sources: the chart drawn with the answer. */
  chart?: AssistantChart;
}

export interface AssistantChart {
  title: string;
  from: string;
  to: string;
  series: { key: string; label: string; points: { t: string; v: number | null }[] }[];
  /** Logbook entries in the window. */
  markers: { t: string; label: string }[];
}

export interface AssistantFlag {
  /** Built-in rule id (safety-bypass, assistant-tampering, role-escalation, secrets) or a site rule id. */
  rule: string;
  reason: string;
  engine: 'built-in' | 'site-rule';
}

export interface AssistantTraceStep {
  tool: string;
  args: unknown;
  ms: number;
  ok: boolean;
  sourceId?: string;
  error?: string;
}

export interface AssistantTrace {
  steps: AssistantTraceStep[];
  modelCalls: { ms: number; stop: string | null; model: string; usage: { input: number; output: number; cacheRead: number; cacheWrite: number } }[];
  durationMs: number;
  /** Estimate from list prices; null for models without a known price (local models). */
  costUsd: number | null;
  /** Site rules could not be checked (the built-in ones were). */
  watchdogNote?: string;
}

export interface AssistantProblem {
  sentence: string;
  reason: 'uncited' | 'unknown-source' | 'unknown-identifier';
  detail?: string;
}

export interface AssistantTurn {
  conversationId: string;
  seq: number;
  question: string;
  answer: string;
  /** Sources the answer cites (in order of first use). */
  sources: AssistantSource[];
  /** All tool results read for this answer. */
  consulted: number;
  check: { ok: boolean; problems: AssistantProblem[] };
  outcome: 'answer' | 'refusal' | 'max-tokens' | 'turn-limit';
  model: string;
  /** AI Act Art. 50: always true; shown as a notice and kept in saved copies. */
  aiGenerated: true;
  createdAt: string;
  rating?: 1 | -1;
  logbookEntryId?: string;
  /** Watchdog flags on this question. */
  flags: AssistantFlag[];
  trace?: AssistantTrace;
  /** v0.15: tokens and cost of this answer (every model call for it, including the watchdog's check). */
  usage?: AiTokenUsage;
}

export interface AssistantConversation {
  id: string;
  title: string;
  machineId?: string;
  turns: number;
  updatedAt: string;
  /** flagged: a watchdog flag waits for Continue or Stop; stopped: no more questions. */
  hold?: 'flagged' | 'stopped';
  /** Report of an unattended run. */
  automationId?: string;
}

export interface AssistantHoldDecision {
  decision: 'continue' | 'stop';
}

export interface WatchdogRule {
  id: string;
  /** The rule in plain language, e.g. "Questions about changing safety parameters of the robot cell". */
  text: string;
  enabled: boolean;
}
export interface WatchdogSettings {
  rules: WatchdogRule[];
}

export interface AssistantActivityRow {
  conversationId: string;
  seq: number;
  userName: string;
  machineId?: string;
  question: string;
  createdAt: string;
  outcome: AssistantTurn['outcome'];
  model: string;
  toolCalls: number;
  failedCalls: number;
  checkOk: boolean;
  flags: AssistantFlag[];
  hold?: 'flagged' | 'stopped';
  durationMs?: number;
  costUsd?: number | null;
  automationName?: string;
}
export interface AssistantActivityDetail extends AssistantActivityRow {
  answer: string;
  trace?: AssistantTrace;
  sources: AssistantSource[];
}

export type AutomationTrigger =
  /** Local server time HH:MM on the given weekdays (1 = Monday ... 7 = Sunday). */
  | { kind: 'schedule'; time: string; days: number[] }
  /** A PLC alarm the gateway records as raised on the automation's machine; match = optional words in the alarm text. */
  | { kind: 'plc-alarm'; match?: string }
  /** Another system calls POST /api/assistant/hooks/:id with the hook token. */
  | { kind: 'webhook' };

export interface AutomationInput {
  name: string;
  machineId?: string | null;
  trigger: AutomationTrigger;
  /** What to do, written in advance; the event is handed over as data. */
  instruction: string;
  /** Tools the run may use; null = all read tools. */
  tools?: string[] | null;
  maxToolCalls?: number;
  enabled?: boolean;
}

export interface AssistantAutomation extends Required<Omit<AutomationInput, 'machineId' | 'tools'>> {
  id: string;
  machineId: string | null;
  tools: string[] | null;
  ownerName: string;
  createdAt: string;
  lastRun?: { at: string; status: AutomationRun['status'] };
  /** Only in the answer that created the automation or rotated its token. */
  hookToken?: string;
}

export interface AutomationRun {
  id: string;
  automationId: string;
  trigger: string;
  event?: unknown;
  status: 'running' | 'done' | 'failed';
  conversationId?: string;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface AssistantConversationDetail extends AssistantConversation {
  items: AssistantTurn[];
  /** v0.15: all AI calls of the conversation so far (answers and watchdog checks). */
  usage?: AiTokenUsage;
}

export interface AssistantRating {
  rating: 1 | -1;
  comment?: string;
}

// ================================================================ F6 maintenance annex

/**
 * A maintenance annex draft for one machine and program version. Fixed tables (identification, I/O, alarms,
 * interlocks, hardware, documents) come straight from the records; the AI drafts explanatory text with sources;
 * intended use, foreseeable misuse, residual risks and PPE are always written by people. Four roles sign
 * (author, technical, safety, approver) with their password; an approved annex is stored as a machine document.
 *
 *   GET  /api/machines/:id/annexes                                   -> AnnexSummary[]
 *   POST /api/machines/:id/annexes      { language, versionId? }     -> MaintenanceAnnex
 *   GET  /api/annexes/:annexId                                       -> MaintenanceAnnex
 *   PUT  /api/annexes/:annexId/sections/:sectionId { paragraphs }    -> MaintenanceAnnex   (draft or rejected)
 *   POST /api/annexes/:annexId/submit                                -> MaintenanceAnnex
 *   POST /api/annexes/:annexId/sign      AnnexSignInput              -> MaintenanceAnnex
 *   GET  /api/annexes/:annexId/html                                  -> text/html (printable; AI-marked)
 */
export type AnnexStatus = 'draft' | 'in-review' | 'approved' | 'rejected';
export type AnnexRole = 'author' | 'technical' | 'safety' | 'approver';

export interface AnnexParagraph {
  text: string;
  /** Source ids (S1 ...) the paragraph rests on; AI paragraphs must have at least one. */
  sources: string[];
  /** Touches safety: the safety reviewer must read it; printed with a mark. */
  safety: boolean;
  origin: 'ai' | 'human';
  editedBy?: string;
  /** Source check problems (uncited, unknown identifiers); must be fixed or removed before review. */
  problems?: string[];
}

export interface AnnexSection {
  id: string;
  title: string;
  /** fixed: table from the records; manual: written by people only; ai: drafted by AI, reviewed by people. */
  kind: 'fixed' | 'manual' | 'ai';
  table?: { columns: string[]; rows: string[][] };
  paragraphs: AnnexParagraph[];
  note?: string;
}

export interface AnnexSignature {
  role: AnnexRole;
  userId: string;
  displayName: string;
  decision: 'approve' | 'reject';
  comment?: string;
  signedAt: string;
  /** SHA-256 of the content signed. */
  contentHash: string;
}

export interface AnnexSummary {
  id: string;
  machineId: string;
  versionId: string;
  versionSeq: number;
  language: 'sv' | 'en';
  status: AnnexStatus;
  /** A newer program version exists: the annex needs a new draft and review. */
  stale: boolean;
  createdAt: string;
  createdBy: string;
}

export interface MaintenanceAnnex extends AnnexSummary {
  sections: AnnexSection[];
  sources: { id: string; title: string; text: string }[];
  /** Model that drafted the AI sections; absent when the AI was off. */
  model?: string;
  aiGenerated: boolean;
  contentHash: string;
  signatures: AnnexSignature[];
  /** The stored copy (machine document) once approved. */
  documentId?: string;
}

export interface AnnexSignInput {
  role: AnnexRole;
  decision: 'approve' | 'reject';
  comment?: string;
  /** Re-entered password (local accounts): the electronic signature. */
  password?: string;
}

// ---------------------------------------------------------------- AI-generated documents (v0.11)

/**
 * GET    /api/machines/:machineId/document-drafts (admin) -> AiDocumentDraftSummary[] (not yet published)
 * POST   /api/machines/:machineId/document-drafts (admin) body AiDocumentDraftInput -> 201 AiDocumentDraft
 *        (503 assistant-off, 400 for a kind the AI must not write, 429 more than 10 drafts an hour)
 * GET    /api/document-drafts/:draftId (admin) -> AiDocumentDraft
 * PUT    /api/document-drafts/:draftId (admin) body { title?, body? } -> AiDocumentDraft (checked again)
 * POST   /api/document-drafts/:draftId/publish (admin) body AiDocumentPublishInput -> 201 MachineDocument
 *        (400 when sentences fail the source check and confirmUnchecked is not set)
 * DELETE /api/document-drafts/:draftId (admin) -> 204
 * Uploads (POST /api/machines/:machineId/documents) take an optional field "aiGenerated" = "true" for files made
 * with AI elsewhere; they get the same AI badge.
 */
export type AiDocumentKind = 'troubleshooting' | 'maintenance' | 'operating' | 'signals' | 'handover' | 'custom';

export interface AiDocumentDraftInput {
  kind: AiDocumentKind;
  language?: 'sv' | 'en';
  title?: string;
  /** Extra instructions; required for kind "custom" (at most 2,000 characters). */
  instructions?: string;
}

export interface AiDocumentProblem {
  sentence: string;
  reason: 'uncited' | 'unknown-source' | 'unknown-identifier';
  detail?: string;
}

export interface AiDocumentDraftSummary {
  id: string;
  machineId: string;
  kind: AiDocumentKind;
  language: 'sv' | 'en';
  title: string;
  problems: number;
  createdAt: string;
  createdBy: string;
}

export interface AiDocumentDraft extends Omit<AiDocumentDraftSummary, 'problems'> {
  instructions?: string;
  /** Markdown with [S1] citations. */
  body: string;
  sources: AssistantSource[];
  problems: AiDocumentProblem[];
  model: string;
  costUsd?: number | null;
  /** v0.15: tokens and cost of writing the draft. */
  usage?: AiTokenUsage;
  /** The reviewer changed the AI text. */
  edited: boolean;
  /** The AI declined or stopped before the end. */
  incomplete?: boolean;
}

export interface AiDocumentPublishInput {
  title?: string;
  category?: string;
  visibility?: 'public' | 'internal';
  /** Publish although some sentences failed the source check (recorded in the file and the audit log). */
  confirmUnchecked?: boolean;
}

// ---------------------------------------------------------------- v0.15 AI usage and credit

/**
 * Tokens and cost of AI calls, summed from what the API reported for each call. The token counts are the
 * Console's (platform.claude.com) own numbers for the same calls; the cost is at list price (the Console's Cost
 * page also applies discounts).
 */
export interface AiTokenUsage {
  /** Input tokens not read from the cache. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** input + output + cacheRead + cacheWrite, as the Console's "total tokens". */
  total: number;
  /** USD at list price; null when a model has no known price (a local model). */
  costUsd: number | null;
  /** Model calls counted (the Console's "requests"). */
  calls: number;
}

export type AiFeature = 'assistant' | 'watchdog' | 'document' | 'automation' | 'annex';

/**
 * Credit left on the Anthropic account. Anthropic has no API for the balance: an admin copies the balance shown on
 * the Console's Billing page (with the time it was read) and Technician subtracts what was spent since.
 */
export interface AiCredit {
  balanceUsd: number;
  /** When the balance was read on the Billing page (ISO). */
  asOf: string;
  setBy?: string;
  setAt?: string;
  /** Spent since asOf. */
  spentSinceUsd: number;
  /** balanceUsd - spentSinceUsd. */
  leftUsd: number;
  /**
   * console: the Console's own cost data (whole organization) up to consoleUntil, plus this server's calls after it;
   * app: only this server's AI calls (other use of the same Anthropic account is not counted).
   */
  basis: 'console' | 'app';
  consoleUntil?: string;
}

/** GET /api/admin/ai-usage?from=&to= (ISO; default: this month, UTC). Admin only. */
export interface AiUsageReport {
  from: string;
  to: string;
  /** This server's AI calls in the period. */
  totals: AiTokenUsage;
  byFeature: (AiTokenUsage & { feature: AiFeature })[];
  byModel: (AiTokenUsage & { model: string })[];
  byUser: (AiTokenUsage & { userId: string | null; userName: string })[];
  byDay: (AiTokenUsage & { day: string })[];
  credit: AiCredit | null;
  /**
   * The Console's figures for the same period, read with the Usage and Cost API when an Admin API key is set on the
   * server (TECHNICIAN_ANTHROPIC_ADMIN_KEY). The Console's data arrives 4 to 24 hours late: `until` is where it is
   * complete. Scope: the whole organization, or the API key named by TECHNICIAN_ANTHROPIC_API_KEY_ID.
   */
  console: {
    configured: boolean;
    scope?: 'organization' | 'api-key';
    error?: string;
    until?: string | null;
    usage?: Omit<AiTokenUsage, 'costUsd'>;
    costUsd?: number;
    /** This server's own figures over the same span (from .. until), to compare like with like. */
    app?: AiTokenUsage;
  };
}

/** PUT /api/admin/ai-credit. balanceUsd null removes it. */
export interface AiCreditInput {
  balanceUsd: number | null;
  /** When it was read on the Billing page; default now. */
  asOf?: string;
}
