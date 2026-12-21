/**
 * v0.18 licensing: what the installed licence allows, which machines it covers, and the request guard.
 *
 *   - No licence: the free tier (one machine, core functions; Free One-Machine Tier Terms).
 *   - A licence covers a number of machines (or all, for a site licence) and lists features beyond the core.
 *   - Covered machines: the active (not retired) machines the admin chose, filled with the oldest when there is room.
 *     Machines not covered stay readable but are read-only and get no licensed features.
 *   - Expiry: the grace days (default 14) keep everything working with a warning; after that every machine is
 *     read-only, live functions stop, and data stays readable and exportable (EULA "effect of expiry").
 *   - Clock: the latest time seen is stored; a clock set back does not bring an expired licence back.
 * Updates are never blocked by the licence (security updates continue after a subscription lapses).
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { LicenceFeature, LicencePayload, LicenceState, LicenceStatus, LicenceWarning } from '@tagzon/api-contract';
import type { Db } from '../db.js';
import { HttpError } from '../errors.js';
import { isUuid } from '../repo.js';
import { machinesOfRequest } from '../scope.js';
import { verifyLicence } from './format.js';
import { LICENCE_KEYS } from './keys.js';

const DAY = 86_400_000;
const DEFAULT_GRACE_DAYS = 14;
const WARN_DAYS = 30;
const FREE_MACHINES = 1;

export const FEATURE_NAMES: Record<LicenceFeature, string> = {
  logbook: 'Logbook, maintenance annexes and loop checks',
  alarms: 'Alarm root-cause analysis',
  lifecycle: 'Lifecycle and vulnerability monitoring',
  live: 'Live add-on',
  write: 'Write service',
  ai: 'AI assistant',
};

/** The licensed feature a route belongs to; undefined = core. Matched against Fastify's route pattern. */
export function featureOfRoute(route: string): LicenceFeature | undefined {
  if (route === '/api/assistant/status') return undefined; // the web app asks on every page; it says "off"
  if (/^\/api\/(assistant|admin\/assistant|admin\/ai-)/.test(route) || route === '/api/logbook/entries/:id/conversation') return 'ai';
  if (/^\/api\/(document-drafts\/|machines\/:id\/document-drafts)/.test(route)) return 'ai';
  if (/^\/api\/(write\/|machines\/:machineId\/write)/.test(route) || route === '/api/users/:id/write-level') return 'write';
  if (/^\/api\/(logbook\/|machines\/:id\/logbook|versions\/:vid\/logbook-links|annexes\/|machines\/:id\/annexes|loop-checks\/|machines\/:id\/loop-checks)/.test(route)) return 'logbook';
  if (/^\/api\/(alarm-datasets\/|machines\/:machineId\/alarm-datasets)/.test(route)) return 'alarms';
  if (/^\/api\/(lifecycle|machines\/:id\/lifecycle)/.test(route)) return 'lifecycle';
  if (/^\/api\/(gateway\/|trends\/|watch-tables\/|alarm-recipients\/)/.test(route)) return 'live';
  if (/^\/api\/machines\/:machineId\/(live|online|samples|trends|watch-tables|alarm-tree|archive|alarm-notify|program-status)/.test(route)) return 'live';
  return undefined;
}

/** Changes allowed whatever the licence says: signing in, the licence itself, and freeing a machine. */
const alwaysAllowed = (method: string, route: string) =>
  route.startsWith('/api/licence') ||
  /^\/api\/auth\/(login|logout|me)$/.test(route) ||
  route.startsWith('/api/public/') ||
  /^\/api\/machines\/:id\/(retire|reinstate|deletion)$/.test(route) ||
  (method === 'DELETE' && route === '/api/machines/:id');

export interface Evaluation {
  state: LicenceState;
  licence?: LicencePayload;
  /** Features that apply now. */
  features: LicenceFeature[];
  /** Features whose data may still be read (expired: what the licence had). */
  readable: LicenceFeature[];
  limit: number | null;
  daysLeft?: number;
}

/** What a licence (or none) means at time `now` on installation `installationId`. Pure. */
export function evaluate(licence: LicencePayload | undefined, now: number): Evaluation {
  const free: Evaluation = { state: 'free', features: [], readable: [], limit: FREE_MACHINES };
  if (!licence) return free;
  if (licence.validFrom && Date.parse(licence.validFrom) > now) return { ...free, state: 'pending', licence };
  const base = { licence, features: [...licence.features], readable: [...licence.features], limit: licence.machines };
  if (!licence.expiresAt) return { ...base, state: 'active' };
  const end = Date.parse(licence.expiresAt);
  const daysLeft = Math.floor((end - now) / DAY);
  if (now <= end) return { ...base, state: 'active', daysLeft };
  const grace = (licence.graceDays ?? DEFAULT_GRACE_DAYS) * DAY;
  if (now <= end + grace) return { ...base, state: 'grace', daysLeft };
  return { ...base, state: 'expired', features: [], daysLeft };
}

