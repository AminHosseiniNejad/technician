/**
 * npm start -w @technician/plcsim
 * Env: PLCSIM_PORT (4840), PLCSIM_PASSWORD (demo-readonly), PLCSIM_WRITABLE (comma list, e.g. Motor_Run),
 *      PLCSIM_MAX_ITEMS (max monitored items per subscription), PLCSIM_SEED (1), PLCSIM_PKI (apps/plcsim/.pki)
 */
import { startPlcSim } from './server.js';

const env = process.env;
const sim = await startPlcSim({
  port: Number(env.PLCSIM_PORT ?? env.PORT ?? 4840),
  password: env.PLCSIM_PASSWORD ?? 'demo-readonly',
  writable: (env.PLCSIM_WRITABLE ?? '').split(','),
  maxItems: env.PLCSIM_MAX_ITEMS ? Number(env.PLCSIM_MAX_ITEMS) : undefined,
  seed: env.PLCSIM_SEED ? Number(env.PLCSIM_SEED) : undefined,
  pkiDir: env.PLCSIM_PKI || undefined,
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
if (env.PLCSIM_WRITABLE) console.log(`  writable     ${env.PLCSIM_WRITABLE} (for testing the gateway warning)`);

const shutdown = async () => {
  await sim.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
