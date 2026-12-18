import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { ArchiveAddResult, ArchiveOverview, ArchivePolicyInput, ArchivePv, ArchivePvInput, ArchiveSeries, NodeMapping } from '@technician/api-contract';
import { requireAdmin, requireUser } from '../auth.js';
import { audit } from '../audit.js';
import { badRequest, notFound } from '../errors.js';
import { getMachine, isUuid } from '../repo.js';
import type { AppDeps } from '../app.js';
import type { PvRow } from '../archiver/archiver.js';
import { parseProcess, retrieve, type Process } from '../archiver/retrieve.js';
import { getConfigRow, mappingForMachine, parseKeys, statusOf } from '../online/service.js';

type M = { Params: { machineId: string } };
type P = { Params: { machineId: string; pvId: string } };

const MAX_PVS = 2000;
/** Rough database size of one archived value and one hourly rollup, with index. */
const RAW_ROW_BYTES = 90;
const ROLLUP_ROW_BYTES = 140;

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());
const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

function parseTime(v: string | undefined, name: string, def: number): number {
  if (!v) return def;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw badRequest(`${name} must be an ISO time`);
  return t;
}

function cleanPolicy(b: ArchivePolicyInput | undefined, before: PvRow | undefined, samplingMs: number) {
  const int = (v: unknown, name: string, min: number, max: number, def: number) => {
    if (v === undefined || v === null) return def;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw badRequest(`${name} must be a whole number from ${min} to ${max}`);
    return n;
  };
  const method = b?.method ?? before?.method ?? 'monitor';
  if (method !== 'monitor' && method !== 'scan') throw badRequest("method must be 'monitor' or 'scan'");
  const periodMs = int(b?.periodMs, 'periodMs', Math.max(100, samplingMs), 86_400_000, before?.period_ms ?? Math.max(10_000, samplingMs));
  const deadband = b?.deadband === undefined || b.deadband === null ? (before ? Number(before.deadband) : 0) : Number(b.deadband);
  if (!Number.isFinite(deadband) || deadband < 0) throw badRequest('deadband must be 0 or more');
  const rawDays = int(b?.rawDays, 'rawDays', 1, 3650, before?.raw_days ?? 365);
  const rollupDays = int(b?.rollupDays, 'rollupDays', 0, 3650, before?.rollup_days ?? 3650);
  return { method, periodMs, deadband, rawDays, rollupDays };
}

/**
 * v0.16 archiver routes: archive policies (admin), status of each archived value, retrieval with post-processing
 * and CSV. Read-only towards the PLC like the rest of the online add-on.
 */
