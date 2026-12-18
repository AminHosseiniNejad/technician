import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { Role, UserInput, UserScope, UserWithStatus } from '@technician/api-contract';
import { scopeOf } from '../scope.js';
import { hashPassword, requireAdmin } from '../auth.js';
import { audit } from '../audit.js';
import type { Db } from '../db.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { isUuid } from '../repo.js';
import type { AppDeps } from '../app.js';

export const ROLES: Role[] = ['admin', 'technician', 'viewer'];
export const LOCALES = ['sv', 'en'] as const;
export const MIN_PASSWORD = 8;
const USERNAME = /^[A-Za-z0-9._@-]{2,64}$/;

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  locale: 'sv' | 'en';
  disabled: boolean;
  created_at: unknown;
  auth_source?: 'local' | 'oidc';
  write_level?: 'none' | 'plant' | 'remote';
  passkeys?: string | number;
}

const USER_COLUMNS = 'id, username, display_name, role, locale, disabled, created_at, auth_source, write_level, (SELECT count(*) FROM passkeys p WHERE p.user_id = users.id) AS passkeys';

const toUser = (r: UserRow, scope: UserScope = { sites: [], machines: [] }): UserWithStatus => ({
  id: r.id,
  username: r.username,
  displayName: r.display_name,
  role: r.role,
  locale: r.locale,
  disabled: Boolean(r.disabled),
  createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  scope,
  authSource: r.auth_source ?? 'local',
  writeLevel: r.write_level ?? 'none',
  passkeys: Number(r.passkeys ?? 0),
});

