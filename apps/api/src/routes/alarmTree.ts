import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type {
  AlarmAckInput,
  AlarmEnableInput,
  AlarmImportInput,
  AlarmImportResult,
  AlarmLogEntry,
  AlarmLogKind,
  AlarmNodeInput,
  AlarmPointConfig,
  AlarmState,
  AlarmTree,
  AlarmTreeNode,
} from '@technician/api-contract';
import { requireAdmin, requireUser } from '../auth.js';
import { audit } from '../audit.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { getMachine, isUuid } from '../repo.js';
import type { AppDeps } from '../app.js';
import { cleanCondition } from '../alarmTree/evaluate.js';
import { insertLogs, type NodeRow } from '../alarmTree/server.js';
import { getConfigRow, machineAlarmCards, mappingForMachine, resolveVersionId } from '../online/service.js';

type M = { Params: { machineId: string } };
type N = { Params: { machineId: string; nodeId: string } };

const MAX_NODES = 5000;
const MAX_SHELVE_MS = 7 * 24 * 3600_000;
const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());
const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

function parseTime(v: string | undefined, name: string, def: number): number {
  if (!v) return def;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw badRequest(`${name} must be an ISO time`);
  return t;
}

function cleanNodeIds(v: unknown): string[] {
  if (!Array.isArray(v) || !v.length) throw badRequest('nodeIds must be a list of node ids');
  if (v.length > MAX_NODES) throw badRequest(`At most ${MAX_NODES} nodes`);
  return [...new Set(v.filter((x): x is string => typeof x === 'string' && isUuid(x)))];
}

const cleanComment = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 1000) : undefined);

/**
 * v0.16 alarm tree, alarm tables and alarm log. Configuration is for admins; acknowledging and shelving for every
 * user who may change things (viewers are refused by the scope rules). Nothing here reaches the PLC.
 */
