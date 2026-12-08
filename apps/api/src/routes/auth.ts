import type { FastifyPluginAsync } from 'fastify';
import type { LoginRequest } from '@technician/api-contract';
import { hashPassword, login, logout, requireUser, SESSION_COOKIE, setSessionCookie, tokenHash, verifyPassword } from '../auth.js';
import { audit } from '../audit.js';
import { badRequest, HttpError } from '../errors.js';
import { getUser, LOCALES, MIN_PASSWORD } from './users.js';
import type { AppDeps } from '../app.js';

/** Naive in-memory throttle: 10 failed logins per username+IP per 15 min. */
const failures = new Map<string, { n: number; until: number }>();

export const authRoutes =
  ({ db, config }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.post<{ Body: LoginRequest }>('/api/auth/login', async (req, reply) => {
      const { username, password } = req.body ?? ({} as LoginRequest);
      if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
        throw new HttpError(400, 'bad-request', 'username and password required');
      }
      const key = `${username.toLowerCase()}|${req.ip}`;
      const f = failures.get(key);
      if (f && f.n >= 10 && f.until > Date.now()) throw new HttpError(429, 'too-many-attempts', 'Too many failed logins; try again later');

      const result = await login(db, username, password, config.sessionHours);
      if (!result) {
        failures.set(key, { n: (f && f.until > Date.now() ? f.n : 0) + 1, until: Date.now() + 15 * 60_000 });
        // Never the password; the attempted username and address only.
        const name = username.slice(0, 100);
        await audit(db, null, 'auth.login-failed', 'user', null, `Failed login for "${name}"`, { username: name, ip: req.ip });
        throw new HttpError(401, 'unauthorized', 'Wrong username or password');
      }
      failures.delete(key);
      await audit(db, result.user, 'auth.login', 'user', result.user.id, `${result.user.username} logged in`, { ip: req.ip });
      setSessionCookie(reply, result.token, config.cookieSecure, config.sessionHours);
      return result.user;
    });

    app.post('/api/auth/logout', async (req, reply) => {
      const token = req.cookies[SESSION_COOKIE];
      if (token) await logout(db, token);
      if (req.user) await audit(db, req.user, 'auth.logout', 'user', req.user.id, `${req.user.username} logged out`);
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return reply.status(204).send();
    });

    app.get('/api/auth/me', async (req) => requireUser(req));

    /** Own settings: language, and password (needs the current one). */
    app.patch<{ Body: { locale?: 'sv' | 'en'; password?: string; currentPassword?: string } }>('/api/auth/me', async (req) => {
      const user = requireUser(req);
      const b = req.body ?? {};
      if (b.locale !== undefined && !LOCALES.includes(b.locale)) throw badRequest('locale must be sv or en');
      if (b.password !== undefined) {
        if (typeof b.password !== 'string' || b.password.length < MIN_PASSWORD) throw badRequest(`password must have at least ${MIN_PASSWORD} characters`);
        const { rows } = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [user.id]);
        if (typeof b.currentPassword !== 'string' || !(await verifyPassword(b.currentPassword, rows[0]!.password_hash))) {
          throw new HttpError(403, 'forbidden', 'Current password is wrong');
        }
      }
      const newHash = b.password !== undefined ? await hashPassword(b.password) : undefined;
      const changed: string[] = [];
      await db.transaction(async (tx) => {
        if (b.locale !== undefined) {
          await tx.query('UPDATE users SET locale = $1 WHERE id = $2', [b.locale, user.id]);
          changed.push('locale');
        }
        if (newHash) {
          await tx.query('UPDATE users SET password_hash = $1 WHERE id = $2', [newHash, user.id]);
          // Log out the user's other sessions; keep this one.
          await tx.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [user.id, tokenHash(req.cookies[SESSION_COOKIE] ?? '')]);
          changed.push('password');
        }
        if (changed.length) await audit(tx, user, 'user.update-self', 'user', user.id, `${user.username} changed own ${changed.join(' and ')}`, { fields: changed });
      });
      const { id, username, displayName, role, locale } = await getUser(db, user.id);
      return { id, username, displayName, role, locale };
    });
  };