export async function listUsers(db: Db): Promise<UserWithStatus[]> {
  const { rows } = await db.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users ORDER BY lower(username)`);
  const sc = await db.query<{ user_id: string; kind: string; value: string }>('SELECT user_id, kind, value FROM user_scopes ORDER BY value');
  const of = (id: string): UserScope => ({
    sites: sc.rows.filter((x) => x.user_id === id && x.kind === 'site').map((x) => x.value),
    machines: sc.rows.filter((x) => x.user_id === id && x.kind === 'machine').map((x) => x.value),
  });
  return rows.map((r) => toUser(r, of(r.id)));
}

export async function getUser(db: Db, id: string): Promise<UserWithStatus> {
  if (!isUuid(id)) throw notFound('User');
  const { rows } = await db.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound('User');
  return toUser(rows[0], await scopeOf(db, id));
}

/** Validate a full (create) or partial (update) user body. */
function clean(b: Partial<UserInput> | undefined, create: boolean): Partial<UserInput> {
  const out: Partial<UserInput> = {};
  if (!b || typeof b !== 'object') throw badRequest('body expected');
  if (b.username !== undefined || create) {
    const u = typeof b.username === 'string' ? b.username.trim() : '';
    if (!USERNAME.test(u)) throw badRequest('username: 2-64 characters, letters, digits and . _ @ -');
    out.username = u;
  }
  if (b.displayName !== undefined || create) {
    const d = typeof b.displayName === 'string' ? b.displayName.trim() : '';
    if (!d || d.length > 100) throw badRequest('displayName is required (max 100 characters)');
    out.displayName = d;
  }
  if (b.role !== undefined || create) {
    if (!ROLES.includes(b.role as Role)) throw badRequest('role must be admin, technician or viewer');
    out.role = b.role;
  }
  if (b.locale !== undefined) {
    if (!LOCALES.includes(b.locale)) throw badRequest('locale must be sv or en');
    out.locale = b.locale;
  }
  if (b.password !== undefined || create) {
    if (typeof b.password !== 'string' || b.password.length < MIN_PASSWORD) throw badRequest(`password must have at least ${MIN_PASSWORD} characters`);
    out.password = b.password;
  }
  if (b.disabled !== undefined) {
    if (typeof b.disabled !== 'boolean') throw badRequest('disabled must be true or false');
    out.disabled = b.disabled;
  }
  if (b.scope !== undefined) {
    const sc = b.scope as Partial<UserScope> | null;
    const sites = Array.isArray(sc?.sites) ? sc!.sites : [];
    const machines = Array.isArray(sc?.machines) ? sc!.machines : [];
    if (sites.length > 50 || sites.some((x) => typeof x !== 'string' || !x.trim() || x.length > 100)) throw badRequest('scope.sites: up to 50 site names');
    if (machines.length > 500 || machines.some((x) => typeof x !== 'string' || !isUuid(x))) throw badRequest('scope.machines: machine ids');
    out.scope = { sites: [...new Set(sites.map((x) => x.trim()))], machines: [...new Set(machines.map((x) => x.toLowerCase()))] };
  }
  return out;
}

async function saveScope(db: Db, userId: string, scope: UserScope) {
  await db.query('DELETE FROM user_scopes WHERE user_id = $1', [userId]);
  for (const v of scope.sites) await db.query("INSERT INTO user_scopes (user_id, kind, value) VALUES ($1, 'site', $2)", [userId, v]);
  for (const v of scope.machines) await db.query("INSERT INTO user_scopes (user_id, kind, value) VALUES ($1, 'machine', $2)", [userId, v]);
}

async function assertUsernameFree(db: Db, username: string, exceptId?: string) {
  const { rows } = await db.query('SELECT 1 FROM users WHERE lower(username) = lower($1) AND id <> $2', [username, exceptId ?? '00000000-0000-0000-0000-000000000000']);
  if (rows.length) throw new HttpError(409, 'conflict', `Username "${username}" is taken`);
}

/** User management (admin). Users are never deleted: disable them; their logbook entries stay. */
export const userRoutes =
  ({ db }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get('/api/users', async (req) => {
      requireAdmin(req);
      return listUsers(db);
    });

    app.post<{ Body: UserInput }>('/api/users', async (req, reply) => {
      const admin = requireAdmin(req);
      const u = clean(req.body, true) as UserInput;
      const hash = await hashPassword(u.password!);
      const id = randomUUID();
      await db.transaction(async (tx) => {
        await assertUsernameFree(tx, u.username);
        await tx.query('INSERT INTO users (id, username, display_name, role, locale, password_hash, disabled) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
          id,
          u.username,
          u.displayName,
          u.role,
          u.locale ?? 'sv',
          hash,
          u.disabled ?? false,
        ]);
        if (u.scope) await saveScope(tx, id, u.scope);
        await audit(tx, admin, 'user.create', 'user', id, `Created user ${u.username} (${u.role})`, {
          scope: u.scope,
          username: u.username,
          displayName: u.displayName,
          role: u.role,
          disabled: u.disabled ?? false,
        });
      });
      return reply.status(201).send(await getUser(db, id));
    });

    app.patch<{ Params: { id: string }; Body: Partial<UserInput> }>('/api/users/:id', async (req) => {
      const admin = requireAdmin(req);
      const before = await getUser(db, req.params.id);
      const u = clean(req.body, false);
      const src = await db.query<{ auth_source: string }>('SELECT auth_source FROM users WHERE id = $1', [before.id]);
      if (src.rows[0]?.auth_source === 'oidc' && (u.password !== undefined || u.role !== undefined || u.username !== undefined)) {
        throw new HttpError(409, 'conflict', 'This user signs in with single sign-on: username, role and password are managed at the identity provider (disable and language can be changed here)');
      }
      const hash = u.password !== undefined ? await hashPassword(u.password) : undefined;
      const cols: Record<string, unknown> = {
        username: u.username,
        display_name: u.displayName,
        role: u.role,
        locale: u.locale,
        disabled: u.disabled,
        password_hash: hash,
      };
      const sets: string[] = [];
      const params: unknown[] = [];
      for (const [col, v] of Object.entries(cols)) {
        if (v === undefined) continue;
        params.push(v);
        sets.push(`${col} = $${params.length}`);
      }
      if (!sets.length && u.scope === undefined) return before;

      await db.transaction(async (tx) => {
        if (u.username !== undefined) await assertUsernameFree(tx, u.username, before.id);
        params.push(before.id);
        if (sets.length) await tx.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
        if (u.scope !== undefined) await saveScope(tx, before.id, u.scope);
        const { rows } = await tx.query<{ n: string | number }>("SELECT count(*) AS n FROM users WHERE role = 'admin' AND NOT disabled");
        if (Number(rows[0]!.n) === 0) throw new HttpError(409, 'conflict', 'At least one enabled admin must remain');
        // Disabling or a new password logs the user out everywhere.
        if (u.disabled === true || hash) await tx.query('DELETE FROM sessions WHERE user_id = $1', [before.id]);
        const fields = Object.keys(u).filter((k) => k !== 'password');
        if (hash) fields.push('password');
        const { password: _pw, ...changes } = u;
        await audit(tx, admin, 'user.update', 'user', before.id, `Updated user ${before.username}: ${fields.join(', ')}`, { changes, passwordChanged: Boolean(hash) });
      });
      return getUser(db, before.id);
    });
  };
