/**
 * R1 scoped access (v0.9). One installation serves one customer; inside it a user can be limited to sites and/or
 * machines (user_scopes). No scope rows = every machine; admins always see everything. The read-only "viewer" role
 * (customer staff, builder service) cannot change anything.
 *
 * Enforced centrally, so a new route is covered without remembering to:
 *  - preHandler: the machine a request touches is found from the route's parameters (machine, version, logbook
 *    entry, document, loop check, alarm dataset, trend, watch table, photo); out of scope -> 404, as if it did not
 *    exist. Creating a logbook entry checks the body's machineId. Cross-machine exports are refused for scoped users.
 *  - preSerialization: lists of machines / of objects with a machineId, and the installed base, are filtered.
 *  - viewer: every request that is not GET/HEAD is refused (own password and language, and logout, excepted).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { User, UserScope } from '@tagzon/api-contract';
import type { Db } from './db.js';
import { HttpError, notFound } from './errors.js';
import { isUuid } from './repo.js';

export async function scopeOf(db: Db, userId: string): Promise<UserScope> {
  const { rows } = await db.query<{ kind: 'site' | 'machine'; value: string }>('SELECT kind, value FROM user_scopes WHERE user_id = $1 ORDER BY kind, value', [userId]);
  return { sites: rows.filter((r) => r.kind === 'site').map((r) => r.value), machines: rows.filter((r) => r.kind === 'machine').map((r) => r.value) };
}

/** Machine ids the user may see; null = all. */
export async function allowedMachines(db: Db, user: User): Promise<Set<string> | null> {
  if (user.role === 'admin') return null;
  const s = await scopeOf(db, user.id);
  if (!s.sites.length && !s.machines.length) return null;
  const { rows } = await db.query<{ id: string }>('SELECT id FROM machines WHERE id = ANY($1::uuid[]) OR lower(coalesce(site, \'\')) = ANY($2::text[])', [
    s.machines.filter(isUuid),
    s.sites.map((x) => x.toLowerCase()),
  ]);
  return new Set(rows.map((r) => r.id));
}

const cache = new WeakMap<FastifyRequest, Promise<Set<string> | null>>();
export function allowedFor(db: Db, req: FastifyRequest): Promise<Set<string> | null> {
  if (!req.user) return Promise.resolve(null);
  let p = cache.get(req);
  if (!p) cache.set(req, (p = allowedMachines(db, req.user)));
  return p;
}

/** route pattern -> how to find the machine of the object in it. */
const OBJECT_LOOKUPS: { test: RegExp; param: string; sql?: string }[] = [
  { test: /^\/api\/machines\/:id\b/, param: 'id' },
  { test: /:machineId\b/, param: 'machineId' },
  { test: /:vid\b/, param: 'vid', sql: 'SELECT machine_id FROM program_versions WHERE id = $1' },
  { test: /:other\b/, param: 'other', sql: 'SELECT machine_id FROM program_versions WHERE id = $1' },
  { test: /^\/api\/logbook\/entries\/:id\b/, param: 'id', sql: 'SELECT machine_id FROM logbook_entries WHERE id = $1' },
  { test: /^\/api\/logbook\/photos\/:photoId\b/, param: 'photoId', sql: 'SELECT e.machine_id FROM logbook_photos p JOIN logbook_entries e ON e.id = p.entry_id WHERE p.id = $1' },
  { test: /^\/api\/documents\/:id\b/, param: 'id', sql: 'SELECT machine_id FROM documents WHERE id = $1' },
  { test: /^\/api\/loop-checks\/photos\/:photoId\b/, param: 'photoId', sql: 'SELECT c.machine_id FROM loop_check_photos p JOIN loop_checks c ON c.id = p.loop_check_id WHERE p.id = $1' },
  { test: /^\/api\/loop-checks\/:id\b/, param: 'id', sql: 'SELECT machine_id FROM loop_checks WHERE id = $1' },
  { test: /^\/api\/alarm-datasets\/:id\b/, param: 'id', sql: 'SELECT machine_id FROM alarm_datasets WHERE id = $1' },
  { test: /^\/api\/trends\/:id\b/, param: 'id', sql: 'SELECT machine_id FROM trend_defs WHERE id = $1' },
  { test: /^\/api\/watch-tables\/:id\b/, param: 'id', sql: 'SELECT machine_id FROM watch_tables WHERE id = $1' },
  { test: /^\/api\/annexes\/:annexId\b/, param: 'annexId', sql: 'SELECT machine_id FROM maintenance_annexes WHERE id = $1' },
  { test: /^\/api\/document-drafts\/:draftId\b/, param: 'draftId', sql: 'SELECT machine_id FROM document_drafts WHERE id = $1' },
  { test: /^\/api\/write\/requests\/:requestId\b/, param: 'requestId', sql: 'SELECT machine_id FROM write_requests WHERE id = $1' },
  { test: /^\/api\/alarm-recipients\/:recipientId\b/, param: 'recipientId', sql: 'SELECT machine_id FROM alarm_recipients WHERE id = $1' },
];

