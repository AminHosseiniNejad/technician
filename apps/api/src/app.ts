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
import { onlineRoutes } from './routes/online.js';
import { programSyncRoutes } from './routes/programSync.js';
import { hmiRoutes } from './routes/hmi.js';
import { brandingRoutes } from './routes/branding.js';
import { assistantRoutes } from './routes/assistant.js';
import { writeRoutes } from './routes/write.js';
import { annexRoutes } from './routes/annex.js';
import { documentDraftRoutes } from './routes/documentDrafts.js';
import { automationRoutes } from './routes/automations.js';
import { aiUsageRoutes } from './routes/aiUsage.js';
import { consoleFromEnv, type ConsoleSource } from './assistant/consoleUsage.js';
import { aiConfigFromEnv, providerFromConfig, type AssistantProvider } from './assistant/provider.js';
import { OnlineHub } from './online/hub.js';
import { scannerFromEnv, type MalwareScanner } from './malwareScan.js';
import { registerScope } from './scope.js';
import { applyRetention } from './online/service.js';
import { AlarmServer } from './alarmTree/server.js';
import { Archiver } from './archiver/archiver.js';
import { alarmTreeRoutes } from './routes/alarmTree.js';
import { archiverRoutes } from './routes/archiver.js';
import { machineLifecycleRoutes } from './routes/machineLifecycle.js';
import { alarmNotifyRoutes } from './routes/alarmNotify.js';
import { AlarmNotifier } from './alarmNotify/notifier.js';
import { createSenders, notifyConfigFromEnv, type Senders } from './alarmNotify/senders.js';
import { purgeDueMachines, registerRetiredGuard } from './machineLifecycle.js';
import { Licensing, registerLicenceGuard, type LicensingMode } from './licence/licensing.js';
import { licenceRoutes } from './routes/licence.js';

export interface AppDeps {
  config: Config;
  db: Db;
  files: FileStore;
  versions: VersionCache;
  /** Logbook "changed since" block diffs, cached per version pair. */
  changed: ChangedSince;
  /** R2: alarm analysis results per dataset (decompressed, small LRU). */
  alarmResults: AlarmResults;
  /** R3: live values, view interest and gateway sync state (in memory). */
  hub: OnlineHub;
  /** Outbound HTTP (identity provider, AI provider); tests replace it. */
  fetchImpl?: typeof fetch;
  /** R4: the AI provider, if one is configured (off by default). */
  assistant?: AssistantProvider;
  /** v0.15: the Console's usage and cost figures, when an Admin API key is set on the server (off by default). */
  aiConsole?: ConsoleSource;
  /** v0.16: alarm tree evaluation (in memory, persisted on every state change). */
  alarmServer: AlarmServer;
  /** v0.16: archive policies, archived values and rollups. */
  archiver: Archiver;
  /** v0.17: major alarms by email / SMS. */
  notifier: AlarmNotifier;
  /** v0.18: what the installed licence allows. */
  licensing: Licensing;
}

