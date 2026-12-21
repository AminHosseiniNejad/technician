/**
 * Demo data for local development and customer demos: one machine per fixture
 * export (Classic before migration, TIA after) plus a public manual.
 * Usage: npm run seed   (uses the same data dir / DATABASE_URL as the API)
 */
import './legacyEnv.js'; // first: TECHNICIAN_* settings still work as TAGZON_*
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { storeVersion } from './storeVersion.js';
import { saveEntry } from './logbook.js';
import { ensureFirstAdmin } from './firstAdmin.js';
import type { InputFile } from '@tagzon/parser';
import type { ProgramModel } from '@tagzon/program-model';
import type { EntryInput, MachineCompliance } from '@tagzon/api-contract';
import { VersionCache } from './versionCache.js';
import { createLoopCheck, recordPoint } from './loopCheck.js';
import { ioListFor } from './io.js';
import { audit } from './audit.js';
import { FileStore } from './fileStore.js';
import { fromBlob, getDataset, runAnalysis, storeAlarmFile } from './alarmStore.js';
import { backtest } from '@tagzon/alarms';
import type { AlarmFileKind, StateConfig, StopCard } from '@tagzon/api-contract';
import { gatewayTokenHash, newGatewayId, newGatewayToken } from './online/service.js';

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

/** Demo nameplate / declaration-of-conformity data (fictional builder). Only when the machine has none yet. */
async function seedCompliance(machineId: string) {
  const { rows } = await db.query<{ empty: boolean }>("SELECT compliance = '{}'::jsonb AS empty FROM machines WHERE id = $1", [machineId]);
  if (!rows[0]?.empty) return console.log('compliance data: unchanged');
  const c: MachineCompliance = {
    manufacturer: 'Demo Maskinbyggare AB',
    manufacturerAddress: 'Industrivägen 1, 123 45 Exempelstad, Sverige',
    model: 'CL-1 Conveyor line',
    yearOfConstruction: 2026,
    contactEmail: 'service@example.com',
    contactPhone: '+46 00 000 00 00',
    ceMarked: true,
    doc: {
      directives: ['2006/42/EC Machinery Directive', '2014/30/EU EMC Directive'],
      standards: ['EN ISO 12100:2010', 'EN ISO 13849-1:2023', 'EN 60204-1:2018'],
      place: 'Exempelstad',
      date: '2026-11-15',
      signatoryRole: 'Managing director',
    },
    publicSbom: false,
  };
  await db.query('UPDATE machines SET compliance = $1::jsonb WHERE id = $2', [JSON.stringify(c), machineId]);
  await audit(db, { displayName: 'seed' }, 'compliance.update', 'machine', machineId, 'Seeded demo compliance data');
  console.log('compliance data: seeded');
}

/** One demo loop check in progress on the latest version, with a few results. */
async function seedLoopCheck(machineId: string) {
  const title = 'Demo: loop check after migration';
  const exists = await db.query('SELECT 1 FROM loop_checks WHERE machine_id = $1 AND title = $2', [machineId, title]);
  if (exists.rows.length) return console.log('loop check: unchanged');
  const v = await db.query<{ id: string }>('SELECT id FROM program_versions WHERE machine_id = $1 ORDER BY seq DESC LIMIT 1', [machineId]);
  const admin = await db.query<{ id: string; display_name: string }>("SELECT id, display_name FROM users WHERE role = 'admin' AND NOT disabled ORDER BY created_at LIMIT 1");
  if (!v.rows[0] || !admin.rows[0]) return console.log('loop check: skipped (no version or no admin)');
  const actor = { id: admin.rows[0].id, displayName: admin.rows[0].display_name };
  const versions = new VersionCache(db);
  const id = await createLoopCheck(db, versions, actor, machineId, { versionId: v.rows[0].id, title });
  const points = ioListFor(await versions.get(v.rows[0].id)).filter((p) => !p.safety && p.symbol);
  const plan: ['ok' | 'nok' | 'na', string | undefined][] = [['ok', undefined], ['ok', undefined], ['nok', 'Wire 12 swapped with 13 in the terminal box'], ['ok', undefined], ['na', 'Spare, not wired']];
  for (const [i, [result, note]] of plan.entries()) {
    const p = points[i];
    if (!p) break;
    await recordPoint(db, versions, actor, id, p.key, { result, note, checkedByName: 'Tekniker A', witnessName: 'Tekniker B' });
  }
  console.log(`loop check: seeded (${id})`);
}

