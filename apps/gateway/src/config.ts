/**
 * Gateway configuration: a JSON file (path in GATEWAY_CONFIG) and/or environment variables.
 * Env wins over the file. The OPC UA password lives only here, never in the API.
 *
 *   apiUrl          GATEWAY_API_URL        https://tagzon.example.com
 *   gatewayId       GATEWAY_ID
 *   gatewayToken    GATEWAY_TOKEN          (shown once when the admin creates the online connection)
 *   opcuaPassword   GATEWAY_OPCUA_PASSWORD
 *   plcPassword     GATEWAY_PLC_PASSWORD   Web API user's password (v0.8); falls back to opcuaPassword. S7comm has no login.
 *   dataDir         GATEWAY_DATA_DIR       local buffer + client certificate (default apps/gateway/.data)
 *   port            GATEWAY_PORT           local status UI on 127.0.0.1 (default 8088, 0 = random)
 *   localStopFile   GATEWAY_STOP_FILE      default <dataDir>/STOP
 *   tlsCert/tlsKey  GATEWAY_TLS_CERT/KEY   client certificate for the mTLS uplink (v0.9; see uplink.ts)
 *   tlsCa           GATEWAY_TLS_CA         CA of the API's server certificate for the mTLS uplink
 *   proxy/noProxy   GATEWAY_PROXY / GATEWAY_NO_PROXY   HTTP proxy for the traffic to Tagzon (v0.22; also
 *                   <dataDir>/proxy.json and HTTPS_PROXY / NO_PROXY; see proxy.ts). Never used for the PLC.
 *   write.*         GATEWAY_WRITE_ENABLED=yes, GATEWAY_WRITE_USER, GATEWAY_WRITE_PASSWORD, GATEWAY_WRITE_KEYS (v0.12):
 *                   plant-side consent to write approved values (off unless set here), a separate PLC user with
 *                   write rights, and an optional local allow-list of keys (comma-separated tag:/db: keys)
 *                   v0.17: GATEWAY_WRITE_WEBAPI_USER / _PASSWORD: the Web API user with write_value for writing over
 *                   the Web API (default: GATEWAY_WRITE_USER / _PASSWORD)
 *
 * v0.13: without GATEWAY_ID / GATEWAY_TOKEN the gateway starts in first-run mode: the local page pairs it with a
 * code from Tagzon and keeps what it needs in <dataDir>/gateway.json (setup.ts). Env and GATEWAY_CONFIG win.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WriterConfig } from './opcua/writer.js';
import { readProxyFile, resolveProxy, type ProxySettings } from './proxy.js';
import { readSetup, type SavedSetup } from './setup.js';

export interface GatewayConfig {
  apiUrl: string;
  gatewayId: string;
  gatewayToken: string;
  opcuaPassword: string;
  /** Web API password (falls back to opcuaPassword). */
  plcPassword?: string;
  dataDir: string;
  port: number;
  localStopFile: string;
  /** OPC UA client certificate store (default <dataDir>/pki). */
  pkiDir?: string;
  /** Sync period (default 1000 ms). */
  syncIntervalMs?: number;
  /** Max backoff after network errors (default 30 s). */
  maxBackoffMs?: number;
  /** Buffer caps (default 500 MB / 7 days). */
  bufferMaxBytes?: number;
  bufferMaxAgeMs?: number;
  /** mTLS uplink (PEM file paths). */
  tlsCert?: string;
  tlsKey?: string;
  tlsCa?: string;
  /** v0.22: HTTP proxy for the traffic to Tagzon (resolved by loadConfig; file form: proxy / noProxy strings). */
  proxy?: ProxySettings;
  /** v0.12: writing approved values (off unless switched on here, on the gateway PC). */
  write?: WriterConfig;
  /** v0.13: where the gateway id and token come from: settings (env / file), the first-run page, or nowhere yet. */
  source?: 'settings' | 'setup' | 'none';
}

/** The config the first-run page's saved setup gives, on top of the base config (dataDir, port, TLS ...). */
export function withSetup(base: GatewayConfig, s: SavedSetup): GatewayConfig {
  return {
    ...base,
    apiUrl: s.apiUrl,
    gatewayId: s.gatewayId,
    gatewayToken: s.gatewayToken,
    opcuaPassword: s.opcuaPassword ?? '',
    plcPassword: s.plcPassword,
    write: s.write ?? { enabled: false, keys: [] },
    source: 'setup',
  };
}

