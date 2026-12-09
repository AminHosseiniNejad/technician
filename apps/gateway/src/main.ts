/**
 * npm start -w @technician/gateway
 * Config: GATEWAY_CONFIG (JSON file) and/or GATEWAY_* env, see config.ts.
 */
import { loadConfig } from './config.js';
import { Gateway, GATEWAY_VERSION } from './gateway.js';
import { startStatusUi } from './statusUi.js';

const cfg = loadConfig();
const gw = new Gateway(cfg);
const ui = await startStatusUi(gw, cfg.port);
gw.start();

console.log(`Technician gateway ${GATEWAY_VERSION} (read-only OPC UA)`);
console.log(`  API          ${cfg.apiUrl} as ${cfg.gatewayId}`);
console.log(`  data         ${cfg.dataDir}`);
console.log(`  status page  http://127.0.0.1:${ui.port}/`);
console.log(`  stop file    ${cfg.localStopFile}${gw.isStoppedLocally() ? ' (PRESENT: sending stopped)' : ''}`);

const shutdown = async () => {
  await gw.stop();
  await ui.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
