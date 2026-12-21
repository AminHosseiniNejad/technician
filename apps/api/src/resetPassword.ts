/**
 * Set a user's password from the command line (stop the API first: the embedded
 * database allows one process at a time).
 * Usage: npm run reset-password -- <username> <new password>
 */
import './legacyEnv.js'; // first: TECHNICIAN_* settings still work as TAGZON_*
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { hashPassword } from './auth.js';

const [username, password] = process.argv.slice(2);
if (!username || !password || password.length < 8) {
  console.error('Usage: npm run reset-password -- <username> <new password (8+ characters)>');
  process.exit(1);
}

const config = loadConfig();
const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: config.dataDir });
const { rows } = await db.query<{ id: string }>('UPDATE users SET password_hash = $1 WHERE lower(username) = lower($2) RETURNING id', [
  await hashPassword(password),
  username,
]);
if (!rows.length) {
  console.error(`No user named "${username}".`);
  await db.close();
  process.exit(1);
}
// Log out every session of that user.
await db.query('DELETE FROM sessions WHERE user_id = $1', [rows[0]!.id]);
console.log(`Password for "${username}" changed.`);
await db.close();
