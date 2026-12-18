import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { oidcConfigFromEnv, type OidcConfig } from './oidc.js';
import { gatewayMtlsFromEnv, type GatewayMtlsConfig } from './gatewayMtls.js';

/** Set by apps/api/build.mjs in the bundled production build; undefined when running from source with tsx. */
declare const __TECHNICIAN_VERSION__: string | undefined;

/** Version of this checkout, from the repo's root package.json (each release tag sets it). */
function repoVersion(): string {
  if (typeof __TECHNICIAN_VERSION__ === 'string') return __TECHNICIAN_VERSION__;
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
  /** Ed25519 public keys (raw 32 bytes, base64) that may sign lifecycle feed bundles. */
  feedKeys: string[];
  version: string;
  /** Single sign-on (OIDC); undefined = local users only. */
  oidc?: OidcConfig;
  /** mTLS listener for gateways; undefined = gateways use the normal port with their token. */
  gatewayMtls?: GatewayMtlsConfig;
  /** v0.12 writing: networks that count as the plant network (CIDR), proxies whose X-Forwarded-For is believed. */
  plantNetworks: string[];
  trustedProxies: string[];
  /** WebAuthn relying party: the host name users see (rpID) and the page origin(s) passkeys are used from. */
  webauthnRpId: string;
  webauthnOrigins: string[];
  /** v0.17: days between a machine deletion request and the deletion for good (TECHNICIAN_DELETION_GRACE_DAYS, 1..365, default 30). */
  deletionGraceDays?: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = path.resolve(env.TECHNICIAN_DATA_DIR ?? '.data');
  const publicBaseUrl = (env.PUBLIC_BASE_URL ?? 'http://localhost:5173').replace(/\/$/, '');
  return {
    port: Number(env.PORT ?? 3001),
    host: env.HOST ?? '127.0.0.1',
    dataDir,
    databaseUrl: env.DATABASE_URL || undefined,
    publicBaseUrl,
    oidc: oidcConfigFromEnv(env, publicBaseUrl),
    gatewayMtls: gatewayMtlsFromEnv(env, env.HOST ?? '127.0.0.1'),
    adminUsername: env.ADMIN_USERNAME ?? 'admin',
    adminPassword: env.ADMIN_PASSWORD || undefined,
    cookieSecure: env.COOKIE_SECURE === 'true',
    sessionHours: Number(env.SESSION_HOURS ?? 12),
    webDist: env.WEB_DIST ? path.resolve(env.WEB_DIST) : undefined,
    maxUploadMb: Number(env.MAX_UPLOAD_MB ?? 200),
    feedKeys: parseFeedKeys(env.TECHNICIAN_FEED_KEYS),
    version: env.TECHNICIAN_VERSION ?? repoVersion(),
    // default: only this computer is "plant" (development); a real installation lists its plant subnets
    plantNetworks: list(env.TECHNICIAN_PLANT_NETWORKS ?? '127.0.0.0/8,::1/128'),
    trustedProxies: list(env.TECHNICIAN_TRUSTED_PROXIES ?? ''),
    webauthnRpId: env.TECHNICIAN_WEBAUTHN_RP_ID ?? new URL(publicBaseUrl).hostname,
    webauthnOrigins: list(env.TECHNICIAN_WEBAUTHN_ORIGINS ?? publicBaseUrl).map((o) => o.replace(/\/$/, '')),
    deletionGraceDays: Math.min(365, Math.max(1, Math.round(Number(env.TECHNICIAN_DELETION_GRACE_DAYS ?? 30)) || 30)),
  };
}

const list = (raw: string) => raw.split(',').map((x) => x.trim()).filter(Boolean);

/** TECHNICIAN_FEED_KEYS: comma-separated base64 raw 32-byte Ed25519 public keys. A malformed key stops the start. */
export function parseFeedKeys(raw: string | undefined): string[] {
  const keys = (raw ?? '').split(',').map((k) => k.trim()).filter(Boolean);
  for (const k of keys) {
    if (Buffer.from(k, 'base64').length !== 32) throw new Error(`TECHNICIAN_FEED_KEYS: "${k}" is not a base64 32-byte Ed25519 public key`);
  }
  return keys;
}