interface StateRow {
  installation_id: string;
  file: string | null;
  installed_at: Date | string | null;
  installed_by_name: string | null;
  last_seen_at: Date | string;
}

export type LicensingMode = 'enforce' | 'unlimited';

export class Licensing {
  private row?: StateRow;
  private licence?: LicencePayload;
  private covered = new Set<string>();
  private activeCount = 0;
  private dirty = true;

  constructor(
    private readonly db: Db,
    readonly mode: LicensingMode = 'enforce',
    private readonly keys: readonly string[] = LICENCE_KEYS.map((k) => k.publicKey),
  ) {}

  /** Read the stored state (creating the installation id once) and check the installed licence again. */
  async load(): Promise<void> {
    await this.db.query('INSERT INTO licence_state (id, installation_id) VALUES (1, $1) ON CONFLICT (id) DO NOTHING', [randomUUID()]);
    const { rows } = await this.db.query<StateRow>('SELECT * FROM licence_state WHERE id = 1');
    this.row = rows[0]!;
    this.licence = undefined;
    if (this.row.file) {
      try {
        this.licence = this.check(this.row.file);
      } catch {
        // a licence that no longer verifies (e.g. a key withdrawn) counts as none
      }
    }
    this.dirty = true;
  }

  get installationId(): string {
    return this.row!.installation_id;
  }

  /** Now, never earlier than the latest time seen (a clock set back does not revive an expired licence). */
  now(): number {
    return Math.max(Date.now(), new Date(this.row?.last_seen_at ?? 0).getTime());
  }

  /** Record the time; called hourly. */
  async touch(): Promise<void> {
    if (!this.row) return;
    const t = new Date(this.now());
    await this.db.query('UPDATE licence_state SET last_seen_at = $1 WHERE id = 1 AND last_seen_at < $1', [t]);
    this.row.last_seen_at = t;
  }

  evaluation(): Evaluation {
    if (this.mode === 'unlimited') return { state: 'active', features: ['logbook', 'alarms', 'lifecycle', 'live', 'write', 'ai'], readable: ['logbook', 'alarms', 'lifecycle', 'live', 'write', 'ai'], limit: null };
    return evaluate(this.licence, this.now());
  }

  /** Verify a file for this installation; throws with the reason. */
  check(text: string): LicencePayload {
    const p = verifyLicence(text, this.keys);
    if (p.installationId && p.installationId !== this.installationId) throw new Error(`This licence is for installation ${p.installationId}, not this one (${this.installationId})`);
    return p;
  }

  async install(text: string, byName: string): Promise<LicencePayload> {
    const p = this.check(text);
    await this.db.query('UPDATE licence_state SET file = $1, installed_at = now(), installed_by_name = $2 WHERE id = 1', [text, byName]);
    await this.load();
    await this.reconcile();
    return p;
  }

  async remove(): Promise<void> {
    await this.db.query('UPDATE licence_state SET file = NULL, installed_at = NULL, installed_by_name = NULL WHERE id = 1');
    await this.load();
    await this.reconcile();
  }

  /** Something about machines changed (created, retired, reinstated, deleted): recompute the covered set. */
  invalidate(): void {
    this.dirty = true;
  }

  /**
   * Keep the covered set within the limit: drop the newest extras (after a smaller licence), fill free places with
   * the oldest active machines. Retired machines never hold a place.
   */
  async reconcile(): Promise<void> {
    const limit = this.evaluation().limit;
    const { rows } = await this.db.query<{ id: string; licence_seat: boolean }>('SELECT id, licence_seat FROM machines WHERE retired_at IS NULL ORDER BY created_at, id');
    const seated = rows.filter((r) => r.licence_seat).map((r) => r.id);
    const free = rows.filter((r) => !r.licence_seat).map((r) => r.id);
    const want = limit === null ? rows.map((r) => r.id) : [...seated.slice(0, limit), ...free.slice(0, Math.max(0, limit - seated.length))];
    const wantSet = new Set(want);
    const on = rows.filter((r) => wantSet.has(r.id) && !r.licence_seat).map((r) => r.id);
    const off = rows.filter((r) => !wantSet.has(r.id) && r.licence_seat).map((r) => r.id);
    if (on.length) await this.db.query('UPDATE machines SET licence_seat = true WHERE id = ANY($1::uuid[])', [on]);
    if (off.length) await this.db.query('UPDATE machines SET licence_seat = false WHERE id = ANY($1::uuid[])', [off]);
    // retired machines give their place back
    await this.db.query('UPDATE machines SET licence_seat = false WHERE retired_at IS NOT NULL AND licence_seat');
    this.covered = wantSet;
    this.activeCount = rows.length;
    this.dirty = false;
  }

