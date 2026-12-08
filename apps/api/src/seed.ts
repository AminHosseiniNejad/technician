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
import { saveEntry } from './logbook.js';
import { ensureFirstAdmin } from './firstAdmin.js';
import type { InputFile } from '@technician/parser';
import type { ProgramModel } from '@technician/program-model';
import type { EntryInput } from '@technician/api-contract';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures');

function readFolder(dir: string, base = dir): InputFile[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? readFolder(full, base) : [{ path: path.relative(base, full).split(path.sep).join('/'), data: new Uint8Array(fs.readFileSync(full)) }];
  });
}

/**
 * Demo logbook: a fault, the fix linked to a block, a handover and a safety inspection.
 * Fixed ids, so running the seed again stores nothing new (same idempotent save as the API).
 */
async function seedLogbook(machineId: string) {
  const versions = await db.query<{ id: string; model: ProgramModel | string }>('SELECT id, model FROM program_versions WHERE machine_id = $1 ORDER BY seq', [machineId]);
  const first = versions.rows[0];
  const model = first && (typeof first.model === 'string' ? (JSON.parse(first.model) as ProgramModel) : first.model);
  const block = model?.blocks.find((b) => b.kind === 'FB') ?? model?.blocks[0];
  const admin = await db.query<{ id: string; display_name: string }>("SELECT id, display_name FROM users WHERE role = 'admin' AND NOT disabled ORDER BY created_at LIMIT 1");
  const actor = admin.rows[0] ? { id: admin.rows[0].id, displayName: admin.rows[0].display_name } : null;
  const day = (d: number, h: number) => new Date(Date.UTC(2026, 10, d, h)).toISOString();
  const entries: [string, EntryInput][] = [
    [
      '6f1c2a10-0000-4000-8000-000000000001',
      { machineId, type: 'fault', status: 'closed', title: 'Conveyor stops after start', body: 'Belt runs for a few seconds, then stops. No alarm on the HMI.', occurredAt: day(3, 6), downtimeMinutes: 40, versionId: first?.id },
    ],
    [
      '6f1c2a10-0000-4000-8000-000000000002',
      {
        machineId,
        type: 'fix',
        status: 'closed',
        title: 'Start latch corrected',
        body: 'Seal-in contact missing in the motor block; added it and tested with the operator.',
        occurredAt: day(3, 8),
        versionId: first?.id,
        links: block ? [{ kind: 'block', ref: block.id, label: `${block.id} ${block.name}`, versionId: first?.id }] : [],
      },
    ],
    [
      '6f1c2a10-0000-4000-8000-000000000003',
      { machineId, type: 'inspection', status: 'open', title: 'E-stop circuit test due', body: 'Yearly test of both E-stop buttons and the door switch.', occurredAt: day(5, 13), safety: true },
    ],
    [
      '6f1c2a10-0000-4000-8000-000000000004',
      { machineId, type: 'handover', status: 'open', title: 'Night shift handover', body: 'Line 1 running. Watch the belt start after the fix; E-stop test still open.', occurredAt: day(5, 22) },
    ],
  ];
  for (const [id, input] of entries) {
    const r = await db.transaction((tx) => saveEntry(tx, actor, id, input));
    console.log(`logbook entry "${input.title}": ${r.outcome}`);
  }
}

const config = loadConfig();
const db = await openDb({ databaseUrl: config.databaseUrl, dataDir: config.dataDir });
// The demo entries need an author: create the admin now if the API has never started.
await ensureFirstAdmin(db, config);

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
await seedLogbook(machineId);
console.log(`Demo machine id: ${machineId}`);
await db.close();