const here = dirname(fileURLToPath(import.meta.url));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  let file: Partial<Omit<GatewayConfig, 'proxy'>> & { proxy?: string; noProxy?: string } = {};
  if (env.GATEWAY_CONFIG) {
    if (!existsSync(env.GATEWAY_CONFIG)) throw new Error(`GATEWAY_CONFIG file not found: ${env.GATEWAY_CONFIG}`);
    file = JSON.parse(readFileSync(env.GATEWAY_CONFIG, 'utf8'));
  }
  const dataDir = resolve(env.GATEWAY_DATA_DIR ?? file.dataDir ?? join(here, '../.data'));
  const cfg: GatewayConfig = {
    apiUrl: (env.GATEWAY_API_URL ?? file.apiUrl ?? 'http://localhost:3000').replace(/\/+$/, ''),
    gatewayId: env.GATEWAY_ID ?? file.gatewayId ?? '',
    gatewayToken: env.GATEWAY_TOKEN ?? file.gatewayToken ?? '',
    opcuaPassword: env.GATEWAY_OPCUA_PASSWORD ?? file.opcuaPassword ?? '',
    plcPassword: env.GATEWAY_PLC_PASSWORD ?? file.plcPassword,
    dataDir,
    port: Number(env.GATEWAY_PORT ?? file.port ?? 8088),
    localStopFile: resolve(env.GATEWAY_STOP_FILE ?? file.localStopFile ?? join(dataDir, 'STOP')),
    pkiDir: env.GATEWAY_PKI_DIR ?? file.pkiDir,
    syncIntervalMs: file.syncIntervalMs,
    maxBackoffMs: file.maxBackoffMs,
    bufferMaxBytes: file.bufferMaxBytes,
    bufferMaxAgeMs: file.bufferMaxAgeMs,
    tlsCert: env.GATEWAY_TLS_CERT ?? file.tlsCert,
    tlsKey: env.GATEWAY_TLS_KEY ?? file.tlsKey,
    tlsCa: env.GATEWAY_TLS_CA ?? file.tlsCa,
    proxy: resolveProxy(env, { proxy: file.proxy, noProxy: file.noProxy }, readProxyFile(dataDir)),
    write: {
      enabled: (env.GATEWAY_WRITE_ENABLED ?? (file.write?.enabled ? 'yes' : '')).toLowerCase() === 'yes',
      username: env.GATEWAY_WRITE_USER ?? file.write?.username,
      password: env.GATEWAY_WRITE_PASSWORD ?? file.write?.password,
      webapiUsername: env.GATEWAY_WRITE_WEBAPI_USER ?? file.write?.webapiUsername,
      webapiPassword: env.GATEWAY_WRITE_WEBAPI_PASSWORD ?? file.write?.webapiPassword,
      keys: (env.GATEWAY_WRITE_KEYS ?? (file.write?.keys ?? []).join(',')).split(',').map((k) => k.trim()).filter(Boolean),
    },
  };
  if (cfg.gatewayId || cfg.gatewayToken) {
    if (!cfg.gatewayId || !cfg.gatewayToken) throw new Error('GATEWAY_ID and GATEWAY_TOKEN go together (or leave both out and pair on the local page)');
    cfg.source = 'settings';
  } else {
    // first run, or set up on the local page before
    const saved = readSetup(dataDir);
    if (saved?.configured) {
      const explicitWrite = env.GATEWAY_WRITE_ENABLED !== undefined || file.write !== undefined;
      const merged = withSetup(cfg, saved);
      return explicitWrite ? { ...merged, write: cfg.write } : merged;
    }
    cfg.source = 'none';
    return cfg;
  }
  if (/[<>]/.test(cfg.gatewayId + cfg.gatewayToken)) {
    throw new Error('GATEWAY_ID / GATEWAY_TOKEN still contain the <id> / <token> placeholders: paste the values `npm run seed` (or Online -> Settings) printed');
  }
  return cfg;
}