/**
 * Demo alarm dataset on the TIA version: the four synthetic HMI files from fixtures/alarms/demo,
 * a confirmed state configuration using the tag-log tags, and the analysis. Each step only runs
 * when it is missing, so running the seed again changes nothing.
 * Note: the demo logs were generated for a larger line than the TIA fixture program, so most alarm
 * trigger tags are not in that program (only Level_Low is): their cones are empty and the ranking
 * relies on the alarms themselves.
 */
async function seedAlarmDataset(machineId: string) {
  const name = 'Demo: October 2026 HMI logs';
  const demoDir = path.join(root, 'alarms/demo');
  const v = await db.query<{ id: string }>("SELECT id FROM program_versions WHERE machine_id = $1 AND tool = 'tia-portal' ORDER BY seq DESC LIMIT 1", [machineId]);
  const admin = await db.query<{ id: string; display_name: string }>("SELECT id, display_name FROM users WHERE role = 'admin' AND NOT disabled ORDER BY created_at LIMIT 1");
  if (!v.rows[0] || !admin.rows[0] || !fs.existsSync(demoDir)) return console.log('alarm dataset: skipped (no TIA version, admin or fixture)');
  const actor = { id: admin.rows[0].id, displayName: admin.rows[0].display_name };
  const found = await db.query<{ id: string }>('SELECT id FROM alarm_datasets WHERE machine_id = $1 AND name = $2', [machineId, name]);
  let id = found.rows[0]?.id;
  if (!id) {
    id = randomUUID();
    await db.query('INSERT INTO alarm_datasets (id, machine_id, version_id, name, timezone, created_by, created_by_name) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
      id, machineId, v.rows[0].id, name, 'Europe/Stockholm', actor.id, actor.displayName,
    ]);
    await audit(db, actor, 'alarm-dataset.create', 'alarm-dataset', id, `Created alarm dataset "${name}" (seed)`, { machineId, versionId: v.rows[0].id });
  }
  let ds = await getDataset(db, id);
  const files = new FileStore(path.join(config.dataDir, 'files'));
  const plan: [AlarmFileKind, string][] = [['alarm-log', 'alarm-log.csv'], ['hmi-alarms', 'hmi-alarms.csv'], ['tag-log', 'tag-log.csv'], ['stops', 'stops.csv']];
  for (const [kind, file] of plan) {
    if (ds.files.some((f) => f.kind === kind)) continue;
    await storeAlarmFile(db, files, ds, kind, file, fs.readFileSync(path.join(demoDir, file)), actor);
  }
  if (!ds.states.confirmedAt) {
    // The tag log's own tags: run bit, mode word, E-stop and door as operator actions.
    const states: StateConfig = {
      runTag: 'Line_Run',
      modeTag: 'Line_Mode',
      modeMap: { '1': 'production', '2': 'setup', '3': 'maintenance' },
      minStopSeconds: 60,
      expectedOutsideProduction: ['17'],
      operatorKeys: ['tag:EStop', 'tag:Door_Closed'],
      confirmedBy: actor.displayName,
      confirmedAt: new Date().toISOString(),
    };
    await db.query('UPDATE alarm_datasets SET states = $1::jsonb WHERE id = $2', [JSON.stringify(states), id]);
    await audit(db, actor, 'alarm-dataset.states', 'alarm-dataset', id, `Confirmed machine states of "${name}" (seed)`, { states });
  }
  ds = await getDataset(db, id);
  if (!ds.analysedAt) {
    const versions = new VersionCache(db);
    await runAnalysis(db, versions, ds, (tx, summary) => audit(tx, actor, 'alarm-dataset.analyse', 'alarm-dataset', id!, `Analysed "${name}" (seed)`, { summary }));
    ds = await getDataset(db, id);
  }
  const r = await db.query<{ data: unknown }>('SELECT data FROM alarm_results WHERE dataset_id = $1', [id]);
  const bt = backtest(fromBlob<{ stops: StopCard[] }>(r.rows[0]!.data).stops);
  const sum = ds.summary;
  console.log(
    `alarm dataset: ${ds.files.length} files, ${sum?.occurrences} occurrences, ${sum?.stops} stops, X1 ${sum?.x1}, X2 ${sum?.x2}, ` +
      `folded away by default ${Math.round((sum?.hiddenShare ?? 0) * 100)}%; back-test top-1 ${bt.top1}/${bt.stopsWithCause}, top-3 ${bt.top3}/${bt.stopsWithCause} (${bt.top3Share})`,
  );
}