export const alarmTreeRoutes =
  ({ db, versions, alarmServer, alarmResults }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    async function nodeRow(machineId: string, nodeId: string): Promise<NodeRow> {
      if (!isUuid(nodeId)) throw notFound('Alarm tree node');
      const { rows } = await db.query<NodeRow>('SELECT * FROM alarm_tree_nodes WHERE id = $1 AND machine_id = $2', [nodeId, machineId]);
      if (!rows[0]) throw notFound('Alarm tree node');
      return rows[0];
    }

    async function treeNode(machineId: string, nodeId: string): Promise<AlarmTreeNode> {
      const t = await alarmServer.tree(machineId);
      const n = t.nodes.find((x) => x.id === nodeId);
      if (!n) throw notFound('Alarm tree node');
      return n;
    }

    /** Validate an AlarmNodeInput against the machine's tree. */
    async function cleanInput(machineId: string, body: Partial<AlarmNodeInput> | undefined, self?: NodeRow) {
      const b = body ?? {};
      const kind = self?.kind ?? b.kind;
      if (kind !== 'area' && kind !== 'point') throw badRequest("kind must be 'area' or 'point'");
      if (self && b.kind !== undefined && b.kind !== self.kind) throw badRequest('kind cannot change');
      const name = typeof b.name === 'string' ? b.name.trim().slice(0, 200) : (self?.name ?? '');
      if (!name) throw badRequest('name is required');
      if (name.includes(' / ')) throw badRequest('name must not contain " / " (used between levels of the path)');
      let parentId: string | null = self?.parent_id ?? null;
      if (b.parentId !== undefined) parentId = b.parentId || null;
      if (parentId) {
        const p = await nodeRow(machineId, parentId).catch(() => {
          throw badRequest('parentId is not an alarm tree node of this machine');
        });
        if (p.kind !== 'area') throw badRequest('parentId must be an area');
        if (self) {
          // no cycles: the new parent must not be the node itself or below it
          const { rows } = await db.query<NodeRow>('SELECT id, parent_id FROM alarm_tree_nodes WHERE machine_id = $1', [machineId]);
          const parentOf = new Map(rows.map((r) => [r.id, r.parent_id]));
          let id: string | null = parentId;
          let guard = 0;
          while (id && guard++ < 100) {
            if (id === self.id) throw badRequest('An area cannot move below itself');
            id = parentOf.get(id) ?? null;
          }
        }
      }
      const guidance = b.guidance === undefined ? (self?.guidance ?? null) : typeof b.guidance === 'string' && b.guidance.trim() ? b.guidance.trim().slice(0, 4000) : null;
      let sort = self?.sort ?? 0;
      if (b.sort !== undefined) {
        if (!Number.isInteger(b.sort) || Math.abs(b.sort) > 1_000_000) throw badRequest('sort must be a whole number');
        sort = b.sort;
      } else if (!self) {
        const { rows } = await db.query<{ s: number | null }>('SELECT max(sort) AS s FROM alarm_tree_nodes WHERE machine_id = $1 AND parent_id IS NOT DISTINCT FROM $2', [machineId, parentId]);
        sort = (rows[0]?.s ?? -1) + 1;
      }
      let point: AlarmPointConfig | null = null;
      if (kind === 'point') {
        const before = self ? json<AlarmPointConfig>(self.config) : undefined;
        const p = (b.point ?? before) as Partial<AlarmPointConfig> | undefined;
        if (!p) throw badRequest('point is required for an alarm point');
        const key = typeof p.key === 'string' ? p.key.trim() : '';
        if (!key || key.length > 500) throw badRequest('point.key is required');
        const { map } = await mappingForMachine(db, versions, machineId);
        if (!map.has(key)) throw new HttpError(400, 'not-mapped', `${key} has no PLC node (only PLC tags and DB members can be alarm points)`);
        let condition;
        try {
          condition = cleanCondition(p.condition);
        } catch (e) {
          throw badRequest((e as Error).message);
        }
        const delaySec = p.delaySec === undefined ? 0 : Number(p.delaySec);
        if (!Number.isFinite(delaySec) || delaySec < 0 || delaySec > 86_400) throw badRequest('point.delaySec must be 0..86400');
        point = { key, condition, latching: p.latching !== false, delaySec, enabled: p.enabled !== false };
        // a shelved point keeps its end time unless the edit enables it
        if (!point.enabled && before?.disabledUntil && before.enabled === false) point.disabledUntil = before.disabledUntil;
      }
      if (!self) {
        const { rows } = await db.query<{ n: string | number }>('SELECT count(*) AS n FROM alarm_tree_nodes WHERE machine_id = $1', [machineId]);
        if (Number(rows[0]?.n ?? 0) >= MAX_NODES) throw badRequest(`At most ${MAX_NODES} alarm tree nodes per machine`);
      }
      return { kind, name, parentId, guidance, sort, point };
    }

    // ---------------------------------------------------------------- read

    app.get<M>('/api/machines/:machineId/alarm-tree', async (req): Promise<AlarmTree> => {
      requireUser(req);
      const machine = await getMachine(db, req.params.machineId);
      return alarmServer.tree(machine.id);
    });

    // ---------------------------------------------------------------- configure (admin)

    app.post<M & { Body: AlarmNodeInput }>('/api/machines/:machineId/alarm-tree/nodes', async (req, reply) => {
      const user = requireAdmin(req);
      const machine = await getMachine(db, req.params.machineId);
      const c = await cleanInput(machine.id, req.body);
      const id = randomUUID();
      await db.transaction(async (tx) => {
        await tx.query('INSERT INTO alarm_tree_nodes (id, machine_id, parent_id, kind, name, guidance, sort, key, config) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)', [
          id,
          machine.id,
          c.parentId,
          c.kind,
          c.name,
          c.guidance,
          c.sort,
          c.point?.key ?? null,
          c.point ? JSON.stringify(c.point) : null,
        ]);
        await audit(tx, user, 'alarm-tree.create', 'alarm-tree-node', id, `Added ${c.kind === 'area' ? 'alarm area' : 'alarm point'} "${c.name}" to "${machine.name}"`, { machineId: machine.id, ...c });
      });
      alarmServer.invalidate(machine.id);
      await alarmServer.evaluate(machine.id);
      return reply.status(201).send(await treeNode(machine.id, id));
    });

    app.put<N & { Body: AlarmNodeInput }>('/api/machines/:machineId/alarm-tree/nodes/:nodeId', async (req): Promise<AlarmTreeNode> => {
      const user = requireAdmin(req);
      const machine = await getMachine(db, req.params.machineId);
      const self = await nodeRow(machine.id, req.params.nodeId);
      const c = await cleanInput(machine.id, req.body, self);
      const oldPath = (await alarmServer.tree(machine.id)).nodes.find((n) => n.id === self.id)?.path ?? self.name;
      await db.transaction(async (tx) => {
        await tx.query('UPDATE alarm_tree_nodes SET parent_id = $2, name = $3, guidance = $4, sort = $5, key = $6, config = $7::jsonb, updated_at = now() WHERE id = $1', [
          self.id,
          c.parentId,
          c.name,
          c.guidance,
          c.sort,
          c.point?.key ?? null,
          c.point ? JSON.stringify(c.point) : null,
        ]);
        // a point that watches something else starts over
        if (self.key && c.point && self.key !== c.point.key) await tx.query('DELETE FROM alarm_states WHERE node_id = $1', [self.id]);
        await insertLogs(tx, machine.id, [{ nodeId: self.id, path: oldPath, key: c.point?.key, kind: 'config', at: new Date().toISOString(), user: user.displayName, comment: 'Configuration changed' }]);
        await audit(tx, user, 'alarm-tree.update', 'alarm-tree-node', self.id, `Changed alarm tree node "${c.name}" of "${machine.name}"`, { machineId: machine.id, ...c });
      });
      alarmServer.invalidate(machine.id);
      await alarmServer.evaluate(machine.id);
      return treeNode(machine.id, self.id);
    });

    app.delete<N>('/api/machines/:machineId/alarm-tree/nodes/:nodeId', async (req, reply) => {
      const user = requireAdmin(req);
      const machine = await getMachine(db, req.params.machineId);
      const self = await nodeRow(machine.id, req.params.nodeId);
      const tree = await alarmServer.tree(machine.id);
      const path = tree.nodes.find((n) => n.id === self.id)?.path ?? self.name;
      await db.transaction(async (tx) => {
        const { rows } = await tx.query<{ n: string | number }>(
          `WITH RECURSIVE sub AS (SELECT id FROM alarm_tree_nodes WHERE id = $1 UNION ALL SELECT c.id FROM alarm_tree_nodes c JOIN sub ON c.parent_id = sub.id)
           SELECT count(*) AS n FROM sub`,
          [self.id],
        );
        await tx.query('DELETE FROM alarm_tree_nodes WHERE id = $1', [self.id]);
        await insertLogs(tx, machine.id, [{ nodeId: null, path, key: self.key, kind: 'config', at: new Date().toISOString(), user: user.displayName, comment: `Removed with ${Number(rows[0]?.n ?? 1) - 1} node(s) below` }]);
        await audit(tx, user, 'alarm-tree.delete', 'alarm-tree-node', self.id, `Removed "${path}" from the alarm tree of "${machine.name}"`, { machineId: machine.id, nodes: Number(rows[0]?.n ?? 1) });
      });
      alarmServer.invalidate(machine.id);
      return reply.status(204).send();
    });

    app.post<M & { Body: AlarmImportInput }>('/api/machines/:machineId/alarm-tree/import', async (req): Promise<AlarmImportResult> => {
      const user = requireAdmin(req);
      const machine = await getMachine(db, req.params.machineId);
      const b = req.body ?? {};
      let versionId = typeof b.versionId === 'string' && b.versionId ? b.versionId : undefined;
      if (versionId) {
        const { rows } = await db.query('SELECT 1 FROM program_versions WHERE id = $1 AND machine_id = $2', [isUuid(versionId) ? versionId : '00000000-0000-0000-0000-000000000000', machine.id]);
        if (!rows.length) throw badRequest('versionId is not a program version of this machine');
      } else {
        const row = await getConfigRow(db, machine.id);
        versionId = await resolveVersionId(db, row ?? { machine_id: machine.id, version_id: null });
      }
      if (!versionId) throw badRequest('The machine has no program version to import alarms from');
      const version = await versions.get(versionId);
      const cards = (await machineAlarmCards({ db, alarmResults }, machine.id, version)).filter((c) => c.trigger);
      const { map } = await mappingForMachine(db, versions, machine.id);
      const areaName = (typeof b.areaName === 'string' && b.areaName.trim() ? b.areaName.trim() : 'Program alarms').slice(0, 200).replace(/ \/ /g, ' - ');
      const defaultSeverity = b.severity === 'MINOR' ? 'MINOR' : 'MAJOR';
      const latching = b.latching !== false;
      const { rows: existing } = await db.query<NodeRow>('SELECT * FROM alarm_tree_nodes WHERE machine_id = $1', [machine.id]);
      const have = new Set(existing.filter((n) => n.kind === 'point').map((n) => `${n.key}|${JSON.stringify(json<AlarmPointConfig>(n.config)?.condition)}`));
      const area = existing.find((n) => n.kind === 'area' && !n.parent_id && n.name === areaName);
      let added = 0;
      let skipped = 0;
      const areaId = area?.id ?? randomUUID();
      await db.transaction(async (tx) => {
        if (!area) {
          const sort = existing.filter((n) => !n.parent_id).reduce((m, n) => Math.max(m, n.sort), -1) + 1;
          await tx.query("INSERT INTO alarm_tree_nodes (id, machine_id, parent_id, kind, name, sort) VALUES ($1,$2,NULL,'area',$3,$4)", [areaId, machine.id, areaName, sort]);
        }
        let sort = existing.filter((n) => n.parent_id === areaId).reduce((m, n) => Math.max(m, n.sort), -1) + 1;
        for (const c of cards) {
          const key = c.trigger!.key;
          if (!map.has(key)) {
            skipped++;
            continue;
          }
          const severity = /warn|varn/i.test(c.alarmClass ?? '') ? 'MINOR' : defaultSeverity;
          const point: AlarmPointConfig = { key, condition: { kind: 'bool', alarmWhen: true, severity }, latching, delaySec: 0, enabled: true };
          const sigKey = `${key}|${JSON.stringify(point.condition)}`;
          if (have.has(sigKey)) {
            skipped++;
            continue;
          }
          have.add(sigKey);
          const name = `${c.id} ${c.text}`.trim().slice(0, 200).replace(/ \/ /g, ' - ') || key;
          await tx.query("INSERT INTO alarm_tree_nodes (id, machine_id, parent_id, kind, name, guidance, sort, key, config) VALUES ($1,$2,$3,'point',$4,$5,$6,$7,$8::jsonb)", [
            randomUUID(),
            machine.id,
            areaId,
            name,
            c.writers.length ? `Set by ${c.writers.slice(0, 3).map((w) => `${w.blockId} network ${w.network}`).join(', ')}` : null,
            sort++,
            key,
            JSON.stringify(point),
          ]);
          added++;
        }
        await audit(tx, user, 'alarm-tree.import', 'machine', machine.id, `Imported ${added} program alarm(s) into the alarm tree of "${machine.name}"`, { versionId, areaName, added, skipped });
      });
      alarmServer.invalidate(machine.id);
      await alarmServer.evaluate(machine.id);
      return { areaId, added, skipped };
    });

    // ---------------------------------------------------------------- operate

    app.post<M & { Body: AlarmAckInput }>('/api/machines/:machineId/alarm-tree/ack', async (req): Promise<AlarmTree> => {
      const user = requireUser(req);
      const machine = await getMachine(db, req.params.machineId);
      const n = await alarmServer.acknowledge(machine.id, cleanNodeIds(req.body?.nodeIds), user.displayName, cleanComment(req.body?.comment));
      if (n) await audit(db, user, 'alarm-tree.ack', 'machine', machine.id, `Acknowledged ${n} alarm(s) of "${machine.name}" in Technician (not in the PLC)`, { nodeIds: req.body.nodeIds, comment: cleanComment(req.body?.comment) });
      return alarmServer.tree(machine.id);
    });

    app.post<M & { Body: AlarmAckInput }>('/api/machines/:machineId/alarm-tree/unack', async (req): Promise<AlarmTree> => {
      const user = requireUser(req);
      const machine = await getMachine(db, req.params.machineId);
      const n = await alarmServer.acknowledge(machine.id, cleanNodeIds(req.body?.nodeIds), user.displayName, cleanComment(req.body?.comment), true);
      if (n) await audit(db, user, 'alarm-tree.unack', 'machine', machine.id, `Took back the acknowledgement of ${n} alarm(s) of "${machine.name}"`, { nodeIds: req.body.nodeIds });
      return alarmServer.tree(machine.id);
    });

    app.post<M & { Body: AlarmEnableInput }>('/api/machines/:machineId/alarm-tree/enable', async (req): Promise<AlarmTree> => {
      const user = requireUser(req);
      const machine = await getMachine(db, req.params.machineId);
      const b = req.body ?? ({} as AlarmEnableInput);
      if (typeof b.enabled !== 'boolean') throw badRequest('enabled must be true or false');
      let until: string | undefined;
      if (!b.enabled) {
        if (b.until !== undefined && b.until !== null && b.until !== '') {
          const t = Date.parse(String(b.until));
          if (!Number.isFinite(t) || t <= Date.now()) throw badRequest('until must be a time in the future');
          if (t - Date.now() > MAX_SHELVE_MS) throw badRequest('Shelve for at most 7 days; disabling for longer needs an admin (without until)');
          until = new Date(t).toISOString();
        } else if (user.role !== 'admin') {
          throw new HttpError(403, 'forbidden', 'Only an admin can disable alarms without an end time; shelve them with until instead');
        }
      }
      const comment = cleanComment(b.comment);
      const n = await alarmServer.setEnabled(machine.id, cleanNodeIds(b.nodeIds), b.enabled, until, user.displayName, comment);
      if (n) {
        const what = b.enabled ? 'Enabled' : until ? `Shelved until ${until}` : 'Disabled';
        await audit(db, user, b.enabled ? 'alarm-tree.enable' : until ? 'alarm-tree.shelve' : 'alarm-tree.disable', 'machine', machine.id, `${what}: ${n} alarm point(s) of "${machine.name}"`, { nodeIds: b.nodeIds, until, comment });
      }
      await alarmServer.evaluate(machine.id);
      return alarmServer.tree(machine.id);
    });

    // ---------------------------------------------------------------- log

    type LQ = M & { Querystring: { from?: string; to?: string; nodeId?: string; limit?: string; kind?: string } };

    async function logRows(machineId: string, q: LQ['Querystring'], cap: number): Promise<AlarmLogEntry[]> {
      const to = parseTime(q.to, 'to', Date.now());
      const from = parseTime(q.from, 'from', to - 7 * 24 * 3600_000);
      if (from >= to) throw badRequest('from must be before to');
      const limit = Math.min(Math.max(Number(q.limit) || 500, 1), cap);
      const params: unknown[] = [machineId, new Date(from).toISOString(), new Date(to).toISOString(), limit];
      let extra = '';
      if (q.nodeId) {
        if (!isUuid(q.nodeId)) throw badRequest('nodeId must be a node id');
        // the node and everything below it
        params.push(q.nodeId);
        extra += ` AND node_id IN (WITH RECURSIVE sub AS (SELECT id FROM alarm_tree_nodes WHERE id = $${params.length} UNION ALL SELECT c.id FROM alarm_tree_nodes c JOIN sub ON c.parent_id = sub.id) SELECT id FROM sub)`;
      }
      if (q.kind) {
        const kinds = q.kind.split(',').filter((k) => ['alarm', 'clear', 'ack', 'unack', 'enable', 'disable', 'shelve', 'config'].includes(k));
        if (kinds.length) {
          params.push(kinds);
          extra += ` AND kind = ANY($${params.length}::text[])`;
        }
      }
      const { rows } = await db.query<{
        id: string | number;
        node_id: string | null;
        path: string;
        key: string | null;
        kind: AlarmLogKind;
        at: unknown;
        state: string | null;
        severity: string | null;
        status: string | null;
        value: unknown;
        user_name: string | null;
        comment: string | null;
      }>(`SELECT * FROM alarm_log WHERE machine_id = $1 AND at >= $2 AND at <= $3${extra} ORDER BY at DESC, id DESC LIMIT $4`, params);
      return rows.map((r) => {
        const e: AlarmLogEntry = { id: Number(r.id), machineId, nodeId: r.node_id, path: r.path, kind: r.kind, at: iso(r.at) };
        if (r.key) e.key = r.key;
        if (r.state) e.state = r.state as AlarmState;
        if (r.severity) e.severity = r.severity as AlarmLogEntry['severity'];
        if (r.status) e.status = r.status;
        const v = json<AlarmLogEntry['value']>(r.value);
        if (v !== undefined && v !== null) e.value = v;
        if (r.user_name) e.user = r.user_name;
        if (r.comment) e.comment = r.comment;
        return e;
      });
    }

    app.get<LQ>('/api/machines/:machineId/alarm-tree/log', async (req): Promise<AlarmLogEntry[]> => {
      requireUser(req);
      const machine = await getMachine(db, req.params.machineId);
      return logRows(machine.id, req.query, 5000);
    });

    app.get<LQ>('/api/machines/:machineId/alarm-tree/log.csv', async (req, reply) => {
      requireUser(req);
      const machine = await getMachine(db, req.params.machineId);
      const rows = await logRows(machine.id, { ...req.query, limit: String(100_000) }, 100_000);
      const esc = (s: string) => (/[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
      // a cell starting with = + - @ would be taken as a formula by a spreadsheet
      const cell = (v: unknown) => {
        const s = v === undefined || v === null ? '' : String(v);
        return esc(/^[=+\-@\t\r]/.test(s) && !Number.isFinite(Number(s)) ? `'${s}` : s);
      };
      const lines = ['time,path,key,event,state,status,value,user,comment'];
      for (const r of rows.reverse()) lines.push([r.at, r.path, r.key, r.kind, r.state, r.status, r.value, r.user, r.comment].map(cell).join(','));
      const fname = `alarm-log-${machine.name.replace(/[^\w.-]+/g, '_')}-${new Date().toISOString().slice(0, 10)}.csv`;
      return reply.type('text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${fname}"`).send(lines.join('\r\n') + '\r\n');
    });
  };
