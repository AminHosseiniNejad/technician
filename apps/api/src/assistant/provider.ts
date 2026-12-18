/**
 * R4 model gateway. The rest of the assistant talks to `AssistantProvider` only, so a second provider (an EU cloud
 * deployment, a local model) is one more class. Messages use the Anthropic Messages API shapes as the internal
 * format.
 *
 * Off by default: without TECHNICIAN_AI_PROVIDER no provider exists and every AI route answers 503. Even with one,
 * an admin must switch the assistant on in the app (assistant_settings) after reading where the data goes.
 */
import Anthropic from '@anthropic-ai/sdk';
import { DEMO_MODEL, DemoProvider } from './demoProvider.js';
import { ANTHROPIC_CATALOGUE, supportsFallback } from './models.js';
import type { CallUsage } from './pricing.js';

export type Msg = Anthropic.Beta.BetaMessageParam;
export type ToolDef = Anthropic.Beta.BetaTool;
export type Block = Anthropic.Beta.BetaContentBlock;

export interface ProviderRequest {
  system: string;
  messages: Msg[];
  tools: ToolDef[];
  maxTokens?: number;
  /** JSON schema the answer must follow (structured output); the text block then holds the JSON. */
  jsonSchema?: Record<string, unknown>;
  /** Overrides the configured effort for this call (the watchdog uses low). */
  effort?: AiConfig['effort'];
  /** v0.14: one of the provider's `models` (the user's pick); omit for the default model. */
  model?: string;
}
export interface ProviderResponse {
  content: Block[];
  stopReason: string | null;
  /** Model that actually answered (differs from the configured one after a refusal fallback). */
  model: string;
  /** As the API reports it for this one call (billing counts the same numbers). */
  usage: CallUsage;
}

export interface AssistantProvider {
  /** Shown to the admin before switching on: who receives the data. */
  readonly description: { provider: string; model: string; endpoint: string; region: string };
  /** v0.14: the models this provider can serve (the admin offers a subset); absent = description.model only. */
  readonly models?: readonly string[];
  /** v0.14: the model used when a request names none (the admin's default); called on start and on each change. */
  setDefaultModel?(model: string): void;
  complete(req: ProviderRequest): Promise<ProviderResponse>;
}

export interface AiConfig {
  /** anthropic: the Claude API. local: a model hosted on site behind an OpenAI-compatible chat endpoint (vLLM, Ollama, LM Studio ...). */
  provider: 'anthropic' | 'local' | 'demo';
  apiKey?: string;
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  baseURL?: string;
  inferenceGeo?: string;
  fallback: boolean;
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export function aiConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AiConfig | undefined {
  const p = env.TECHNICIAN_AI_PROVIDER?.trim().toLowerCase();
  if (!p || p === 'off' || p === 'none') return undefined;
  if (p !== 'anthropic' && p !== 'local' && p !== 'demo') throw new Error(`TECHNICIAN_AI_PROVIDER: unknown provider "${p}" (supported: anthropic, local, demo)`);
  // built-in test model: no AI, no network, no cost (assistant/demoProvider.ts)
  if (p === 'demo') return { provider: 'demo', model: DEMO_MODEL, effort: 'low', fallback: false };
  if (p === 'local') {
    const baseURL = env.TECHNICIAN_AI_BASE_URL?.trim();
    const model = env.TECHNICIAN_AI_MODEL?.trim();
    if (!baseURL || !model) throw new Error('TECHNICIAN_AI_PROVIDER=local needs TECHNICIAN_AI_BASE_URL (e.g. http://gpu-host:8000/v1) and TECHNICIAN_AI_MODEL');
    return { provider: 'local', apiKey: env.TECHNICIAN_AI_API_KEY?.trim() || undefined, model, effort: 'high', baseURL, inferenceGeo: env.TECHNICIAN_AI_INFERENCE_GEO?.trim() || 'on site', fallback: false };
  }
  const effort = (env.TECHNICIAN_AI_EFFORT?.trim() || 'high') as AiConfig['effort'];
  if (!EFFORTS.includes(effort)) throw new Error(`TECHNICIAN_AI_EFFORT must be one of ${EFFORTS.join(', ')}`);
  return {
    provider: 'anthropic',
    apiKey: env.TECHNICIAN_AI_API_KEY?.trim() || undefined, // else the SDK reads ANTHROPIC_API_KEY
    model: env.TECHNICIAN_AI_MODEL?.trim() || 'claude-opus-5-5',
    effort,
    baseURL: env.TECHNICIAN_AI_BASE_URL?.trim() || undefined,
    inferenceGeo: env.TECHNICIAN_AI_INFERENCE_GEO?.trim() || undefined,
    fallback: env.TECHNICIAN_AI_FALLBACK?.trim().toLowerCase() !== 'off',
  };
}

export class AnthropicProvider implements AssistantProvider {
  private readonly client: Anthropic;
  readonly description: AssistantProvider['description'];
  /** The configured model plus the catalogue (cheapest first). */
  readonly models: readonly string[];
  private defaultModel: string;

  constructor(private readonly cfg: AiConfig) {
    this.client = new Anthropic({ apiKey: cfg.apiKey, baseURL: cfg.baseURL, maxRetries: 2, timeout: 120_000 });
    this.models = [...new Set([...ANTHROPIC_CATALOGUE.map((m) => m.id), cfg.model])];
    this.defaultModel = cfg.model;
    this.description = {
      provider: 'Anthropic (Claude API)',
      model: cfg.model,
      endpoint: cfg.baseURL ?? 'https://api.anthropic.com',
      region: cfg.inferenceGeo ?? 'provider default',
    };
  }

