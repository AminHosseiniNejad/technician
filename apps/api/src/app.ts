import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { HttpError } from './errors.js';
import { SESSION_COOKIE, userForToken } from './auth.js';
import { FileStore } from './fileStore.js';
import { VersionCache } from './versionCache.js';
import { authRoutes } from './routes/auth.js';
import { machineRoutes } from './routes/machines.js';
import { versionRoutes } from './routes/versions.js';
import { codeRoutes } from './routes/code.js';
import { documentRoutes } from './routes/documents.js';
import { publicRoutes } from './routes/public.js';
import { userRoutes } from './routes/users.js';
import { logbookRoutes } from './routes/logbook.js';
import { auditRoutes } from './routes/audit.js';
import { exportRoutes } from './routes/export.js';
import { lifecycleRoutes } from './routes/lifecycle.js';
import { ioRoutes } from './routes/io.js';
import { loopCheckRoutes } from './routes/loopChecks.js';
import { complianceRoutes } from './routes/compliance.js';
import { ChangedSince } from './changedSince.js';
import { analysisRoutes } from './routes/analysis.js';
import { alarmRoutes } from './routes/alarms.js';
import { AlarmResults } from './alarmStore.js';

export interface AppDeps {
  config: Config;
  db: Db;
  files: FileStore;
  versions: VersionCache;
  /** Logbook "changed since" block diffs, cached per version pair. */
  changed: ChangedSince;
  /** R2: alarm analysis results per dataset (decompressed, small LRU). */
  alarmResults: AlarmResults;
}

/** Routes reachable without a login. Everything else under /api needs a session. */
const OPEN_ROUTES = [/^\/api\/health$/, /^\/api\/auth\/login$/, /^\/api\/public\//];

export async function buildApp(config: Config, db: Db, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? true, bodyLimit: 1024 * 1024, trustProxy: true });
  const versions = new VersionCache(db);
  const deps: AppDeps = { config, db, files: new FileStore(path.join(config.dataDir, 'files')), versions, changed: new ChangedSince(versions), alarmResults: new AlarmResults(db) };

  await app.register(cookie);
  await app.register(multipart, {
    preservePath: true,
    limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 5000, fields: 20 },
  });

  app.addHook('onRequest', async (req) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) req.user = await userForToken(db, token);
    const url = req.url.split('?')[0]!;
    if (url.startsWith('/api/') && !req.user && !OPEN_ROUTES.some((r) => r.test(url))) {
      throw new HttpError(401, 'unauthorized', 'Login required');
    }
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    if (req.url.startsWith('/api/') && !reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.code, message: (err as Error).message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.status(status).send({ error: status === 413 ? 'too-large' : 'bad-request', message: (err as Error).message });
    }
    req.log.error(err);
    return reply.status(500).send({ error: 'internal', message: 'Internal error' });
  });

  app.get('/api/health', async () => ({ ok: true, version: config.version }));
  await app.register(authRoutes(deps));
  await app.register(machineRoutes(deps));
  await app.register(versionRoutes(deps));
  await app.register(codeRoutes(deps));
  await app.register(documentRoutes(deps));
  await app.register(publicRoutes(deps));
  await app.register(userRoutes(deps));
  await app.register(logbookRoutes(deps));
  await app.register(auditRoutes(deps));
  await app.register(exportRoutes(deps));
  await app.register(lifecycleRoutes(deps));
  await app.register(ioRoutes(deps));
  await app.register(loopCheckRoutes(deps));
  await app.register(complianceRoutes(deps));
  await app.register(analysisRoutes(deps));
  await app.register(alarmRoutes(deps));

  // Built web app with SPA fallback (deep links like /machines/:id/... and /m/:slug).
  if (config.webDist && fs.existsSync(path.join(config.webDist, 'index.html'))) {
    await app.register(fastifyStatic, { root: config.webDist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'not-found', message: 'No such route' });
      return reply.type('text/html').sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'not-found', message: 'No such route' }));
  }

  return app;
}
