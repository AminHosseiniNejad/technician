/** Storing assistant turns: shared by interactive questions and unattended runs. */
import type { AiTokenUsage, AssistantTrace, AssistantTurn } from '@technician/api-contract';
import { usageFromSteps } from './usage.js';
import type { Db } from '../db.js';
import type { AskResult } from './agent.js';
import type { Source, ToolRunner } from './tools.js';
import { costUsd, type Flag } from './watchdog.js';

export interface TurnRow {
  conversation_id: string;
  seq: number;
  question: string;
  answer: string;
  sources: Source[] | string;
  check_result: { ok: boolean; problems: AssistantTurn['check']['problems']; cited: string[] } | string;
  outcome: AssistantTurn['outcome'];
  model: string;
  tool_calls: number;
  rating: number | null;
  logbook_entry_id: string | null;
  trace: AssistantTrace | string | null;
  flags: Flag[] | string;
  duration_ms: number | null;
  cost_usd: number | null;
  created_at: string | Date;
}

export const json = <T>(v: T | string): T => (typeof v === 'string' ? (JSON.parse(v) as T) : v);
export const iso = (v: string | Date) => new Date(v).toISOString();

/** `usage`: the turn's ledger sum (v0.15); without it, the model calls stored with the turn (older turns). */
export function toTurn(r: TurnRow, usage?: AiTokenUsage): AssistantTurn {
  const sources = json<Source[]>(r.sources);
  const trace = r.trace ? json<AssistantTrace>(r.trace) : undefined;
  const u = usage ?? (trace?.modelCalls.length ? usageFromSteps(trace.modelCalls) : undefined);
  const check = json<{ ok: boolean; problems: AssistantTurn['check']['problems']; cited: string[] }>(r.check_result);
  const byId = new Map(sources.map((s) => [s.id, s]));
  // plots are shown with the answer even when no sentence cites them
  const cited = new Set(check.cited);
  const plots = sources.filter((s) => s.chart && !cited.has(s.id) && r.answer && (json<AssistantTrace | null>(r.trace)?.steps ?? []).some((t) => t.sourceId === s.id));
  return {
    conversationId: r.conversation_id,
    seq: r.seq,
    question: r.question,
    answer: r.answer,
    sources: [...check.cited.map((id) => byId.get(id)).filter((s): s is Source => !!s), ...plots],
    consulted: sources.length,
    check: { ok: check.ok, problems: check.problems },
    outcome: r.outcome,
    model: r.model,
    aiGenerated: true,
    createdAt: iso(r.created_at),
    flags: json<Flag[]>(r.flags ?? '[]'),
    ...(trace ? { trace } : {}),
    ...(r.rating ? { rating: r.rating as 1 | -1 } : {}),
    ...(r.logbook_entry_id ? { logbookEntryId: r.logbook_entry_id } : {}),
    ...(u ? { usage: u } : {}),
  };
}

export function traceOf(result: AskResult, runner: ToolRunner, watchdogNote?: string): AssistantTrace {
  return {
    steps: runner.trace,
    modelCalls: result.modelSteps,
    durationMs: result.durationMs,
    costUsd: costUsd(result.modelSteps),
    ...(watchdogNote ? { watchdogNote } : {}),
  };
}

export async function insertTurn(
  db: Db,
  t: { conversationId: string; seq: number; question: string; result: AskResult; runner: ToolRunner; flags: Flag[]; watchdogNote?: string },
): Promise<TurnRow> {
  const trace = traceOf(t.result, t.runner, t.watchdogNote);
  const { rows } = await db.query<TurnRow>(
    `INSERT INTO assistant_turns (conversation_id, seq, question, answer, messages, sources, check_result, outcome, model, usage, tool_calls, trace, flags, duration_ms, cost_usd)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING *`,
    [
      t.conversationId,
      t.seq,
      t.question,
      t.result.answer,
      JSON.stringify(t.result.messages),
      JSON.stringify(t.runner.sources),
      JSON.stringify(t.result.check),
      t.result.stop,
      t.result.model,
      JSON.stringify(t.result.usage),
      t.result.toolCalls,
      JSON.stringify(trace),
      JSON.stringify(t.flags),
      trace.durationMs,
      trace.costUsd,
    ],
  );
  await db.query('UPDATE assistant_conversations SET updated_at = now() WHERE id = $1', [t.conversationId]);
  return rows[0]!;
}
