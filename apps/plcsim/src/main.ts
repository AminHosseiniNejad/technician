/**
 * npm start -w @technician/plcsim
 * Env: PLCSIM_PORT (4840), PLCSIM_PASSWORD (demo-readonly), PLCSIM_WRITABLE (comma list, e.g. Motor_Run),
 *      PLCSIM_MAX_ITEMS (max monitored items per subscription), PLCSIM_SEED (1), PLCSIM_PKI (apps/plcsim/.pki),
 *      PLCSIM_CHECKSUM_CHANGE_AFTER_S (change "Technician_Checksum"."Standard" once after N seconds: drift check demo),
 *      PLCSIM_WEBAPI_PORT (8443; "off" = no Web API), PLCSIM_S7_PORT (10102; "off" = no S7comm),
 *      v0.14: PLCSIM_WRITE_PASSWORD + PLCSIM_WRITE_KEYS (comma list of xref keys, e.g. db:Plant_Data.Conveyor.SpeedSetpoint)
 *      add the OPC UA write user "technician-rw" for testing the write service; type "e" + Enter to turn the
 *      simulated key switch ("Technician_Write".Enable) on or off.
 */
import { createInterface } from 'node:readline';
import { startPlcSim, WRITE_ENABLE_KEY } from './server.js';

const env = process.env;
const writeKeys = (env.PLCSIM_WRITE_KEYS ?? '').split(',').map((k) => k.trim()).filter(Boolean);
const sim = await startPlcSim({
  ...(env.PLCSIM_WRITE_PASSWORD ? { writeUser: { password: env.PLCSIM_WRITE_PASSWORD, keys: writeKeys } } : {}),
  port: Number(env.PLCSIM_PORT ?? env.PORT ?? 4840),
  password: env.PLCSIM_PASSWORD ?? 'demo-readonly',
  writable: (env.PLCSIM_WRITABLE ?? '').split(','),
  maxItems: env.PLCSIM_MAX_ITEMS ? Number(env.PLCSIM_MAX_ITEMS) : undefined,
  seed: env.PLCSIM_SEED ? Number(env.PLCSIM_SEED) : undefined,
  pkiDir: env.PLCSIM_PKI || undefined,
  checksumChangeAfterS: env.PLCSIM_CHECKSUM_CHANGE_AFTER_S ? Number(env.PLCSIM_CHECKSUM_CHANGE_AFTER_S) : undefined,
  webApiPort: env.PLCSIM_WEBAPI_PORT === 'off' ? undefined : Number(env.PLCSIM_WEBAPI_PORT ?? 8443),
  s7Port: env.PLCSIM_S7_PORT === 'off' ? undefined : Number(env.PLCSIM_S7_PORT ?? 10102),
});

console.log('Technician plcsim (S7-1500 shaped OPC UA simulator, development only)');
console.log(`  endpoint     ${sim.endpointUrl}`);
console.log('  security     sessions only over SignAndEncrypt (Basic256Sha256, Aes128_Sha256_RsaOaep); anonymous refused');
console.log('               (an unsecured channel is accepted for GetEndpoints / certificate discovery only)');
console.log(`  namespace    ns=3 http://www.siemens.com/simatic-s7-opcua`);
console.log(`  user         ${sim.user} (password from PLCSIM_PASSWORD)`);
console.log(`  certificate  SHA-1 ${sim.thumbprint}`);
console.log(`               ${sim.subject}, valid to ${sim.notAfter}`);
console.log(`  nodes        ${sim.variables.length} variables, e.g. ns=3;s="Motor_Run", ns=3;s="Plant_Data"."Conveyor"."Running"`);
console.log(`  checksum     standard ${sim.checksum().standard}, safety ${sim.checksum().safety} ("Technician_Checksum")`);
if (env.PLCSIM_CHECKSUM_CHANGE_AFTER_S) console.log(`               standard changes after ${env.PLCSIM_CHECKSUM_CHANGE_AFTER_S} s (simulated download)`);
if (sim.webApi) console.log(`  web api      ${sim.webApi.url} (same certificate and user; protocol "S7-1500 Web API")`);
if (sim.s7) console.log(`  s7comm       ${sim.s7.url} (protocol "S7comm (PUT/GET)"; I/Q/M tags and standard-access DBs)`);
if (env.PLCSIM_WRITABLE) console.log(`  writable     ${env.PLCSIM_WRITABLE} (for testing the gateway warning)`);
if (sim.writeUser) {
  console.log(`  write user   ${sim.writeUser} (password from PLCSIM_WRITE_PASSWORD) may write: ${writeKeys.join(', ') || '(no keys: set PLCSIM_WRITE_KEYS)'}`);
  console.log('  key switch   "Technician_Write".Enable is OFF. Type e + Enter to switch it on or off.');
  createInterface({ input: process.stdin }).on('line', (line) => {
    if (line.trim().toLowerCase() !== 'e') return;
    const on = sim.value(WRITE_ENABLE_KEY) !== true;
    sim.set(WRITE_ENABLE_KEY, on);
    console.log(`  key switch   "Technician_Write".Enable is ${on ? 'ON: approved writes may be executed' : 'OFF'}`);
  });
}

const shutdown = async () => {
  await sim.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