  setDefaultModel(model: string) {
    if (this.models.includes(model)) this.defaultModel = model;
  }

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    const model = req.model && this.models.includes(req.model) ? req.model : this.defaultModel;
    const r = await this.client.beta.messages.create({
      model,
      max_tokens: req.maxTokens ?? 16_000,
      // tools and system are identical for every question: cached prefix
      cache_control: { type: 'ephemeral' },
      system: req.system,
      ...(req.tools.length ? { tools: req.tools, tool_choice: { type: 'auto' as const } } : {}),
      messages: req.messages,
      thinking: { type: 'adaptive' },
      output_config: { effort: req.effort ?? this.cfg.effort, ...(req.jsonSchema ? { format: { type: 'json_schema' as const, schema: req.jsonSchema } } : {}) },
      ...(this.cfg.inferenceGeo ? { inference_geo: this.cfg.inferenceGeo } : {}),
      // a declined request is re-run on a fallback model chosen by the API (opt out: TECHNICIAN_AI_FALLBACK=off);
      // Claude Haiku 5.5 has no server-side fallback
      ...(this.cfg.fallback && supportsFallback(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    });
    return {
      content: r.content,
      stopReason: r.stop_reason,
      model: r.model,
      usage: {
        input: r.usage.input_tokens,
        output: r.usage.output_tokens,
        cacheRead: r.usage.cache_read_input_tokens ?? 0,
        cacheWrite: r.usage.cache_creation_input_tokens ?? 0,
        cacheWrite1h: r.usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
        webSearch: r.usage.server_tool_use?.web_search_requests ?? 0,
        geo: r.usage.inference_geo ?? null,
      },
    };
  }
}

type OaMsg =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; content: string };

/** Anthropic-shaped history to OpenAI chat messages. Thinking blocks are the other provider's and are dropped. */
export function toChatMessages(system: string, messages: Msg[]): OaMsg[] {
  const out: OaMsg[] = [{ role: 'system', content: system }];
  for (const m of messages) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text' as const, text: m.content }] : (m.content as { type: string; [k: string]: unknown }[]);
    if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => String(b.text)).join('');
      const calls = blocks
        .filter((b) => b.type === 'tool_use')
        .map((b) => ({ id: String(b.id), type: 'function' as const, function: { name: String(b.name), arguments: JSON.stringify(b.input ?? {}) } }));
      out.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    const texts: string[] = [];
    for (const b of blocks) {
      if (b.type === 'tool_result') {
        const c = b.content;
        const body = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x: { text?: string }) => x.text ?? '').join('') : '';
        out.push({ role: 'tool', tool_call_id: String(b.tool_use_id), content: (b.is_error ? 'ERROR: ' : '') + body });
      } else if (b.type === 'text') texts.push(String(b.text));
    }
    if (texts.length) out.push({ role: 'user', content: texts.join('\n') });
  }
  return out;
}

const STOP: Record<string, string> = { tool_calls: 'tool_use', length: 'max_tokens', stop: 'end_turn', content_filter: 'refusal' };

/**
 * A model hosted on site (open-weight models included) behind an OpenAI-compatible /chat/completions endpoint.
 * Nothing leaves the site network. Answers go through the same tools, source check and watchdog; whether a model is
 * good enough is for the evaluation (tools/assistant-eval) to show before it is switched on.
 */
export class LocalProvider implements AssistantProvider {
  readonly description: AssistantProvider['description'];
  constructor(
    private readonly cfg: AiConfig,
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    this.description = { provider: 'Model hosted on site (OpenAI-compatible endpoint)', model: cfg.model, endpoint: cfg.baseURL!, region: cfg.inferenceGeo ?? 'on site' };
  }

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    const body = {
      model: this.cfg.model,
      max_tokens: req.maxTokens ?? 8_000,
      messages: toChatMessages(req.system, req.messages),
      ...(req.tools.length
        ? { tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })), tool_choice: 'auto' }
        : {}),
      ...(req.jsonSchema ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', schema: req.jsonSchema, strict: true } } } : {}),
    };
    const r = await this.fetchFn(this.cfg.baseURL!.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(this.cfg.apiKey ? { authorization: `Bearer ${this.cfg.apiKey}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(300_000),
    });
    if (!r.ok) throw new Error(`local model: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
    const j = (await r.json()) as {
      model?: string;
      choices?: { finish_reason?: string; message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const c = j.choices?.[0];
    const content: Block[] = [];
    if (c?.message?.content) content.push({ type: 'text', text: c.message.content, citations: null } as Block);
    for (const [i, tc] of (c?.message?.tool_calls ?? []).entries()) {
      let input: unknown = {};
      try {
        input = JSON.parse(tc.function?.arguments || '{}');
      } catch {
        input = { __invalid_json: tc.function?.arguments ?? '' };
      }
      content.push({ type: 'tool_use', id: tc.id || `call_${i}_${Date.now()}`, name: tc.function?.name ?? '', input } as Block);
    }
    const hasCalls = content.some((b) => b.type === 'tool_use');
    return {
      content,
      stopReason: hasCalls ? 'tool_use' : (STOP[c?.finish_reason ?? 'stop'] ?? 'end_turn'),
      model: j.model ?? this.cfg.model,
      usage: { input: j.usage?.prompt_tokens ?? 0, output: j.usage?.completion_tokens ?? 0, cacheRead: 0, cacheWrite: 0 },
    };
  }
}

export function providerFromConfig(cfg: AiConfig | undefined): AssistantProvider | undefined {
  if (!cfg) return undefined;
  if (cfg.provider === 'demo') return new DemoProvider();
  return cfg.provider === 'local' ? new LocalProvider(cfg) : new AnthropicProvider(cfg);
}
