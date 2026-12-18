/**
 * v0.15 optional: the Console's own usage and cost figures (platform.claude.com, Usage and Cost pages), read with
 * Anthropic's Usage and Cost Analytics API. Only when an admin puts an Admin API key on the server:
 *
 *   TECHNICIAN_ANTHROPIC_ADMIN_KEY=sk-ant-admin...   (Console organizations only; off when unset)
 *   TECHNICIAN_ANTHROPIC_API_KEY_ID=apikey_...       (optional: only the API key Technician uses)
 *
 * An Admin API key can also manage the organization's members and API keys: keep it in the server's .env only,
 * give it an expiry and rotate it. It is never sent to the browser and never logged.
 *
 * The API's rules this follows: a request covers at most 31 days (longer spans are split), starts on or after
 * 2026-01-01 and within the last 365 days, and both ends are rounded down to the hour. Data arrives 4 to 24 hours
 * late; `data_refreshed_at` says where it is complete. Results are kept 10 minutes (repeated polling should stay at
 * about once a minute).
 */
import Anthropic from '@anthropic-ai/sdk';
import type { AiTokenUsage } from '@technician/api-contract';

export type ConsoleUsage = Omit<AiTokenUsage, 'costUsd'>;
export interface ConsoleTotals {
  usage: ConsoleUsage;
  costUsd: number;
  /** Where the Console's data is complete (ISO); null when no data has landed for the span yet. */
  until: string | null;
}

/** The two calls this needs; the real one wraps the SDK, tests pass a fake. */
export interface AnalyticsApi {
  usage(params: { starting_at: string; ending_at: string; api_key_ids?: string[] }): Promise<{ rows: { usage: { uncached_input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation: { ephemeral_1h_input_tokens: number; ephemeral_5m_input_tokens: number }; requests: number | null } }[]; refreshedAt: string | null }>;
  cost(params: { starting_at: string; ending_at: string; api_key_ids?: string[] }): Promise<{ rows: { cost: { amount: string } }[]; refreshedAt: string | null }>;
}

const DAY = 86_400_000;
const HOUR = 3_600_000;
const EARLIEST = Date.parse('2026-01-01T00:00:00Z');
const TTL = 10 * 60_000;

export const floorHour = (d: Date) => new Date(Math.floor(d.getTime() / HOUR) * HOUR);

function sdkApi(adminKey: string, baseURL?: string): AnalyticsApi {
  const client = new Anthropic({ apiKey: adminKey, ...(baseURL ? { baseURL } : {}), maxRetries: 2, timeout: 30_000 });
  const analytics = client.beta.organization.analytics;
  return {
    async usage(params) {
      const rows: Awaited<ReturnType<AnalyticsApi['usage']>>['rows'] = [];
      let refreshedAt: string | null = null;
      let page = await analytics.usage.list({ ...params, limit: 1000 });
      for (;;) {
        rows.push(...page.data);
        refreshedAt = page.data_refreshed_at;
        if (!page.hasNextPage()) break;
        page = await page.getNextPage();
      }
      return { rows, refreshedAt };
    },
    async cost(params) {
      const rows: { cost: { amount: string } }[] = [];
      let refreshedAt: string | null = null;
      let page = await analytics.cost.list({ ...params, limit: 1000 });
      for (;;) {
        rows.push(...page.data);
        refreshedAt = page.data_refreshed_at;
        if (!page.hasNextPage()) break;
        page = await page.getNextPage();
      }
      return { rows, refreshedAt };
    },
  };
}

export class ConsoleSource {
  readonly scope: 'organization' | 'api-key';
  private readonly cache = new Map<string, { at: number; value: Promise<ConsoleTotals> }>();

  constructor(
    private readonly api: AnalyticsApi,
    private readonly apiKeyId?: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.scope = apiKeyId ? 'api-key' : 'organization';
  }

  /** Earliest start the API accepts now. */
  earliest(): Date {
    return new Date(Math.max(EARLIEST, floorHour(new Date(this.now().getTime() - 365 * DAY + HOUR)).getTime()));
  }

  /** The Console's totals for [from, to), split into spans of at most 31 days. */
  totals(from: Date, to: Date): Promise<ConsoleTotals> {
    const start = floorHour(from);
    const end = floorHour(new Date(Math.min(to.getTime(), this.now().getTime())));
    const key = `${start.toISOString()}|${end.toISOString()}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < TTL) return hit.value;
    const value = this.load(start, end);
    this.cache.set(key, { at: Date.now(), value });
    value.catch(() => this.cache.delete(key));
    return value;
  }

  private async load(start: Date, end: Date): Promise<ConsoleTotals> {
    if (start < this.earliest()) throw new Error(`The Console's figures start at ${this.earliest().toISOString().slice(0, 10)} (at most 365 days back, not before 2026-01-01)`);
    const usage: ConsoleUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, calls: 0 };
    let cents = 0;
    let until: string | null = null;
    let anyEmpty = false;
    for (let s = start.getTime(); s < end.getTime(); s += 31 * DAY) {
      const params = {
        starting_at: new Date(s).toISOString(),
        ending_at: new Date(Math.min(s + 31 * DAY, end.getTime())).toISOString(),
        ...(this.apiKeyId ? { api_key_ids: [this.apiKeyId] } : {}),
      };
      const [u, c] = await Promise.all([this.api.usage(params), this.api.cost(params)]);
      for (const r of u.rows) {
        const m = r.usage;
        usage.input += m.uncached_input_tokens;
        usage.output += m.output_tokens;
        usage.cacheRead += m.cache_read_input_tokens;
        usage.cacheWrite += (m.cache_creation?.ephemeral_5m_input_tokens ?? 0) + (m.cache_creation?.ephemeral_1h_input_tokens ?? 0);
        usage.calls += m.requests ?? 0;
      }
      for (const r of c.rows) cents += Number(r.cost.amount);
      // complete up to the earliest refresh mark of the spans; a span with no data yet has none
      for (const at of [u.refreshedAt, c.refreshedAt]) {
        if (at === null) anyEmpty = true;
        else if (until === null || at < until) until = at;
      }
    }
    usage.total = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
    return { usage, costUsd: Math.round(cents * 1e4) / 1e6, until: anyEmpty && until === null ? null : until };
  }
}

export function consoleFromEnv(env: NodeJS.ProcessEnv = process.env): ConsoleSource | undefined {
  const key = env.TECHNICIAN_ANTHROPIC_ADMIN_KEY?.trim();
  if (!key) return undefined;
  const keyId = env.TECHNICIAN_ANTHROPIC_API_KEY_ID?.trim() || undefined;
  return new ConsoleSource(sdkApi(key, env.TECHNICIAN_ANTHROPIC_ADMIN_BASE_URL?.trim() || undefined), keyId);
}

/** An error from the Console without anything that could echo a key. */
export function consoleError(e: unknown): string {
  const status = (e as { status?: number }).status;
  if (status === 401) return 'The Console refused the Admin API key (401): check TECHNICIAN_ANTHROPIC_ADMIN_KEY';
  if (status === 403 || status === 404) return `The Console refused the request (${status}): the key must be an Admin API key of a Console organization`;
  if (status === 410) return 'The Console refreshed its data during the request; try again';
  if (status === 429) return 'The Console asks to slow down (429); try again in a minute';
  const msg = (e as Error)?.message ?? String(e);
  return msg.replace(/sk-ant-[A-Za-z0-9_-]+/g, 'sk-ant-…').slice(0, 300);
}
