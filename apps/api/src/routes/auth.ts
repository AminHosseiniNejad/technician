import type { FastifyPluginAsync } from 'fastify';
import type { LoginRequest } from '@technician/api-contract';
import { login, logout, requireUser, SESSION_COOKIE, setSessionCookie } from '../auth.js';
import { HttpError } from '../errors.js';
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
        throw new HttpError(401, 'unauthorized', 'Wrong username or password');
      }
      failures.delete(key);
      setSessionCookie(reply, result.token, config.cookieSecure, config.sessionHours);
      return result.user;
    });

    app.post('/api/auth/logout', async (req, reply) => {
      const token = req.cookies[SESSION_COOKIE];
      if (token) await logout(db, token);
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return reply.status(204).send();
    });

    app.get('/api/auth/me', async (req) => requireUser(req));
  };
