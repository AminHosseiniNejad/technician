/**
 * v0.15 AI usage ledger: one row per model call, with the token counts the API reported for it (the numbers the
 * Console counts) and its cost at list price. Every feature that calls the model goes through `metered`, so a call is
 * recorded even when the feature fails afterwards (the tokens were still billed).
 */
import type { AiFeature, AiTokenUsage } from '@technician/api-contract';
import type { Db } from '../db.js';
import { callCost, roundUsd } from './pricing.js';
import type { AssistantProvider, ProviderRequest, ProviderResponse } from './provider.js';

export interface MeterContext {
  feature: AiFeature;
  userId?: string | null;
  conversationId?: string;
  seq?: number;
  /** Draft, annex or automation id. */
  ref?: string;
}

export async function recordCall(db: Db, ctx: MeterContext, r: Pick<ProviderResponse, 'model' | 'usage'>): Promise<void> {
  const u = r.usage;
  const cost = callCost(r.model, u);
  await db.query(
    `INSERT INTO ai_usage (feature, user_id, conversation_id, seq, ref, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cache_write_1h_tokens, web_search_requests, inference_geo, cost_usd)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      ctx.feature,
      ctx.userId ?? null,
      ctx.conversationId ?? null,
      ctx.seq ?? null,
      ctx.ref ?? null,
      r.model,
      u.input,
      u.output,
      u.cacheRead,
      u.cacheWrite,
      u.cacheWrite1h ?? 0,
      u.webSearch ?? 0,
      u.geo ?? null,
      cost === null ? null : roundUsd(cost),
    ],
  );
}

/** The same provider; every successful call is written to the ledger. A failed write is logged, never thrown. */
export function metered(p: AssistantProvider, db: Db, ctx: MeterContext, log: (e: unknown) => void = (e) => console.error('ai usage not recorded', e)): AssistantProvider {
  return {
    description: p.description,
    ...(p.models ? { models: p.models } : {}),
    ...(p.setDefaultModel ? { setDefaultModel: (m: string) => p.setDefaultModel!(m) } : {}),
    async complete(req: ProviderRequest) {
      const r = await p.complete(req);
      await recordCall(db, ctx, r).catch(log);
      return r;
    },
  };
}

// ---------------------------------------------------------------- sums

export const SUM_SQL = `count(*) AS calls,
  coalesce(sum(input_tokens), 0) AS input, coalesce(sum(output_tokens), 0) AS output,
  coalesce(sum(cache_read_tokens), 0) AS cache_read, coalesce(sum(cache_write_tokens), 0) AS cache_write,
  sum(cost_usd) AS cost, bool_or(cost_usd IS NULL) AS unpriced`;

export interface SumRow {
  calls: string | number;
  input: string | number;
  output: string | number;
  cache_read: string | number;
  cache_write: string | number;
  cost: string | number | null;
  unpriced: boolean | null;
}

export function toUsage(r: SumRow): AiTokenUsage {
  const input = Number(r.input);
  const output = Number(r.output);
  const cacheRead = Number(r.cache_read);
  const cacheWrite = Number(r.cache_write);
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    total: input + output + cacheRead + cacheWrite,
    costUsd: r.unpriced ? null : roundUsd(Number(r.cost ?? 0)),
    calls: Number(r.calls),
  };
}

export const emptyUsage = (): AiTokenUsage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: 0, calls: 0 });

/** Per turn (seq) of one conversation, and the conversation's total. */
export async function conversationUsage(db: Db, conversationId: string): Promise<{ bySeq: Map<number, AiTokenUsage>; total?: AiTokenUsage }> {
  const { rows } = await db.query<SumRow & { seq: number | null }>(`SELECT seq, ${SUM_SQL} FROM ai_usage WHERE conversation_id = $1 GROUP BY seq`, [conversationId]);
  const bySeq = new Map<number, AiTokenUsage>();
  for (const r of rows) if (r.seq !== null) bySeq.set(r.seq, toUsage(r));
  if (!rows.length) return { bySeq };
  const { rows: t } = await db.query<SumRow>(`SELECT ${SUM_SQL} FROM ai_usage WHERE conversation_id = $1`, [conversationId]);
  return { bySeq, total: toUsage(t[0]!) };
}

/** A turn saved before v0.15 has no ledger rows: its usage comes from the model calls stored with it. */
export function usageFromSteps(steps: { model: string; usage: { input: number; output: number; cacheRead: number; cacheWrite: number } }[]): AiTokenUsage {
  const u = emptyUsage();
  for (const s of steps) {
    u.input += s.usage.input;
    u.output += s.usage.output;
    u.cacheRead += s.usage.cacheRead;
    u.cacheWrite += s.usage.cacheWrite;
    const c = callCost(s.model, s.usage);
    u.costUsd = u.costUsd === null || c === null ? null : u.costUsd + c;
    u.calls++;
  }
  u.total = u.input + u.output + u.cacheRead + u.cacheWrite;
  if (u.costUsd !== null) u.costUsd = roundUsd(u.costUsd);
  return u;
}

/** Sum of several usages (absent ones skipped); undefined when none is given. */
export function sumUsage(list: (AiTokenUsage | undefined)[]): AiTokenUsage | undefined {
  const present = list.filter((u): u is AiTokenUsage => !!u);
  if (!present.length) return undefined;
  const s = emptyUsage();
  for (const u of present) {
    s.input += u.input;
    s.output += u.output;
    s.cacheRead += u.cacheRead;
    s.cacheWrite += u.cacheWrite;
    s.total += u.total;
    s.calls += u.calls;
    s.costUsd = s.costUsd === null || u.costUsd === null ? null : s.costUsd + u.costUsd;
  }
  if (s.costUsd !== null) s.costUsd = roundUsd(s.costUsd);
  return s;
}

/** Cost of this server's calls in [from, to). */
export async function costBetween(db: Db, from: Date, to: Date): Promise<number> {
  const { rows } = await db.query<{ cost: string | number | null }>('SELECT sum(cost_usd) AS cost FROM ai_usage WHERE at >= $1 AND at < $2', [from.toISOString(), to.toISOString()]);
  return Number(rows[0]?.cost ?? 0);
}
