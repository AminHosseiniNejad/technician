import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { zipSync } from 'fflate';
import { NOMINAL } from '@tagzon/api-contract';
import type {
  AlarmCard,
  AlarmDataset,
  AlarmFile,
  AlarmKpis,
  AlarmOccurrence,
  BacktestResult,
  Cone,
  Episode,
  LogbookEntry,
  NetworkText,
  StateSuggestion,
  StopCard,
  TagCard,
} from '@tagzon/api-contract';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { openDb, type Db } from '../src/db.js';
import { createUser } from '../src/auth.js';

const FIXTURES = path.resolve(__dirname, '../../../fixtures');
const DEMO = path.join(FIXTURES, 'alarms/demo');

function multipart(parts: ({ name: string; value: string } | { name: string; filename: string; data: Buffer | string; type?: string })[]) {
  const boundary = '----technician' + Math.random().toString(16).slice(2);
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    if ('filename' in p) {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${p.name}"; filename="${p.filename}"\r\nContent-Type: ${p.type ?? 'application/octet-stream'}\r\n\r\n`));
      chunks.push(Buffer.isBuffer(p.data) ? p.data : Buffer.from(p.data));
    } else {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${p.name}"\r\n\r\n${p.value}`));
    }
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

function zipFolder(dir: string): Buffer {
  const out: Record<string, Uint8Array> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out[path.relative(dir, full).split(path.sep).join('/')] = new Uint8Array(fs.readFileSync(full));
    }
  };
  walk(dir);
  return Buffer.from(zipSync(out));
}

