import { randomBytes } from 'node:crypto';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { buildApp } from './app.js';
import { createUser } from './auth.js';

const config = loadConfig();
const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: config.dataDir });

// First start: create the admin user. Without ADMIN_PASSWORD a random one is printed once.
const { rows } = await db.query<{ n: string }>('SELECT count(*) AS n FROM users');
if (Number(rows[0]!.n) === 0) {
  const password = config.adminPassword ?? randomBytes(9).toString('base64url');
  await createUser(db, { username: config.adminUsername, displayName: 'Administrator', role: 'admin', password });
  if (!config.adminPassword) console.log(`\nFirst start: created user "${config.adminUsername}" with password: ${password}\nChange it before handing over.\n`);
}

const app = await buildApp(config, db);
await app.listen({ port: config.port, host: config.host });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
}
