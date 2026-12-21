import './legacyEnv.js'; // first: TECHNICIAN_* settings still work as TAGZON_*
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { buildApp } from './app.js';
import { ensureFirstAdmin } from './firstAdmin.js';
import { scannerFromEnv } from './malwareScan.js';
import { aiConfigFromEnv } from './assistant/provider.js';
import { startGatewayMtls } from './gatewayMtls.js';

const config = loadConfig();
const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: config.dataDir });

await ensureFirstAdmin(db, config);

const scanner = scannerFromEnv();
const app = await buildApp(config, db, { scanner });
await app.listen({ port: config.port, host: config.host });
app.log.info(`malware scan of uploads: ${scanner.description}`);
{
  const ai = aiConfigFromEnv();
  app.log.info(ai ? `AI assistant provider: ${ai.provider} ${ai.model} (an admin must still switch it on)` : 'AI assistant: no provider configured (off)');
}
const mtls = config.gatewayMtls ? await startGatewayMtls(app, config.gatewayMtls) : undefined;
if (mtls) app.log.info(`gateway mTLS uplink on port ${mtls.port}${config.gatewayMtls!.required ? ' (required)' : ''}`);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await mtls?.close();
    await app.close();
    await db.close();
    process.exit(0);
  });
}
