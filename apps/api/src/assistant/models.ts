/**
 * v0.14 model choice. The Anthropic provider can serve several Claude models; an admin offers a set of them and a
 * default, and each user picks one by service level and cost. The approval of the AI (approval.ts) then names the
 * whole offered set, so data never goes to a model nobody approved.
 */
import type { AssistantModelOption } from '@technician/api-contract';
import type { Db } from '../db.js';
import type { AssistantProvider } from './provider.js';
import { json } from './store.js';
import { listPrice } from './watchdog.js';

interface CatalogueEntry {
  id: string;
  label: string;
  tier: AssistantModelOption['tier'];
  /** The API's server-side refusal fallback exists for this model (not for Claude Haiku 5.5). */
  fallback: boolean;
  note?: string;
}

/** Cheapest first. */
export const ANTHROPIC_CATALOGUE: readonly CatalogueEntry[] = [
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', tier: 'basic', fallback: false },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', tier: 'standard', fallback: true },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', tier: 'premium', fallback: true },
  {
    id: 'claude-fable-5-2',
    label: 'Claude Fable 5.2',
    tier: 'expert',
    fallback: true,
    note: 'Needs 30-day data retention on the Anthropic account (not available under zero data retention).',
  },
];

/** Whether the server-side refusal fallback may be requested for this model. Unknown models keep it (as before). */
export function supportsFallback(model: string): boolean {
  return ANTHROPIC_CATALOGUE.find((m) => m.id === model)?.fallback ?? !model.startsWith('claude-haiku');
}

export function modelOption(id: string): AssistantModelOption {
  const c = ANTHROPIC_CATALOGUE.find((m) => m.id === id);
  const p = listPrice(id);
  return {
    id,
    label: c?.label ?? id,
    tier: c?.tier ?? 'custom',
    inputUsdPerMTok: p?.[0] ?? null,
    outputUsdPerMTok: p?.[1] ?? null,
    ...(c?.note ? { note: c.note } : {}),
  };
}

/** Catalogue order, unknown models last: the offered set has one stable spelling for the approval. */
export function sortModels(ids: Iterable<string>): string[] {
  const rank = (id: string) => {
    const i = ANTHROPIC_CATALOGUE.findIndex((m) => m.id === id);
    return i < 0 ? ANTHROPIC_CATALOGUE.length : i;
  };
  return [...new Set(ids)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export interface ModelSettings {
  offered: string[];
  default: string;
}

/** The models this provider can serve; one entry means no choice. */
export const selectableModels = (assistant: AssistantProvider): readonly string[] => assistant.models ?? [assistant.description.model];

/** The stored offered set, checked against what the provider serves now; the provider's own model when none is stored. */
export async function modelSettings(db: Db, assistant: AssistantProvider): Promise<ModelSettings> {
  const own: ModelSettings = { offered: [assistant.description.model], default: assistant.description.model };
  const { rows } = await db.query<{ models: ModelSettings | string | null }>('SELECT models FROM assistant_settings WHERE id = 1');
  const raw = rows[0]?.models ? json<ModelSettings>(rows[0].models) : null;
  if (!raw || !Array.isArray(raw.offered)) return own;
  const can = new Set(selectableModels(assistant));
  const offered = sortModels(raw.offered.filter((m) => typeof m === 'string' && can.has(m)));
  if (!offered.length) return own;
  return { offered, default: offered.includes(raw.default) ? raw.default : offered[0]! };
}

/** Validates an admin's choice; throws a message for a bad request. */
export function checkModelSettings(input: unknown, assistant: AssistantProvider): ModelSettings {
  const m = input as Partial<ModelSettings> | null;
  if (!m || !Array.isArray(m.offered) || typeof m.default !== 'string') throw new Error('models must be { offered: string[], default: string }');
  const can = new Set(selectableModels(assistant));
  const bad = m.offered.filter((x) => typeof x !== 'string' || !can.has(x));
  if (bad.length) throw new Error(`Not a model this provider serves: ${bad.join(', ')}`);
  const offered = sortModels(m.offered as string[]);
  if (!offered.length) throw new Error('Offer at least one model');
  if (!offered.includes(m.default)) throw new Error('The default model must be one of the offered models');
  return { offered, default: m.default };
}

/** The recipient an approval names: the provider's description with the offered models in place of its own. */
export function approvedDescription(assistant: AssistantProvider, ms: ModelSettings): AssistantProvider['description'] {
  if (ms.offered.length === 1 && ms.offered[0] === assistant.description.model) return assistant.description;
  return { ...assistant.description, model: ms.offered.join(', ') };
}
