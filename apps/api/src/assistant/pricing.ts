/**
 * Claude API list prices (USD per million tokens), from https://platform.claude.com/docs/en/about-claude/pricing
 * (checked 2026-12-18). Used to show what each AI call cost right away; the Console's Cost page stays the bill
 * (discounts, credits and prices changed after this date are only there).
 *
 * Rules applied per call, as Anthropic bills them:
 *  - cache writes: 5-minute 1.25x base input, 1-hour 2x base input; cache reads at the model's own rate;
 *  - Claude Haiku 5.5: a call whose prompt (input + cache reads + cache writes) is over 100,000 tokens pays the
 *    higher prices for every token of that call;
 *  - inference_geo "us": 1.1x on everything (Claude 4.6 and later);
 *  - web search: $10 per 1,000 searches.
 */

export interface CallUsage {
  /** Uncached input tokens. */
  input: number;
  output: number;
  cacheRead: number;
  /** All cache-write tokens (5-minute and 1-hour). */
  cacheWrite: number;
  /** The part of cacheWrite written to the 1-hour cache (absent = all 5-minute). */
  cacheWrite1h?: number;
  webSearch?: number;
  /** Where inference ran, as the API reports it (usage.inference_geo). */
  geo?: string | null;
}

interface Rates {
  input: number;
  write5m: number;
  write1h: number;
  read: number;
  output: number;
}
interface ModelPrice extends Rates {
  /** Higher prices for a call whose prompt is over `over` tokens. */
  long?: Rates & { over: number };
}

const r = (input: number, read: number, output: number): Rates => ({ input, write5m: input * 1.25, write1h: input * 2, read, output });

const PRICES: Record<string, ModelPrice> = {
  'claude-fable-5-2': r(8, 0.2, 40),
  'claude-mythos-5-2': r(8, 0.2, 40),
  'claude-fable-5-1': r(10, 0.25, 50),
  'claude-fable-5': r(10, 1, 50),
  'claude-opus-5-5': r(4, 0.2, 20),
  'claude-opus-5': r(5, 0.5, 25),
  'claude-opus-4-8': r(5, 0.5, 25),
  'claude-opus-4-7': r(5, 0.5, 25),
  'claude-opus-4-6': r(5, 0.5, 25),
  'claude-sonnet-5-5': r(2, 0.1, 10),
  'claude-sonnet-5': r(2, 0.2, 10),
  'claude-sonnet-4-6': r(3, 0.3, 15),
  'claude-haiku-5-5': { ...r(0.1, 0.01, 0.5), long: { over: 100_000, ...r(0.5, 0.05, 2.5) } },
  'claude-haiku-4-5': r(1, 0.1, 5),
  // built-in test model (TECHNICIAN_AI_PROVIDER=demo): no AI, free
  'technician-demo': r(0, 0, 0),
};

const WEB_SEARCH_USD = 10 / 1000;
/** Models before Claude 4.6 do not take inference_geo, so no multiplier. */
const NO_GEO = new Set(['claude-haiku-4-5', 'technician-demo']);

const base = (model: string) => model.replace(/-\d{8}$/, '');

/** TECHNICIAN_AI_PRICE="input,output[,cacheRead]" overrides every model (a local model with a known cost). */
function override(env: NodeJS.ProcessEnv): ModelPrice | undefined {
  const o = env.TECHNICIAN_AI_PRICE?.split(',').map(Number);
  if (!o || o.length < 2 || !o.every(Number.isFinite)) return undefined;
  return r(o[0]!, o[2] ?? o[0]! / 10, o[1]!);
}

export function priceOf(model: string, env: NodeJS.ProcessEnv = process.env): ModelPrice | undefined {
  return override(env) ?? PRICES[base(model)];
}

/** List price (input, output USD per million tokens) of a model, for the model picker; undefined when unknown. */
export function listPrice(model: string): readonly [number, number] | undefined {
  const p = PRICES[base(model)];
  return p ? [p.input, p.output] : undefined;
}

/** Cost of one call in USD (not rounded); null when the model has no known price. */
export function callCost(model: string, u: CallUsage, env: NodeJS.ProcessEnv = process.env): number | null {
  const p = priceOf(model, env);
  if (!p) return null;
  const prompt = u.input + u.cacheRead + u.cacheWrite;
  const rates: Rates = p.long && prompt > p.long.over ? p.long : p;
  const w1h = Math.min(u.cacheWrite1h ?? 0, u.cacheWrite);
  const tokens = u.input * rates.input + u.output * rates.output + u.cacheRead * rates.read + (u.cacheWrite - w1h) * rates.write5m + w1h * rates.write1h;
  const geo = u.geo === 'us' && !NO_GEO.has(base(model)) ? 1.1 : 1;
  return (tokens / 1e6) * geo + (u.webSearch ?? 0) * WEB_SEARCH_USD;
}

/** Rounded to 6 decimals (the Console reports cents with 6 decimals, i.e. 1e-8 USD; this is plenty). */
export const roundUsd = (usd: number) => Math.round(usd * 1e6) / 1e6;
