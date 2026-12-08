import { randomBytes } from 'node:crypto';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { createUser } from './auth.js';

/**
 * First start: create the admin user if there are no users yet.
 * Without ADMIN_PASSWORD a random password is printed once.
 */
export async function ensureFirstAdmin(db: Db, config: Config): Promise<void> {
  const { rows } = await db.query<{ n: string }>('SELECT count(*) AS n FROM users');
  if (Number(rows[0]!.n) > 0) return;
  const password = config.adminPassword ?? randomBytes(9).toString('base64url');
  await createUser(db, { username: config.adminUsername, displayName: 'Administrator', role: 'admin', password });
  if (!config.adminPassword) console.log(`\nFirst start: created user "${config.adminUsername}" with password: ${password}\nChange it before handing over.\n`);
}
