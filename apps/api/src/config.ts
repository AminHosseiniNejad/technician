import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Version of this checkout, from the repo's root package.json (each release tag sets it). */
function repoVersion(): string {
  try {
    const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../package.json');
    return (JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: string }).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export interface Config {
  port: number;
  host: string;
  /** Folder for the embedded database and the document/file store. */
  dataDir: string;
  /** postgres://... to use a Postgres server; empty = embedded PGlite in dataDir/pg. */
  databaseUrl?: string;
  /** Base URL printed in QR labels, e.g. https://technician.plant.local */
  publicBaseUrl: string;
  /** First admin, created on start when the users table is empty. */
  adminUsername: string;
  adminPassword?: string;
  cookieSecure: boolean;
  sessionHours: number;
  /** Built web app to serve (apps/web/dist); empty = API only. */
  webDist?: string;
  maxUploadMb: number;
  version: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = path.resolve(env.TECHNICIAN_DATA_DIR ?? '.data');
  return {
    port: Number(env.PORT ?? 3001),
    host: env.HOST ?? '127.0.0.1',
    dataDir,
    databaseUrl: env.DATABASE_URL || undefined,
    publicBaseUrl: (env.PUBLIC_BASE_URL ?? 'http://localhost:5173').replace(/\/$/, ''),
    adminUsername: env.ADMIN_USERNAME ?? 'admin',
    adminPassword: env.ADMIN_PASSWORD || undefined,
    cookieSecure: env.COOKIE_SECURE === 'true',
    sessionHours: Number(env.SESSION_HOURS ?? 12),
    webDist: env.WEB_DIST ? path.resolve(env.WEB_DIST) : undefined,
    maxUploadMb: Number(env.MAX_UPLOAD_MB ?? 200),
    version: env.TECHNICIAN_VERSION ?? repoVersion(),
  };
}