/** Routes reachable without a login. Everything else under /api needs a session. */
const OPEN_ROUTES = [/^\/api\/health$/, /^\/api\/gateway\/sync$/, /^\/api\/gateway\/pair$/, /^\/api\/auth\/login$/, /^\/api\/public\//, /^\/api\/assistant\/hooks\/[^/]+$/];
/** v0.6: the only route that accepts an upload token (Bearer) instead of a session; the route checks the token. */
const UPLOAD_TOKEN_ROUTE = /^\/api\/machines\/[^/]+\/versions$/;

export async function buildApp(config: Config, db: Db, opts: { logger?: boolean; scanner?: MalwareScanner; fetchImpl?: typeof fetch; assistant?: AssistantProvider | null; aiConsole?: ConsoleSource | null; notifySenders?: Senders; notifyBatchMs?: number; licensing?: LicensingMode; licenceKeys?: string[] } = {}): Promise<FastifyInstance> {
  const scanner = opts.scanner ?? scannerFromEnv();
  const app = Fastify({ logger: opts.logger ?? true, bodyLimit: 1024 * 1024, trustProxy: true });
  // the live config object (tests switch settings such as the mTLS requirement on a running app)
  app.decorate('tagzonConfig', config);
  const versions = new VersionCache(db);
  const hub = new OnlineHub();
  const deps: AppDeps = { config, db, files: new FileStore(path.join(config.dataDir, 'files'), scanner), versions, changed: new ChangedSince(versions), alarmResults: new AlarmResults(db), hub, fetchImpl: opts.fetchImpl, assistant: opts.assistant === null ? undefined : (opts.assistant ?? providerFromConfig(aiConfigFromEnv())), aiConsole: opts.aiConsole === null ? undefined : (opts.aiConsole ?? consoleFromEnv()), alarmServer: new AlarmServer(db, hub, versions), archiver: new Archiver(db), notifier: undefined as unknown as AlarmNotifier, licensing: new Licensing(db, opts.licensing ?? 'enforce', opts.licenceKeys) };
  // v0.18 licence: enforced unless the code that builds the app says otherwise (tests); never from configuration
  await deps.licensing.load();
  // v0.17 alarm notifications: senders from .env (tests pass their own), fed by the alarm server's log
  deps.notifier = new AlarmNotifier(db, opts.notifySenders ?? createSenders(notifyConfigFromEnv(), opts.fetchImpl ?? fetch), {
    publicBaseUrl: config.publicBaseUrl,
    batchMs: opts.notifyBatchMs,
  });
  deps.alarmServer.onLogs = (machineId, logs) => deps.notifier.onLogs(machineId, logs);

  await app.register(cookie);
  await app.register(multipart, {
    preservePath: true,
    limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 5000, fields: 20 },
  });

  app.addHook('onRequest', async (req) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) req.user = await userForToken(db, token);
    const url = req.url.split('?')[0]!;
    const uploadToken = req.method === 'POST' && UPLOAD_TOKEN_ROUTE.test(url) && /^Bearer\s/i.test(req.headers.authorization ?? '');
    if (url.startsWith('/api/') && !req.user && !uploadToken && !OPEN_ROUTES.some((r) => r.test(url))) {
      throw new HttpError(401, 'unauthorized', 'Login required');
    }
  });

  registerScope(app, db);
  // v0.17: retired machines are read-only
  registerRetiredGuard(app, db);
  // v0.18: what the licence does not allow is refused (403 'licence')
  registerLicenceGuard(app, db, deps.licensing);

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    if (req.url.startsWith('/api/') && !reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ ...err.extra, error: err.code, message: (err as Error).message });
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
  await app.register(onlineRoutes(deps));
  await app.register(programSyncRoutes(deps));
  await app.register(hmiRoutes(deps));
  await app.register(brandingRoutes(deps));
  await app.register(assistantRoutes(deps));
  await app.register(annexRoutes(deps));
  await app.register(documentDraftRoutes(deps));
  await app.register(automationRoutes(deps));
  await app.register(aiUsageRoutes(deps));
  await app.register(writeRoutes(deps));
  await app.register(alarmTreeRoutes(deps));
  await app.register(archiverRoutes(deps));
  await app.register(machineLifecycleRoutes(deps));
  await app.register(alarmNotifyRoutes(deps));
  await app.register(licenceRoutes(deps));

  // R3 raw sample retention: on start and every hour.
  const retention = () => applyRetention(db).then((n) => n && app.log.info({ deleted: n }, 'sample retention')).catch(() => undefined);
  const retentionTimer = setInterval(retention, 3600_000);
  retentionTimer.unref();
  app.addHook('onClose', async () => clearInterval(retentionTimer));
  void retention();

  // v0.16: alarm tree sweep (every 2 s) and archive rollups / retention (on start and every hour)
  app.decorate('tagzonServices', { alarmServer: deps.alarmServer, archiver: deps.archiver, notifier: deps.notifier });
  deps.alarmServer.start();
  deps.archiver.start((msg, n) => n && app.log.info({ rows: n }, msg));
  app.addHook('onClose', async () => {
    deps.alarmServer.stop();
    deps.archiver.stop();
    deps.notifier.stop();
  });

  // v0.17: machines whose deletion grace period has run out are deleted for good (on start and every hour)
  const purge = () =>
    purgeDueMachines(db, deps.files, Date.now(), (id) => {
      deps.alarmServer.invalidate(id);
      deps.archiver.invalidate(id);
      deps.licensing.invalidate();
    })
      .then((ids) => ids.length && app.log.info({ machines: ids }, 'machine deletion'))
      .catch((err) => app.log.error({ err }, 'machine deletion failed'));
  const purgeTimer = setInterval(purge, 3600_000);
  purgeTimer.unref();
  app.addHook('onClose', async () => clearInterval(purgeTimer));
  void purge();

  // v0.18: the licence clock (a clock set back does not revive an expired licence)
  const licenceTimer = setInterval(() => void deps.licensing.touch().catch(() => undefined), 3600_000);
  licenceTimer.unref();
  app.addHook('onClose', async () => clearInterval(licenceTimer));
  void deps.licensing.touch().catch(() => undefined);

  // Built web app with SPA fallback (deep links like /machines/:id/... and /m/:slug).
  if (config.webDist && fs.existsSync(path.join(config.webDist, 'index.html'))) {
    // wildcard: files are looked up on disk per request, so a rebuilt web app is served without a restart.
    await app.register(fastifyStatic, { root: config.webDist, wildcard: true });
    app.setNotFoundHandler((req, reply) => {
      const pathname = req.url.split('?')[0]!;
      if (pathname.startsWith('/api/')) {
        reply.status(404).send({ error: 'not-found', message: 'No such route' });
        return;
      }
      // A missing file (script, style, image) is a 404, never the app page: serving HTML for a missing
      // module script leaves the browser with a blank page and no clear error.
      if (pathname.startsWith('/assets/') || /\.[a-z0-9]{1,8}$/i.test(pathname)) {
        reply.status(404).type('text/plain').send('Not found');
        return;
      }
      reply.type('text/html').sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'not-found', message: 'No such route' }));
  }

  return app;
}
