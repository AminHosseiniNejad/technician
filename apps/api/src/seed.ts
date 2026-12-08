/**
 * Demo data for local development and customer demos: one machine per fixture
 * export (Classic before migration, TIA after) plus a public manual.
 * Usage: npm run seed   (uses the same data dir / DATABASE_URL as the API)
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { storeVersion } from './storeVersion.js';
import type { InputFile } from '@technician/parser';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures');

function readFolder(dir: string, base = dir): InputFile[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? readFolder(full, base) : [{ path: path.relative(base, full).split(path.sep).join('/'), data: new Uint8Array(fs.readFileSync(full)) }];
  });
}

const config = loadConfig();
const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: config.dataDir });

const { rows } = await db.query<{ id: string }>("SELECT id FROM machines WHERE name = 'Demo: Conveyor line 1'");
let machineId = rows[0]?.id;
if (!machineId) {
  machineId = randomUUID();
  await db.query('INSERT INTO machines (id, public_slug, name, site, line, serial, description) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
    machineId,
    randomBytes(8).toString('hex').slice(0, 12),
    'Demo: Conveyor line 1',
    'Demo plant',
    'Line 1',
    'DEMO-0001',
    'Synthetic demo machine built from the test fixtures.',
  ]);
}

for (const [tool, label] of [['classic', 'Before migration (S7-300)'], ['tia', 'After migration (S7-1500)']] as const) {
  const dir = path.join(root, tool);
  if (!fs.existsSync(dir)) continue;
  for (const project of fs.readdirSync(dir)) {
    try {
      const id = await storeVersion(db, machineId, readFolder(path.join(dir, project)), `${label}: ${project}`, null);
      console.log(`stored ${tool}/${project} as version ${id}`);
    } catch (e) {
      console.log(`skipped ${tool}/${project}: ${(e as Error).message}`);
    }
  }
}
console.log(`Demo machine id: ${machineId}`);
await db.close();