  /** The admin's choice of covered machines (active ones, at most the limit). */
  async setSeats(ids: string[]): Promise<void> {
    const limit = this.evaluation().limit;
    const unique = [...new Set(ids)];
    if (limit !== null && unique.length > limit) throw new HttpError(400, 'bad-request', `The licence covers ${limit} machine${limit === 1 ? '' : 's'}; ${unique.length} were chosen`);
    if (unique.some((id) => !isUuid(id))) throw new HttpError(400, 'bad-request', 'machineIds: machine ids expected');
    const { rows } = await this.db.query<{ id: string }>('SELECT id FROM machines WHERE id = ANY($1::uuid[]) AND retired_at IS NULL', [unique]);
    if (rows.length !== unique.length) throw new HttpError(400, 'bad-request', 'Only active (not retired) machines can be covered');
    await this.db.query('UPDATE machines SET licence_seat = (id = ANY($1::uuid[]))', [unique]);
    await this.reconcile();
  }

  private async fresh(): Promise<void> {
    if (this.dirty) await this.reconcile();
  }

  async isCovered(machineId: string): Promise<boolean> {
    if (this.mode === 'unlimited') return true;
    await this.fresh();
    return this.covered.has(machineId);
  }

  async status(): Promise<LicenceStatus> {
    await this.fresh();
    const e = this.evaluation();
    const warnings: LicenceWarning[] = [];
    if (e.state === 'active' && e.daysLeft !== undefined && e.daysLeft < WARN_DAYS) warnings.push('expiring');
    if (e.state === 'grace') warnings.push('grace');
    if (e.state === 'expired') warnings.push('expired');
    if (e.state === 'pending') warnings.push('pending');
    if (this.mode === 'enforce' && this.covered.size < this.activeCount) warnings.push('uncovered');
    return {
      state: e.state,
      ...(this.licence ? { licence: this.licence } : {}),
      features: e.features,
      machines: { limit: e.limit, active: this.activeCount, covered: [...this.covered] },
      installationId: this.installationId,
      ...(e.daysLeft !== undefined ? { daysLeft: e.daysLeft } : {}),
      warnings,
      ...(this.row?.installed_at ? { installedAt: new Date(this.row.installed_at).toISOString() } : {}),
      ...(this.row?.installed_by_name ? { installedByName: this.row.installed_by_name } : {}),
    };
  }

  /** Refuse what the licence does not allow (403 'licence'). */
  async guard(db: Db, req: FastifyRequest): Promise<void> {
    if (this.mode === 'unlimited') return;
    const route = req.routeOptions?.url ?? '';
    if (!route.startsWith('/api/')) return;
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (!read && alwaysAllowed(req.method, route)) return;
    const e = this.evaluation();
    const feature = featureOfRoute(route);
    if (feature && !(read ? e.readable : e.features).includes(feature)) {
      if (e.state === 'expired') throw licenceError(`The licence has expired: ${FEATURE_NAMES[feature]} is read-only`);
      throw licenceError(`${FEATURE_NAMES[feature]} is not in your licence`);
    }
    if (!read && e.state === 'expired') throw licenceError('The licence has expired: everything is read-only (reading and export still work)');

    // new machines: within the licence's machine count
    if (req.method === 'POST' && (route === '/api/machines' || route === '/api/machines/bulk') && e.limit !== null) {
      await this.fresh();
      const adding = route === '/api/machines/bulk' ? ((req.body as { rows?: unknown[] } | undefined)?.rows?.length ?? 0) : 1;
      if (this.activeCount + adding > e.limit)
        throw licenceError(
          e.state === 'free'
            ? 'The free tier covers one machine. Retire one or install a licence for more machines'
            : `The licence covers ${e.limit} machine${e.limit === 1 ? '' : 's'}. Retire one or extend the licence`,
        );
      return;
    }

    // machines the licence does not cover: readable core only
    if (read && !feature) return;
    const ids = (await machinesOfRequest(db, req)).filter(Boolean);
    const bodyMachine = (req.body as { machineId?: unknown } | undefined)?.machineId;
    if (typeof bodyMachine === 'string' && isUuid(bodyMachine)) ids.push(bodyMachine);
    if (!ids.length) return;
    await this.fresh();
    const outside = ids.filter((id) => !this.covered.has(id));
    if (!outside.length) return;
    const { rows } = await db.query<{ name: string; retired: boolean }>('SELECT name, retired_at IS NOT NULL AS retired FROM machines WHERE id = ANY($1::uuid[])', [outside]);
    const m = rows.find((r) => !r.retired);
    if (m) throw licenceError(`"${m.name}" is not covered by the licence and is read-only; an admin can choose the covered machines on the licence page`);
  }
}

export const licenceError = (message: string) => new HttpError(403, 'licence', message);

/** The guard as a hook (after authentication), and machine changes marking the covered set stale. */
export function registerLicenceGuard(app: FastifyInstance, db: Db, licensing: Licensing): void {
  app.addHook('preHandler', async (req) => licensing.guard(db, req));
  app.addHook('onResponse', async (req) => {
    const route = req.routeOptions?.url ?? '';
    if (req.method !== 'GET' && req.method !== 'HEAD' && route.startsWith('/api/machines')) licensing.invalidate();
  });
}
