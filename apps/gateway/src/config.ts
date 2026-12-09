/**
 * Gateway configuration: a JSON file (path in GATEWAY_CONFIG) and/or environment variables.
 * Env wins over the file. The OPC UA password lives only here, never in the API.
 *
 *   apiUrl          GATEWAY_API_URL        https://technician.example.com
 *   gatewayId       GATEWAY_ID
 *   gatewayToken    GATEWAY_TOKEN          (shown once when the admin creates the online connection)
 *   opcuaPassword   GATEWAY_OPCUA_PASSWORD
 *   dataDir         GATEWAY_DATA_DIR       local buffer + client certificate (default apps/gateway/.data)
 *   port            GATEWAY_PORT           local status UI on 127.0.0.1 (default 8088, 0 = random)
 *   localStopFile   GATEWAY_STOP_FILE      default <dataDir>/STOP
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface GatewayConfig {
  apiUrl: string;
  gatewayId: string;
  gatewayToken: string;
  opcuaPassword: string;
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
}

const here = dirname(fileURLToPath(import.meta.url));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  let file: Partial<GatewayConfig> = {};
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
    dataDir,
    port: Number(env.GATEWAY_PORT ?? file.port ?? 8088),
    localStopFile: resolve(env.GATEWAY_STOP_FILE ?? file.localStopFile ?? join(dataDir, 'STOP')),
    pkiDir: env.GATEWAY_PKI_DIR ?? file.pkiDir,
    syncIntervalMs: file.syncIntervalMs,
    maxBackoffMs: file.maxBackoffMs,
    bufferMaxBytes: file.bufferMaxBytes,
    bufferMaxAgeMs: file.bufferMaxAgeMs,
  };
  if (!cfg.gatewayId || !cfg.gatewayToken) throw new Error('gatewayId and gatewayToken are required (GATEWAY_ID / GATEWAY_TOKEN or GATEWAY_CONFIG)');
  return cfg;
}
