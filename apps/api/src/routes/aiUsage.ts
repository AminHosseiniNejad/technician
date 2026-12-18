/**
 * v0.15 AI usage and credit (admin). Contract: packages/api-contract/src/r4.ts (AiUsageReport, AiCreditInput).
 *
 * Three sources, labelled in the answer so nobody mistakes one for another:
 *  - this server's ledger (ai_usage): every AI call with the token counts the API returned, at list price;
 *  - the Console's figures (optional, Admin API key): the organization's own usage and cost, 4-24 h late;
 *  - the credit balance an admin copied from the Console's Billing page (Anthropic has no API for it).
 */
import type { FastifyPluginAsync } from 'fastify';
import type { AiCredit, AiCreditInput, AiFeature, AiUsageReport } from '@technician/api-contract';
import type { AppDeps } from '../app.js';
import { audit } from '../audit.js';
import { requireAdmin } from '../auth.js';
import { badRequest } from '../errors.js';
import type { Db } from '../db.js';
import { consoleError, floorHour, type ConsoleSource } from '../assistant/consoleUsage.js';
import { roundUsd } from '../assistant/pricing.js';
import { costBetween, SUM_SQL, toUsage, type SumRow } from '../assistant/usage.js';

interface StoredCredit {
  balanceUsd: number;
  asOf: string;
  setBy?: string;
  setAt?: string;
}

const DAY = 86_400_000;

function range(q: { from?: string; to?: string }, now: Date): { from: Date; to: Date } {
  const to = q.to ? new Date(q.to) : now;
  const from = q.from ? new Date(q.from) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw badRequest('from and to must be ISO dates');
  if (from >= to) throw badRequest('from must be before to');
  if (to.getTime() - from.getTime() > 400 * DAY) throw badRequest('At most 400 days at a time');
  return { from, to };
}

async function storedCredit(db: Db): Promise<StoredCredit | null> {
  const { rows } = await db.query<{ credit: StoredCredit | string | null }>('SELECT credit FROM assistant_settings WHERE id = 1');
  const c = rows[0]?.credit;
  if (!c) return null;
  return typeof c === 'string' ? (JSON.parse(c) as StoredCredit) : c;
}

async function appUsage(db: Db, from: Date, to: Date) {
  const { rows } = await db.query<SumRow>(`SELECT ${SUM_SQL} FROM ai_usage WHERE at >= $1 AND at < $2`, [from.toISOString(), to.toISOString()]);
  return toUsage(rows[0]!);
}

/** What was spent since the balance was read: the Console's data where it is complete, this server's calls after. */
async function creditOf(db: Db, c: StoredCredit, source: ConsoleSource | undefined, now: Date): Promise<{ credit: AiCredit; error?: string }> {
  const asOf = new Date(c.asOf);
  const base = { balanceUsd: c.balanceUsd, asOf: c.asOf, ...(c.setBy ? { setBy: c.setBy } : {}), ...(c.setAt ? { setAt: c.setAt } : {}) };
  const appOnly = async (error?: string) => {
    const spent = roundUsd(await costBetween(db, asOf, now));
    return { credit: { ...base, spentSinceUsd: spent, leftUsd: roundUsd(c.balanceUsd - spent), basis: 'app' as const }, ...(error ? { error } : {}) };
  };
  if (!source || asOf >= now) return appOnly();
  try {
    const first = await source.totals(asOf, now);
    if (!first.until || new Date(first.until) <= asOf) return appOnly();
    // the Console up to the last whole hour it has complete, this server's own calls from there on
    const end = floorHour(new Date(Math.min(Date.parse(first.until), now.getTime())));
    if (end <= floorHour(asOf)) return appOnly();
    const consoleCost = (await source.totals(asOf, end)).costUsd;
    const spent = roundUsd(consoleCost + (await costBetween(db, end, now)));
    return { credit: { ...base, spentSinceUsd: spent, leftUsd: roundUsd(c.balanceUsd - spent), basis: 'console', consoleUntil: end.toISOString() } };
  } catch (e) {
    return appOnly(consoleError(e));
  }
}

