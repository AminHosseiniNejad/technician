/**
 * npm start -w @tagzon/gateway
 * Config: GATEWAY_CONFIG (JSON file) and/or GATEWAY_* env, see config.ts. Without GATEWAY_ID / GATEWAY_TOKEN:
 * first-run mode, set up on the local page http://127.0.0.1:8088/ with a pairing code from Tagzon (v0.13).
 */
import { existsSync } from 'node:fs';
import { loadConfig, withSetup, type GatewayConfig } from './config.js';
import { Gateway, GATEWAY_VERSION } from './gateway.js';
import { SetupController } from './setup.js';
import { startStatusUi } from './statusUi.js';
import { describeProxy } from './proxy.js';
import { makeUplink } from './uplink.js';

const base = loadConfig();
let gw: Gateway | undefined;

function run(cfg: GatewayConfig) {
  gw = new Gateway(cfg);
  gw.start();
  console.log(`  API          ${cfg.apiUrl} as ${cfg.gatewayId}`);
  console.log(
    `  writer       ${cfg.write?.enabled ? `ON for approved OPC UA writes (PLC user ${cfg.write.username ?? 'MISSING'}${cfg.write.keys.length ? `, ${cfg.write.keys.length} local keys` : ''})` : 'off (every write is refused)'}`,
  );
}

const setup = new SetupController(
  base.dataDir,
  base.source === 'settings',
  GATEWAY_VERSION,
  async (s) => {
    await gw?.stop();
    gw = undefined;
    console.log(`Set up on the local page: ${s.protocol} ${s.endpointUrl}`);
    run(withSetup(base, s));
  },
  () => existsSync(base.localStopFile),
  // pairing goes the same way as the sync: through the proxy if one is set, with the configured CA
  makeUplink({ tlsCa: base.tlsCa, proxy: base.proxy }),
  base.proxy?.url
    ? ''
    : '. If this network reaches the internet only through a proxy, set it: GATEWAY_PROXY, or the installer (see README)',
);
const ui = await startStatusUi(() => gw, base.port, setup);

console.log(`LogiPulse gateway ${GATEWAY_VERSION} (reads OPC UA, S7-1500 Web API, S7comm; protocol set in LogiPulse)`);
console.log(`  data         ${base.dataDir}`);
console.log(`  proxy        ${describeProxy(base.proxy ?? {})}${base.proxy?.url ? ' (traffic to LogiPulse only; never the PLC)' : ''}`);
console.log(`  status page  http://127.0.0.1:${ui.port}/`);
console.log(`  stop file    ${base.localStopFile}${existsSync(base.localStopFile) ? ' (PRESENT: sending stopped)' : ''}`);
// v0.14: the launcher downloaded from Tagzon (Online -> Start gateway) passes its one-time pairing code here
const pairing = process.env.GATEWAY_PAIRING?.trim();
// A fresh code replaces a pairing saved on an earlier run (the machine may have been removed and added again, which
// makes the old gateway token invalid). A code that was already used leaves the saved pairing as it is.
let repaired = false;
if (pairing && base.source !== 'settings') {
  try {
    let s = await setup.pair(pairing, undefined, { fromLauncher: true });
    repaired = true;
    console.log(`  paired       with ${s.apiUrl} as ${s.gatewayId} (${s.protocol} ${s.endpointUrl})`);
    // the same connection paired again keeps the passwords typed before: start right away
    const kept = (s.protocol === 'webapi' && s.hasPlcPassword) || (s.protocol === 'opcua' && s.hasOpcuaPassword);
    if (s.mode === 'needs-passwords' && kept) s = await setup.finish({});
    if (s.mode === 'needs-passwords') console.log(`  NEXT: enter the PLC password on http://127.0.0.1:${ui.port}/`);
  } catch (e) {
    const saved = setup.state().mode === 'ready';
    console.log(`  pairing code not used: ${(e as Error).message}${saved ? ' (starting with the pairing saved on this PC)' : ''}`);
  }
}
// base.source 'setup' = paired and configured on an earlier run; 'none' = not yet (pair() above may have started an
// S7comm gateway itself, the other protocols start once the passwords are saved on the page)
if (base.source === 'none' && setup.state().mode === 'unpaired') {
  console.log('');
  console.log(`  FIRST RUN: open http://127.0.0.1:${ui.port}/ on this PC and paste the pairing code from LogiPulse`);
  console.log('             (Online -> Settings -> Pair a gateway).');
}
if (base.source === 'settings' || (base.source === 'setup' && !repaired)) run(base);

const shutdown = async () => {
  await gw?.stop();
  await ui.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