/** Routes that combine many machines and are not filtered item by item: refused for scoped users. */
const CROSS_MACHINE = [/^\/api\/export$/, /^\/api\/labels$/, /^\/api\/lifecycle\/digest$/];

/** Requests a viewer may still make. */
const VIEWER_WRITES = [/^\/api\/auth\/logout$/, /^\/api\/auth\/me$/, /^\/api\/assistant\/ask$/, /^\/api\/assistant\/conversations\/:id\/turns\/:seq\/rating$/, /^\/api\/assistant\/conversations\/:id\/hold$/];

/** Machines a request touches (by its route parameters); empty = none known (the route itself 404s unknown ids). */
export async function machinesOfRequest(db: Db, req: FastifyRequest): Promise<string[]> {
  const route = req.routeOptions?.url ?? '';
  const params = (req.params ?? {}) as Record<string, string>;
  const out: string[] = [];
  for (const l of OBJECT_LOOKUPS) {
    if (!l.test.test(route)) continue;
    const v = params[l.param];
    if (!v || !isUuid(v)) continue;
    if (!l.sql) out.push(v.toLowerCase());
    else {
      const { rows } = await db.query<{ machine_id: string | null }>(l.sql, [v]);
      if (rows[0]) out.push(rows[0].machine_id ?? '');
    }
  }
  // a new logbook entry is created by PUT with its own id: check the machine in the body
  if (req.method === 'PUT' && /^\/api\/logbook\/entries\/:id$/.test(route)) {
    const m = (req.body as { machineId?: unknown } | undefined)?.machineId;
    if (typeof m === 'string' && isUuid(m)) out.push(m.toLowerCase());
  }
  return out;
}

export function registerScope(app: FastifyInstance, db: Db) {
  app.addHook('preHandler', async (req) => {
    const user = req.user;
    if (!user) return;
    const route = req.routeOptions?.url ?? '';
    if (user.role === 'viewer' && req.method !== 'GET' && req.method !== 'HEAD' && !VIEWER_WRITES.some((r) => r.test(route))) {
      throw new HttpError(403, 'forbidden', 'Your role is read-only');
    }
    const allowed = await allowedFor(db, req);
    if (!allowed) return;
    if (CROSS_MACHINE.some((r) => r.test(route))) throw new HttpError(403, 'forbidden', 'Not available to users limited to some machines');
    for (const m of await machinesOfRequest(db, req)) if (!allowed.has(m)) throw notFound('Item');
  });

  app.addHook('preSerialization', async (req, _reply, payload: unknown) => {
    if (!req.user || !(req.routeOptions?.url ?? '').startsWith('/api/')) return payload;
    const allowed = await allowedFor(db, req);
    if (!allowed) return payload;
    const route = req.routeOptions.url!;
    if (Array.isArray(payload)) {
      if (route === '/api/machines') return payload.filter((m: { id?: string }) => !!m.id && allowed.has(m.id));
      if (payload.some((x) => x && typeof x === 'object' && 'machineId' in x)) return payload.filter((x: { machineId?: string | null }) => !x || typeof x !== 'object' || !('machineId' in x) || (!!x.machineId && allowed.has(x.machineId)));
      return payload;
    }
    // installed base: filter the items and recount
    if (payload && typeof payload === 'object' && Array.isArray((payload as { items?: unknown }).items) && 'counts' in payload) {
      const p = payload as { items: { machineId: string; status: string; advisories: { match: string; review?: unknown }[] }[]; counts: Record<string, number>; openAdvisories?: number };
      const items = p.items.filter((i) => allowed.has(i.machineId));
      const counts = Object.fromEntries(Object.keys(p.counts).map((k) => [k, 0]));
      for (const i of items) counts[i.status] = (counts[i.status] ?? 0) + 1;
      const openAdvisories = items.filter((i) => i.advisories.some((a) => (a.match === 'affected' || a.match === 'possibly-affected') && !a.review)).length;
      return { ...p, items, counts, openAdvisories };
    }
    return payload;
  });
}