export const aiUsageRoutes =
  ({ db, aiConsole }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get<{ Querystring: { from?: string; to?: string } }>('/api/admin/ai-usage', async (req): Promise<AiUsageReport> => {
      requireAdmin(req);
      const now = new Date();
      const { from, to } = range(req.query ?? {}, now);
      const args = [from.toISOString(), to.toISOString()];
      const where = 'WHERE a.at >= $1 AND a.at < $2';

      const [totals, byFeature, byModel, byUser, byDay] = await Promise.all([
        db.query<SumRow>(`SELECT ${SUM_SQL} FROM ai_usage a ${where}`, args),
        db.query<SumRow & { feature: AiFeature }>(`SELECT a.feature, ${SUM_SQL} FROM ai_usage a ${where} GROUP BY a.feature ORDER BY sum(a.cost_usd) DESC NULLS LAST`, args),
        db.query<SumRow & { model: string }>(`SELECT a.model, ${SUM_SQL} FROM ai_usage a ${where} GROUP BY a.model ORDER BY sum(a.cost_usd) DESC NULLS LAST`, args),
        db.query<SumRow & { user_id: string | null; display_name: string | null }>(
          `SELECT a.user_id, u.display_name, ${SUM_SQL} FROM ai_usage a LEFT JOIN users u ON u.id = a.user_id ${where} GROUP BY a.user_id, u.display_name ORDER BY sum(a.cost_usd) DESC NULLS LAST`,
          args,
        ),
        db.query<SumRow & { day: string }>(
          `SELECT to_char(date_trunc('day', a.at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day, ${SUM_SQL} FROM ai_usage a ${where} GROUP BY 1 ORDER BY 1`,
          args,
        ),
      ]);

      const report: AiUsageReport = {
        from: from.toISOString(),
        to: to.toISOString(),
        totals: toUsage(totals.rows[0]!),
        byFeature: byFeature.rows.map((r) => ({ feature: r.feature, ...toUsage(r) })),
        byModel: byModel.rows.map((r) => ({ model: r.model, ...toUsage(r) })),
        byUser: byUser.rows.map((r) => ({ userId: r.user_id, userName: r.display_name ?? (r.user_id ? '(removed user)' : '(no user)'), ...toUsage(r) })),
        byDay: byDay.rows.map((r) => ({ day: r.day, ...toUsage(r) })),
        credit: null,
        console: { configured: !!aiConsole, ...(aiConsole ? { scope: aiConsole.scope } : {}) },
      };

      const stored = await storedCredit(db);
      let creditError: string | undefined;
      if (stored) {
        const c = await creditOf(db, stored, aiConsole, now);
        report.credit = c.credit;
        creditError = c.error;
      }

      if (aiConsole) {
        try {
          const t = await aiConsole.totals(from, to);
          // compare like with like: this server's calls over the span the Console has complete
          const end = t.until ? floorHour(new Date(Math.min(Date.parse(t.until), to.getTime()))) : floorHour(from);
          report.console = {
            ...report.console,
            until: t.until,
            usage: t.usage,
            costUsd: t.costUsd,
            app: await appUsage(db, floorHour(from), end > floorHour(from) ? end : floorHour(from)),
          };
        } catch (e) {
          report.console.error = consoleError(e);
        }
      }
      if (creditError && !report.console.error) report.console.error = creditError;
      return report;
    });

    app.put<{ Body: AiCreditInput }>('/api/admin/ai-credit', async (req) => {
      const user = requireAdmin(req);
      const b = req.body ?? ({} as AiCreditInput);
      if (b.balanceUsd === null) {
        await db.query('UPDATE assistant_settings SET credit = NULL WHERE id = 1');
        await audit(db, user, 'assistant.credit', 'assistant', null, 'AI credit balance removed', {});
        return { credit: null };
      }
      if (typeof b.balanceUsd !== 'number' || !Number.isFinite(b.balanceUsd) || b.balanceUsd < 0 || b.balanceUsd > 10_000_000) {
        throw badRequest('balanceUsd must be a number of US dollars (0 or more)');
      }
      const asOf = b.asOf ? new Date(b.asOf) : new Date();
      if (Number.isNaN(asOf.getTime())) throw badRequest('asOf must be an ISO date');
      if (asOf.getTime() > Date.now() + 5 * 60_000) throw badRequest('asOf cannot be in the future');
      const credit: StoredCredit = { balanceUsd: Math.round(b.balanceUsd * 100) / 100, asOf: asOf.toISOString(), setBy: user.displayName, setAt: new Date().toISOString() };
      await db.query(
        `INSERT INTO assistant_settings (id, enabled, credit) VALUES (1, false, $1)
         ON CONFLICT (id) DO UPDATE SET credit = $1`,
        [JSON.stringify(credit)],
      );
      await audit(db, user, 'assistant.credit', 'assistant', null, `AI credit balance set to $${credit.balanceUsd.toFixed(2)} (as of ${credit.asOf})`, { credit });
      return { credit };
    });
  };