describe('R2 API: code to text, cone, alarm datasets', () => {
  let dataDir = '';
  let config: Config;
  let db: Db;
  let app: FastifyInstance;
  let admin = '';
  let tech = '';
  let machineId = '';
  let versionId = '';
  let datasetId = '';

  async function loginAs(username: string, password: string): Promise<string> {
    const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
    expect(r.statusCode, r.body).toBe(200);
    return `tsid=${r.cookies.find((x) => x.name === 'tsid')!.value}`;
  }

  const get = async <T>(url: string, cookie = tech): Promise<T> => {
    const r = await app.inject({ method: 'GET', url, headers: { cookie } });
    expect(r.statusCode, `${url}: ${r.body}`).toBe(200);
    return r.json() as T;
  };

  async function upload(kind: string, file: string, cookie = admin) {
    const form = multipart([
      { name: 'kind', value: kind },
      { name: 'file', filename: file, data: fs.readFileSync(path.join(DEMO, file)), type: 'text/csv' },
    ]);
    return app.inject({ method: 'POST', url: `/api/alarm-datasets/${datasetId}/files`, headers: { cookie, ...form.headers }, payload: form.payload });
  }

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tagzon-r2-'));
    config = { ...loadConfig({}), dataDir };
    db = await openDb({ dataDir, inMemory: true });
    await createUser(db, { username: 'admin', displayName: 'Admin', role: 'admin', password: 'admin-pass-123' });
    await createUser(db, { username: 'tech', displayName: 'Tech One', role: 'technician', password: 'tech-pass-123' });
    app = await buildApp(config, db, { logger: false, licensing: 'unlimited' });
    admin = await loginAs('admin', 'admin-pass-123');
    tech = await loginAs('tech', 'tech-pass-123');
    const m = await app.inject({ method: 'POST', url: '/api/machines', headers: { cookie: admin }, payload: { name: 'Pump line S7-1500' } });
    machineId = m.json().id;
    const form = multipart([{ name: 'files', filename: 'export.zip', data: zipFolder(path.join(FIXTURES, 'tia/conveyor-pump-line')), type: 'application/zip' }]);
    const v = await app.inject({ method: 'POST', url: `/api/machines/${machineId}/versions`, headers: { cookie: admin, ...form.headers }, payload: form.payload });
    expect(v.statusCode, v.body).toBe(201);
    versionId = v.json().id;
  });

  afterAll(async () => {
    await app.close();
    await db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('turns a network into text (1-based network numbers)', async () => {
    const text = await get<NetworkText[]>(`/api/versions/${versionId}/blocks/OB1/text`);
    expect(text.map((n) => n.network)).toEqual([1, 2, 3]);
    const a = text[0]!.assignments.find((x) => x.target.key === 'tag:Motor_Run')!;
    expect(a).toMatchObject({ blockId: 'OB1', network: 1 });
    expect(a.text).toContain('"Start_PB"');
    const fb = await get<NetworkText[]>(`/api/versions/${versionId}/blocks/FB10/text`);
    expect(fb.length).toBe(4);
    const missing = await app.inject({ method: 'GET', url: `/api/versions/${versionId}/blocks/FB999/text`, headers: { cookie: tech } });
    expect(missing.statusCode).toBe(404);
  });

  it('builds the condition cone of an output', async () => {
    const c = await get<Cone>(`/api/versions/${versionId}/cone?key=${encodeURIComponent('tag:Motor_Run')}&depth=3`);
    expect(c.root.key).toBe('tag:Motor_Run');
    expect(c.root.writers.length).toBeGreaterThan(0);
    expect(c.root.writers.every((w) => w.network >= 1)).toBe(true);
    expect(c.leaves.map((l) => l.key)).toContain('tag:Start_PB');
    const bad = await app.inject({ method: 'GET', url: `/api/versions/${versionId}/cone`, headers: { cookie: tech } });
    expect(bad.statusCode).toBe(400);
  });

  it('technicians cannot create datasets', async () => {
    const r = await app.inject({ method: 'POST', url: `/api/machines/${machineId}/alarm-datasets`, headers: { cookie: tech }, payload: { name: 'x', versionId, timezone: 'Europe/Stockholm' } });
    expect(r.statusCode).toBe(403);
  });

  it('creates a dataset, imports the four files, suggests and confirms states, analyses', async () => {
    const bad = await app.inject({ method: 'POST', url: `/api/machines/${machineId}/alarm-datasets`, headers: { cookie: admin }, payload: { name: 'x', versionId, timezone: 'Mars/Olympus' } });
    expect(bad.statusCode).toBe(400);
    const c = await app.inject({ method: 'POST', url: `/api/machines/${machineId}/alarm-datasets`, headers: { cookie: admin }, payload: { name: 'October 2026', versionId, timezone: 'Europe/Stockholm' } });
    expect(c.statusCode, c.body).toBe(201);
    datasetId = (c.json() as AlarmDataset).id;

    expect((await upload('alarm-log', 'alarm-log.csv', tech)).statusCode).toBe(403);
    const files: AlarmFile[] = [];
    for (const [kind, file] of [['alarm-log', 'alarm-log.csv'], ['hmi-alarms', 'hmi-alarms.csv'], ['tag-log', 'tag-log.csv'], ['stops', 'stops.csv']] as const) {
      const r = await upload(kind, file);
      expect(r.statusCode, r.body).toBe(201);
      files.push(r.json() as AlarmFile);
    }
    expect(files[0]!.format).toBe('wincc-advanced-csv');
    expect(files[0]!.rows).toBeGreaterThan(1000);
    expect(files[1]!.rows).toBe(22);
    const badKind = multipart([{ name: 'kind', value: 'nope' }, { name: 'file', filename: 'x.csv', data: 'a;b\n1;2\n' }]);
    expect((await app.inject({ method: 'POST', url: `/api/alarm-datasets/${datasetId}/files`, headers: { cookie: admin, ...badKind.headers }, payload: badKind.payload })).statusCode).toBe(400);

    const notYet = await app.inject({ method: 'GET', url: `/api/alarm-datasets/${datasetId}/occurrences`, headers: { cookie: tech } });
    expect(notYet.statusCode).toBe(409);

    const sugg = await get<StateSuggestion[]>(`/api/alarm-datasets/${datasetId}/state-suggestions`);
    const run = sugg.find((s) => s.key === 'tag:Line_Run');
    expect(run?.role).toBe('run');
    expect(sugg.find((s) => s.key === 'tag:Line_Mode')?.role).toBe('mode');
    expect(sugg.some((s) => s.role === 'operator' && s.key === 'tag:EStop')).toBe(true);
    expect(sugg.some((s) => s.key === 'tag:Motor_Run')).toBe(true); // from the program's tag table

    const states = {
      runTag: 'Line_Run',
      modeTag: 'Line_Mode',
      modeMap: { '1': 'production', '2': 'setup', '3': 'maintenance' },
      minStopSeconds: 60,
      expectedOutsideProduction: ['17'],
      operatorKeys: ['tag:EStop', 'tag:Door_Closed'],
    };
    expect((await app.inject({ method: 'PUT', url: `/api/alarm-datasets/${datasetId}/states`, headers: { cookie: tech }, payload: states })).statusCode).toBe(403);
    const s = await app.inject({ method: 'PUT', url: `/api/alarm-datasets/${datasetId}/states`, headers: { cookie: admin }, payload: states });
    expect(s.statusCode, s.body).toBe(200);
    expect((s.json() as AlarmDataset).states).toMatchObject({ runTag: 'Line_Run', confirmedBy: 'Admin' });
    expect((s.json() as AlarmDataset).states.confirmedAt).toBeTruthy();

    expect((await app.inject({ method: 'POST', url: `/api/alarm-datasets/${datasetId}/analyse`, headers: { cookie: tech } })).statusCode).toBe(403);
    const a = await app.inject({ method: 'POST', url: `/api/alarm-datasets/${datasetId}/analyse`, headers: { cookie: admin } });
    expect(a.statusCode, a.body).toBe(200);
    const ds = a.json() as AlarmDataset;
    expect(ds.analysedAt).toBeTruthy();
    expect(ds.summary!.stops).toBe(32);
    expect(ds.summary!.occurrences).toBeGreaterThan(1000);
    expect(ds.files).toHaveLength(4);

    const list = await get<AlarmDataset[]>(`/api/machines/${machineId}/alarm-datasets`);
    expect(list.map((d) => d.id)).toEqual([datasetId]);
  });

  it('lists occurrences with filters, paging and state lanes', async () => {
    type Page = { total: number; items: AlarmOccurrence[]; states: { start: string; end: string; state: string }[] };
    const all = await get<Page>(`/api/alarm-datasets/${datasetId}/occurrences?limit=5000`);
    const shown = await get<Page>(`/api/alarm-datasets/${datasetId}/occurrences?hideNominal=1&limit=5000`);
    expect(shown.total).toBeLessThan(all.total);
    expect(shown.items.every((o) => !NOMINAL.includes(o.category))).toBe(true);
    expect(all.states.length).toBeGreaterThan(1);
    expect(all.states.some((s) => s.state === 'setup')).toBe(true);

    const x1 = await get<Page>(`/api/alarm-datasets/${datasetId}/occurrences?category=X1,X2&limit=5000`);
    expect(x1.total).toBeGreaterThan(0);
    expect(x1.items.every((o) => o.category === 'X1' || o.category === 'X2')).toBe(true);

    const p1 = await get<Page>(`/api/alarm-datasets/${datasetId}/occurrences?limit=10&offset=0`);
    const p2 = await get<Page>(`/api/alarm-datasets/${datasetId}/occurrences?limit=10&offset=10`);
    expect(p1.items).toHaveLength(10);
    expect(p2.items[0]!.id).toBe(all.items[10]!.id);
    expect(p1.total).toBe(all.total);

    const from = '2026-10-10T00:00:00.000Z';
    const to = '2026-10-11T00:00:00.000Z';
    const day = await get<Page>(`/api/alarm-datasets/${datasetId}/occurrences?from=${from}&to=${to}&limit=5000`);
    expect(day.items.every((o) => o.raisedAt >= from && o.raisedAt <= to)).toBe(true);
    expect(day.states[0]!.start >= from && day.states[day.states.length - 1]!.end <= to).toBe(true);

    const one = await get<Page>(`/api/alarm-datasets/${datasetId}/occurrences?alarmId=17&limit=5000`);
    expect(one.items.every((o) => o.alarmId === '17')).toBe(true);
  });

  it('serves stops with causes, episodes, KPIs and a back-test', async () => {
    const stops = await get<StopCard[]>(`/api/alarm-datasets/${datasetId}/stops`);
    expect(stops).toHaveLength(32);
    expect(stops[0]!.stop.start > stops[stops.length - 1]!.stop.start).toBe(true); // newest first
    const unplanned = stops.filter((s) => !s.stop.planned);
    expect(unplanned.every((s) => s.causes.length > 0 && s.firstAlarm)).toBe(true);
    for (const c of unplanned.flatMap((s) => s.causes)) expect(c.score).toBeGreaterThanOrEqual(0);

    const eps = await get<Episode[]>(`/api/alarm-datasets/${datasetId}/episodes`);
    expect(eps.some((e) => e.kind === 'flood')).toBe(true);
    expect(eps.some((e) => e.kind === 'stop-window')).toBe(true);

    const kpis = await get<AlarmKpis>(`/api/alarm-datasets/${datasetId}/kpis`);
    expect(kpis.hiddenShare).toBeGreaterThan(0.5);
    expect(kpis.byCategory.X1).toBeGreaterThan(0);
    expect(kpis.dataQuality.length).toBeGreaterThan(0);

    const bt = await get<BacktestResult>(`/api/alarm-datasets/${datasetId}/backtest`);
    expect(bt.stopsWithCause).toBe(20);
    expect(bt.top3Share).toBeGreaterThanOrEqual(0.6);
  });

  it('labels survive a re-analysis; a stop label can write a logbook fault entry', async () => {
    type Page = { total: number; items: AlarmOccurrence[] };
    const nominal = (await get<Page>(`/api/alarm-datasets/${datasetId}/occurrences?category=N4&limit=1`)).items[0]!;
    const r = await app.inject({
      method: 'PUT',
      url: `/api/alarm-datasets/${datasetId}/occurrences/${nominal.id}/label`,
      headers: { cookie: tech },
      payload: { category: 'X2', cause: 'Filter really clogged' },
    });
    expect(r.statusCode, r.body).toBe(200);
    const labelled = r.json() as AlarmOccurrence;
    expect(labelled).toMatchObject({ id: nominal.id, category: 'X2', label: { category: 'X2', cause: 'Filter really clogged', byName: 'Tech One' } });
    expect(labelled.reason).toMatch(/^Labelled X2 by Tech One \(rule: N4/);
    expect((await app.inject({ method: 'PUT', url: `/api/alarm-datasets/${datasetId}/occurrences/${nominal.id}/label`, headers: { cookie: tech }, payload: { category: 'Z9' } })).statusCode).toBe(400);

    const stops = await get<StopCard[]>(`/api/alarm-datasets/${datasetId}/stops`);
    const card = stops.find((s) => !s.stop.planned && s.causes[0] && !/^(tag|db|addr):/.test(s.causes[0].key))!;
    const cause = card.causes[0]!.key;
    const sl = await app.inject({ method: 'PUT', url: `/api/alarm-datasets/${datasetId}/stops/${card.stop.id}/label`, headers: { cookie: tech }, payload: { cause, toLogbook: true } });
    expect(sl.statusCode, sl.body).toBe(200);
    const labelledStop = sl.json() as StopCard;
    expect(labelledStop.label).toMatchObject({ cause, byName: 'Tech One' });
    const entryId = labelledStop.label!.logbookEntryId!;
    expect(entryId).toBeTruthy();
    const entry = await get<LogbookEntry>(`/api/logbook/entries/${entryId}`);
    expect(entry).toMatchObject({ type: 'fault', machineId, versionId, occurredAt: card.stop.start });
    expect(entry.links.some((l) => l.kind === 'alarm' && l.ref === cause)).toBe(true);
    expect(entry.links.some((l) => l.kind === 'tag')).toBe(true);

    // Same label again: the same entry is reused, not a second one.
    const again = await app.inject({ method: 'PUT', url: `/api/alarm-datasets/${datasetId}/stops/${card.stop.id}/label`, headers: { cookie: tech }, payload: { cause, toLogbook: true } });
    expect((again.json() as StopCard).label!.logbookEntryId).toBe(entryId);
    const faults = await get<LogbookEntry[]>(`/api/machines/${machineId}/logbook?type=fault`);
    expect(faults.filter((e) => e.id === entryId)).toHaveLength(1);
    expect(faults).toHaveLength(1);

    // Re-analyse: both labels are still there.
    expect((await app.inject({ method: 'POST', url: `/api/alarm-datasets/${datasetId}/analyse`, headers: { cookie: admin } })).statusCode).toBe(200);
    const after = (await get<Page>(`/api/alarm-datasets/${datasetId}/occurrences?alarmId=${nominal.alarmId}&limit=5000`)).items.find((o) => o.id === nominal.id)!;
    expect(after).toMatchObject({ category: 'X2', label: { cause: 'Filter really clogged' } });
    expect(after.reason).toMatch(/^Labelled X2 by Tech One \(rule: N4/);
    const stopAfter = (await get<StopCard[]>(`/api/alarm-datasets/${datasetId}/stops`)).find((s) => s.stop.id === card.stop.id)!;
    expect(stopAfter.label).toMatchObject({ cause, logbookEntryId: entryId });
    // Stop windows share the labelled occurrence objects.
    const inWindow = (await get<StopCard[]>(`/api/alarm-datasets/${datasetId}/stops`)).flatMap((s) => s.window).find((o) => o.id === nominal.id);
    if (inWindow) expect(inWindow.category).toBe('X2');

    // Change the label back to the rule's category: the rule's reason returns.
    const back = await app.inject({ method: 'PUT', url: `/api/alarm-datasets/${datasetId}/occurrences/${nominal.id}/label`, headers: { cookie: tech }, payload: { category: 'N4' } });
    expect((back.json() as AlarmOccurrence).reason).toBe(nominal.reason);

    const events = await get<{ action: string }[]>('/api/audit?limit=100', admin);
    const actions = new Set(events.map((e) => e.action));
    for (const a of ['alarm-dataset.create', 'alarm-dataset.file', 'alarm-dataset.states', 'alarm-dataset.analyse', 'alarm.label', 'stop.label', 'logbook.save']) expect(actions.has(a), a).toBe(true);
  });

  it('alarm and tag cards use the latest dataset', async () => {
    const cards = await get<AlarmCard[]>(`/api/versions/${versionId}/alarm-cards`);
    const hmi = cards.filter((c) => c.source === 'hmi');
    expect(hmi).toHaveLength(22);
    expect(hmi.find((c) => c.id === '3')!.occurrences).toBeGreaterThan(0);
    const level = hmi.find((c) => c.id === '8')!;
    expect(level.trigger?.key).toBe('tag:Level_Low');
    const tc = await get<TagCard>(`/api/versions/${versionId}/tag-card?key=${encodeURIComponent('tag:Level_Low')}`);
    expect(tc.address).toBe('%I0.4');
    expect(tc.alarms.map((a) => a.id)).toContain('8');
  });

  it('removes a file (admin only)', async () => {
    const ds = await get<AlarmDataset>(`/api/alarm-datasets/${datasetId}`);
    const stopsFile = ds.files.find((f) => f.kind === 'stops')!;
    expect((await app.inject({ method: 'DELETE', url: `/api/alarm-datasets/${datasetId}/files/${stopsFile.id}`, headers: { cookie: tech } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: `/api/alarm-datasets/${datasetId}/files/${stopsFile.id}`, headers: { cookie: admin } })).statusCode).toBe(204);
    expect((await get<AlarmDataset>(`/api/alarm-datasets/${datasetId}`)).files).toHaveLength(3);
  });
});