export const archiverRoutes =
  ({ db, versions, hub, archiver, alarmServer }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    async function pvRow(machineId: string, pvId: string): Promise<PvRow> {
      if (!isUuid(pvId)) throw notFound('Archived value');
      const { rows } = await db.query<PvRow>('SELECT * FROM archive_pvs WHERE id = $1 AND machine_id = $2', [pvId, machineId]);
      if (!rows[0]) throw notFound('Archived value');
      return rows[0];
    }

    async function overview(machineId: string): Promise<ArchiveOverview> {
      const { rows: pvs } = await db.query<PvRow>('SELECT * FROM archive_pvs WHERE machine_id = $1 ORDER BY label', [machineId]);
      const { rows: stats } = await db.query<{ key: string; n: string | number; n24: string | number; first: unknown; last: unknown }>(
        `SELECT key, count(*) AS n, count(*) FILTER (WHERE t > now() - interval '1 day') AS n24, min(t) AS first, max(t) AS last
         FROM archive_samples WHERE machine_id = $1 GROUP BY key`,
        [machineId],
      );
      const { rows: lasts } = await db.query<{ key: string; value: unknown; quality: string }>(
        'SELECT DISTINCT ON (key) key, value, quality FROM archive_samples WHERE machine_id = $1 ORDER BY key, t DESC',
        [machineId],
      );
      const { rows: rolls } = await db.query<{ key: string; n: string | number }>('SELECT key, count(*) AS n FROM archive_rollups WHERE machine_id = $1 GROUP BY key', [machineId]);
      const statOf = new Map(stats.map((s) => [s.key, s]));
      const lastOf = new Map(lasts.map((s) => [s.key, s]));
      const rollOf = new Map(rolls.map((s) => [s.key, Number(s.n)]));
      const row = await getConfigRow(db, machineId);
      const { map } = await mappingForMachine(db, versions, machineId);
      const connected = !!row && row.enabled && statusOf(row).state === 'connected';
      const sync = hub.syncState(machineId);

      const out: ArchivePv[] = pvs.map((p) => {
        const s = statOf.get(p.key);
        const l = lastOf.get(p.key);
        const m: NodeMapping | undefined = map.get(p.key);
        const storedRaw = Number(s?.n ?? 0);
        let state: ArchivePv['status']['state'];
        if (p.paused) state = 'paused';
        else if (!connected) state = 'not-connected';
        else if (!m) state = 'not-monitored';
        else if (sync?.checked.get(m.nodeId) === false) state = 'not-in-plc';
        else if (!sync?.sentNodes.has(m.nodeId)) state = 'not-monitored';
        else if (!storedRaw) state = 'never-connected';
        else state = 'archiving';
        const pv: ArchivePv = {
          id: p.id,
          machineId,
          key: p.key,
          label: p.label,
          method: p.method,
          periodMs: p.period_ms,
          deadband: Number(p.deadband),
          rawDays: p.raw_days,
          rollupDays: p.rollup_days,
          paused: p.paused,
          createdAt: iso(p.created_at),
          createdByName: p.created_by_name,
          status: { state, storedRaw, stored24h: Number(s?.n24 ?? 0), rollupHours: rollOf.get(p.key) ?? 0 },
        };
        if (m?.datatype) pv.datatype = m.datatype;
        if (s?.first) pv.status.firstStoredAt = iso(s.first);
        if (s?.last) pv.status.lastStoredAt = iso(s.last);
        if (l) {
          pv.status.lastValue = json(l.value) ?? null;
          pv.status.lastQuality = l.quality;
        }
        return pv;
      });
      const totals = {
        pvs: out.length,
        archiving: out.filter((p) => p.status.state === 'archiving').length,
        paused: out.filter((p) => p.paused).length,
        problems: out.filter((p) => !['archiving', 'paused'].includes(p.status.state)).length,
        storedRaw: out.reduce((n, p) => n + p.status.storedRaw, 0),
        rollupHours: out.reduce((n, p) => n + p.status.rollupHours, 0),
        approxBytes: 0,
      };
      totals.approxBytes = totals.storedRaw * RAW_ROW_BYTES + totals.rollupHours * ROLLUP_ROW_BYTES;
      const res: ArchiveOverview = { machineId, pvs: out, totals };
      if (row) {
        res.budget = {
          maxItems: row.max_items,
          alarmPoints: (await alarmServer.pointKeys(machineId)).length,
          archived: pvs.filter((p) => !p.paused).length,
          samplingMs: row.sampling_ms,
        };
      }
      return res;
    }

    const toPv = async (machineId: string, id: string) => {
      const o = await overview(machineId);
      const pv = o.pvs.find((p) => p.id === id);
      if (!pv) throw notFound('Archived value');
      return pv;
    };

    // ---------------------------------------------------------------- policies

    app.get<M>('/api/machines/:machineId/archive/pvs', async (req): Promise<ArchiveOverview> => {
      requireUser(req);
      const machine = await getMachine(db, req.params.machineId);
      return overview(machine.id);
    });

    app.post<M & { Body: ArchivePvInput }>('/api/machines/:machineId/archive/pvs', async (req, reply) => {
      const user = requireAdmin(req);
      const machine = await getMachine(db, req.params.machineId);
      const keys = Array.isArray(req.body?.keys) ? [...new Set(req.body.keys.filter((k): k is string => typeof k === 'string').map((k) => k.trim()).filter(Boolean))] : [];
      if (!keys.length) throw badRequest('keys is required');
      if (keys.length > 500) throw badRequest('At most 500 keys at once');
      const row = await getConfigRow(db, machine.id);
      const policy = cleanPolicy(req.body, undefined, row?.sampling_ms ?? 1000);
      const { map } = await mappingForMachine(db, versions, machine.id);
      const { rows: existing } = await db.query<{ key: string }>('SELECT key FROM archive_pvs WHERE machine_id = $1', [machine.id]);
      if (existing.length + keys.length > MAX_PVS) throw badRequest(`At most ${MAX_PVS} archived values per machine`);
      const have = new Set(existing.map((e) => e.key));
      const sync = hub.syncState(machine.id);
      const result: ArchiveAddResult = { added: [], skipped: [] };
      const ids: string[] = [];
      await db.transaction(async (tx) => {
        for (const key of keys) {
          const m = map.get(key);
          if (!m) {
            result.skipped.push({ key, reason: 'not-mapped' });
            continue;
          }
          if (have.has(key)) {
            result.skipped.push({ key, reason: 'already-archived' });
            continue;
          }
          if (sync?.checked.get(m.nodeId) === false || (row && statusOf(row).missingNodes.includes(m.nodeId))) {
            result.skipped.push({ key, reason: 'not-in-plc' });
            continue;
          }
          const id = randomUUID();
          await tx.query(
            `INSERT INTO archive_pvs (id, machine_id, key, label, method, period_ms, deadband, raw_days, rollup_days, created_by, created_by_name)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [id, machine.id, key, m.label, policy.method, policy.periodMs, policy.deadband, policy.rawDays, policy.rollupDays, user.id, user.displayName],
          );
          have.add(key);
          ids.push(id);
        }
        if (ids.length) {
          await audit(tx, user, 'archive.add', 'machine', machine.id, `Started archiving ${ids.length} value(s) of "${machine.name}"`, { keys: keys.filter((k) => !result.skipped.some((s) => s.key === k)), ...policy });
        }
      });
      archiver.invalidate(machine.id);
      const o = await overview(machine.id);
      result.added = o.pvs.filter((p) => ids.includes(p.id));
      return reply.status(ids.length ? 201 : 200).send(result);
    });

    app.put<P & { Body: ArchivePolicyInput }>('/api/machines/:machineId/archive/pvs/:pvId', async (req): Promise<ArchivePv> => {
      const user = requireAdmin(req);
      const machine = await getMachine(db, req.params.machineId);
      const before = await pvRow(machine.id, req.params.pvId);
      const row = await getConfigRow(db, machine.id);
      const p = cleanPolicy(req.body, before, row?.sampling_ms ?? 1000);
      await db.transaction(async (tx) => {
        await tx.query('UPDATE archive_pvs SET method = $2, period_ms = $3, deadband = $4, raw_days = $5, rollup_days = $6 WHERE id = $1', [before.id, p.method, p.periodMs, p.deadband, p.rawDays, p.rollupDays]);
        await audit(tx, user, 'archive.update', 'machine', machine.id, `Changed the archive policy of ${before.label} on "${machine.name}"`, { key: before.key, ...p });
      });
      archiver.invalidate(machine.id);
      return toPv(machine.id, before.id);
    });

    for (const action of ['pause', 'resume'] as const) {
      app.post<P>(`/api/machines/:machineId/archive/pvs/:pvId/${action}`, async (req): Promise<ArchivePv> => {
        const user = requireAdmin(req);
        const machine = await getMachine(db, req.params.machineId);
        const pv = await pvRow(machine.id, req.params.pvId);
        if (pv.paused !== (action === 'pause')) {
          await db.transaction(async (tx) => {
            await tx.query('UPDATE archive_pvs SET paused = $2 WHERE id = $1', [pv.id, action === 'pause']);
            await audit(tx, user, `archive.${action}`, 'machine', machine.id, `${action === 'pause' ? 'Paused' : 'Resumed'} archiving ${pv.label} on "${machine.name}"`, { key: pv.key });
          });
          archiver.invalidate(machine.id);
        }
        return toPv(machine.id, pv.id);
      });
    }

    app.delete<P & { Querystring: { deleteData?: string } }>('/api/machines/:machineId/archive/pvs/:pvId', async (req, reply) => {
      const user = requireAdmin(req);
      const machine = await getMachine(db, req.params.machineId);
      const pv = await pvRow(machine.id, req.params.pvId);
      const deleteData = req.query.deleteData === '1' || req.query.deleteData === 'true';
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM archive_pvs WHERE id = $1', [pv.id]);
        if (deleteData) {
          await tx.query('DELETE FROM archive_samples WHERE machine_id = $1 AND key = $2', [machine.id, pv.key]);
          await tx.query('DELETE FROM archive_rollups WHERE machine_id = $1 AND key = $2', [machine.id, pv.key]);
        }
        await audit(tx, user, 'archive.delete', 'machine', machine.id, `Stopped archiving ${pv.label} on "${machine.name}"${deleteData ? ' and deleted its archived values' : ' (archived values kept)'}`, { key: pv.key, deleteData });
      });
      archiver.invalidate(machine.id);
      return reply.status(204).send();
    });

    // ---------------------------------------------------------------- retrieval

    type DQ = M & { Querystring: { keys?: string; from?: string; to?: string; process?: string } };

    async function series(machineId: string, q: DQ['Querystring']): Promise<ArchiveSeries[]> {
      const keys = parseKeys(q.keys, 20);
      if (!keys.length) throw badRequest('keys is required');
      const to = parseTime(q.to, 'to', Date.now());
      const from = parseTime(q.from, 'from', to - 24 * 3600_000);
      if (from >= to) throw badRequest('from must be before to');
      let proc: Process;
      try {
        proc = parseProcess(q.process);
      } catch (e) {
        throw badRequest((e as Error).message);
      }
      const { rows } = await db.query<{ key: string; label: string }>('SELECT key, label FROM archive_pvs WHERE machine_id = $1 AND key = ANY($2::text[])', [machineId, keys]);
      const labels = new Map(rows.map((r) => [r.key, r.label]));
      const out: ArchiveSeries[] = [];
      for (const key of keys) {
        try {
          out.push(await retrieve(db, machineId, key, labels.get(key) ?? key, from, to, proc));
        } catch (e) {
          throw badRequest((e as Error).message);
        }
      }
      return out;
    }

    app.get<DQ>('/api/machines/:machineId/archive/data', async (req): Promise<ArchiveSeries[]> => {
      requireUser(req);
      const machine = await getMachine(db, req.params.machineId);
      return series(machine.id, req.query);
    });

    app.get<DQ>('/api/machines/:machineId/archive/data.csv', async (req, reply) => {
      requireUser(req);
      const machine = await getMachine(db, req.params.machineId);
      const list = await series(machine.id, { ...req.query, process: req.query.process ?? 'raw' });
      const esc = (s: string) => (/[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
      const cell = (v: unknown) => {
        const s = v === undefined || v === null ? '' : String(v);
        return esc(/^[=+\-@\t\r]/.test(s) && !Number.isFinite(Number(s)) ? `'${s}` : s);
      };
      const lines = ['time,key,label,value,min,max,count,quality,source'];
      for (const s of list) for (const p of s.points) lines.push([p.t, s.key, s.label, p.v, p.min, p.max, p.n, p.q ?? (p.source === 'rollup' ? '' : 'Good'), p.source].map(cell).join(','));
      const fname = `archive-${machine.name.replace(/[^\w.-]+/g, '_')}-${new Date().toISOString().slice(0, 10)}.csv`;
      return reply.type('text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${fname}"`).send(lines.join('\r\n') + '\r\n');
    });
  };