/**
 * R3 demo: an online connection for the demo machine pointing at the simulator (apps/plcsim) on
 * opc.tcp://localhost:4840, DISABLED until an admin enables it. Only a hash of the gateway token is stored, so
 * every seed run issues a new token (rotating it when the connection exists) and prints how to start the demo.
 */
async function seedOnline(machineId: string) {
  const token = newGatewayToken();
  const found = await db.query<{ gateway_id: string }>('SELECT gateway_id FROM online_configs WHERE machine_id = $1', [machineId]);
  let gatewayId = found.rows[0]?.gateway_id;
  if (gatewayId) {
    await db.query('UPDATE online_configs SET token_hash = $2, updated_at = now() WHERE machine_id = $1', [machineId, gatewayTokenHash(token)]);
    await audit(db, { displayName: 'seed' }, 'online.rotate-token', 'online-config', machineId, `Rotated the gateway token of ${gatewayId} (seed)`, { gatewayId });
  } else {
    gatewayId = newGatewayId();
    await db.query(
      `INSERT INTO online_configs (machine_id, enabled, endpoint_url, username, sampling_ms, max_items, retention_days, gateway_id, token_hash)
       VALUES ($1, false, 'opc.tcp://localhost:4840', 'tagzon-ro', 1000, 200, 7, $2, $3)`,
      [machineId, gatewayId, gatewayTokenHash(token)],
    );
    await audit(db, { displayName: 'seed' }, 'online.create', 'online-config', machineId, `Created the demo online connection (gateway ${gatewayId}, disabled) (seed)`, { gatewayId });
  }
  const api = `http://127.0.0.1:${config.port}`;
  console.log(`
online demo (R3): connection ${gatewayId} -> opc.tcp://localhost:4840, disabled until an admin enables it
  gateway token (shown once): ${token}
  1) npm run dev:api
  2) npm run plcsim                       # simulator, user tagzon-ro / demo-readonly
  3) bash:       GATEWAY_API_URL=${api} GATEWAY_ID=${gatewayId} GATEWAY_TOKEN=${token} GATEWAY_OPCUA_PASSWORD=demo-readonly npm run gateway
     PowerShell: $env:GATEWAY_API_URL='${api}'; $env:GATEWAY_ID='${gatewayId}'; $env:GATEWAY_TOKEN='${token}'; $env:GATEWAY_OPCUA_PASSWORD='demo-readonly'; npm run gateway
  4) as admin in the web app: Online -> enable the connection, then approve the PLC certificate the gateway reports`);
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
      const stored = (await db.query<{ model: ProgramModel | string }>('SELECT model FROM program_versions WHERE id = $1', [id])).rows[0]?.model;
      const hmi = (typeof stored === 'string' ? (JSON.parse(stored) as ProgramModel) : stored)?.hmi ?? [];
      const screens = hmi.reduce((n, d) => n + d.screens.length, 0);
      console.log(`stored ${tool}/${project} as version ${id}${hmi.length ? ` (HMI: ${hmi.length} device(s), ${screens} screen(s))` : ''}`);
    } catch (e) {
      console.log(`skipped ${tool}/${project}: ${(e as Error).message}`);
    }
  }
}
await seedLogbook(machineId);

// A second machine still on S7-300, so the lifecycle watch has obsolete hardware to show.
const legacy = await db.query<{ id: string }>("SELECT id FROM machines WHERE name = 'Demo: Packing line 2'");
let legacyId = legacy.rows[0]?.id;
if (!legacyId) {
  legacyId = randomUUID();
  await db.query('INSERT INTO machines (id, public_slug, name, site, line, serial, description) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
    legacyId,
    randomBytes(8).toString('hex').slice(0, 12),
    'Demo: Packing line 2',
    'Demo plant',
    'Line 2',
    'DEMO-0002',
    'Synthetic demo machine not yet migrated (S7-300).',
  ]);
}
const classicDir = path.join(root, 'classic');
for (const project of fs.existsSync(classicDir) ? fs.readdirSync(classicDir) : []) {
  try {
    const id = await storeVersion(db, legacyId, readFolder(path.join(classicDir, project)), `As found (S7-300): ${project}`, null);
    console.log(`stored classic/${project} on Packing line 2 as version ${id}`);
  } catch (e) {
    console.log(`skipped classic/${project} on Packing line 2: ${(e as Error).message}`);
  }
}
await seedCompliance(machineId);
await seedLoopCheck(machineId);
await seedAlarmDataset(machineId);
await seedOnline(machineId);
console.log(`Demo machine id: ${machineId}`);
await db.close();
