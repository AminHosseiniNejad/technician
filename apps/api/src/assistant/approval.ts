/**
 * The AI switch. An admin switches the AI on for one provider after reading where the data goes; the approval is
 * stored with that provider's description (provider, model, endpoint, region). When the server later runs with a
 * different one (another provider, model, endpoint or region), the AI counts as off until an admin approves the new
 * recipient: data never goes somewhere nobody approved.
 *
 * v0.14: when the admin offers several models (models.ts), the approved "model" is the whole offered set.
 *
 * Every AI feature (assistant, automations, AI document drafts, maintenance annex) asks this module.
 */
import type { Db } from '../db.js';
import { approvedDescription, modelSettings } from './models.js';
import type { AssistantProvider } from './provider.js';
import { json } from './store.js';

export type ProviderInfo = AssistantProvider['description'];

const FIELDS = ['provider', 'model', 'endpoint', 'region'] as const;

export const sameProvider = (a: ProviderInfo | null | undefined, b: ProviderInfo | null | undefined): boolean =>
  !!a && !!b && FIELDS.every((k) => a[k] === b[k]);

export interface AiSwitch {
  /** On, and approved for the provider the server runs now. */
  enabled: boolean;
  /** Switched on for another provider than the current one: the provider that was approved (null if unknown). */
  providerChanged?: ProviderInfo | null;
  changedAt?: string | Date;
  changedBy?: string;
}

/** The recipient as an approval names it now: the provider with the offered models. */
export async function currentRecipient(db: Db, assistant: AssistantProvider): Promise<ProviderInfo> {
  return approvedDescription(assistant, await modelSettings(db, assistant));
}

export async function aiSwitch(db: Db, assistant: AssistantProvider | undefined): Promise<AiSwitch> {
  const { rows } = await db.query<{ enabled: boolean; provider: unknown; changed_at: string | Date; display_name: string | null }>(
    'SELECT s.enabled, s.provider, s.changed_at, u.display_name FROM assistant_settings s LEFT JOIN users u ON u.id = s.changed_by WHERE s.id = 1',
  );
  const r = rows[0];
  if (!r) return { enabled: false };
  const approved = r.provider == null ? null : json<ProviderInfo | null>(r.provider as string);
  const base = { changedAt: r.changed_at, changedBy: r.display_name ?? undefined };
  if (!assistant || !r.enabled) return { enabled: false, ...base };
  if (!sameProvider(approved, await currentRecipient(db, assistant))) return { enabled: false, providerChanged: approved, ...base };
  return { enabled: true, ...base };
}
