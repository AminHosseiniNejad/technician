import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type {
  AlarmCapture,
  DeviceNode,
  GatewayInstructions,
  GatewayPairing,
  GatewayPairRequest,
  GatewayPairResult,
  GatewaySync,
  LiveValue,
  NodeMapping,
  OnlineConfig,
  OnlineConfigInput,
  PlcEvent,
  SampleSeries,
  TrendDef,
  WatchTable,
} from '@tagzon/api-contract';
import { cone } from '@tagzon/analysis';
import { requireAdmin, requireUser, SESSION_COOKIE } from '../auth.js';
import { audit } from '../audit.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { getMachine, isUuid } from '../repo.js';
import { readMultipart } from '../upload.js';
import type { AppDeps } from '../app.js';
import {
  cleanConfigInput,
  gatewayTokenHash,
  getConfigRow,
  handleSync,
  liveValue,
  mappingFor,
  mappingForMachine,
  newGatewayId,
  newGatewayToken,
  parseKeys,
  protocolOf,
  sameHash,
  seedLatest,
  statusOf,
  toOnlineConfig,
  type ConfigRow,
  type SyncDeps,
} from '../online/service.js';
import { formatOf, keyForEntry, parseWatchTableXml } from '../online/watchImport.js';
import { buildCapture, eventBySeq } from '../online/capture.js';
import { MTLS_HEADER, mtlsSecret } from '../gatewayMtls.js';
import { licenceError } from '../licence/licensing.js';

type M = { Params: { machineId: string } };
type Format = NonNullable<WatchTable['keys'][number]['format']>;
const FORMATS: Format[] = ['auto', 'bool', 'dec', 'hex', 'bin', 'real'];
const MAX_WATCH_KEYS = 200;
const FROM_XREF_MAX = 30;
const VALUES_MIN_INTERVAL_MS = 250;
const STATUS_INTERVAL_MS = 5000;
const PAIRING_TTL_MS = 15 * 60_000;

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());
const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

function parseTime(v: string | undefined, name: string, def: number): number {
  if (!v) return def;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw badRequest(`${name} must be an ISO time`);
  return t;
}

/**
 * R3 online add-on, strictly read-only towards the PLC: no route here (or anywhere in the API) can write a
 * PLC value. The gateway is the only party talking OPC UA; it pushes to POST /api/gateway/sync.
 */
export const onlineRoutes =
  ({ db, versions, hub, alarmResults, config, alarmServer, archiver, licensing }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    const deps: SyncDeps = { db, versions, hub, alarmResults, alarmServer, archiver };
    /** Open SSE streams, ended before the server closes (they would keep close() waiting). */
    const streams = new Set<() => void>();
    app.addHook('preClose', async () => {
      for (const end of [...streams]) end();
    });

    async function requireConfig(machineId: string): Promise<ConfigRow> {
      await getMachine(db, machineId);
      const row = await getConfigRow(db, machineId);
      if (!row) throw notFound('Online connection');
      return row;
    }

    // ================================================================ connection (admin)

    app.get<M>('/api/machines/:machineId/online', async (req): Promise<OnlineConfig> => {
      requireUser(req);
      return toOnlineConfig(db, await requireConfig(req.params.machineId));
    });

    app.put<M & { Body: Partial<OnlineConfigInput> & { versionId?: string | null } }>('/api/machines/:machineId/online', async (req): Promise<OnlineConfig> => {
      const user = requireAdmin(req);
      const machine = await getMachine(db, req.params.machineId);
      const before = await getConfigRow(db, machine.id);
      const c = cleanConfigInput(req.body, before);
      let versionId: string | null = before?.version_id ?? null;
      if (req.body?.versionId !== undefined) {
        versionId = req.body.versionId || null;
        if (versionId) {
          const { rows } = await db.query('SELECT 1 FROM program_versions WHERE id = $1 AND machine_id = $2', [isUuid(versionId) ? versionId : '00000000-0000-0000-0000-000000000000', machine.id]);
          if (!rows.length) throw badRequest('versionId is not a program version of this machine');
        }
      }
      let token: string | undefined;
      await db.transaction(async (tx) => {
        if (before) {
          await tx.query(
            `UPDATE online_configs SET enabled = $2, endpoint_url = $3, username = $4, sampling_ms = $5, max_items = $6, retention_days = $7,
               version_id = $8, protocol = $9,
               approved_thumbprint = CASE WHEN protocol = $9 THEN approved_thumbprint ELSE NULL END,
               updated_at = now() WHERE machine_id = $1`,
            [machine.id, c.enabled, c.endpointUrl, c.username, c.samplingMs, c.maxItems, c.retentionDays, versionId, c.protocol],
          );
          await audit(tx, user, 'online.update', 'online-config', machine.id, `Updated the online connection of "${machine.name}"${c.enabled !== before.enabled ? (c.enabled ? ' (enabled)' : ' (disabled)') : ''}${c.protocol !== protocolOf(before) ? ` (protocol ${protocolOf(before)} -> ${c.protocol})` : ''}`, { ...c, versionId });
        } else {
          token = newGatewayToken();
          const gatewayId = newGatewayId();
          await tx.query(
            `INSERT INTO online_configs (machine_id, enabled, endpoint_url, username, sampling_ms, max_items, retention_days, version_id, gateway_id, token_hash, protocol)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [machine.id, c.enabled, c.endpointUrl, c.username, c.samplingMs, c.maxItems, c.retentionDays, versionId, gatewayId, gatewayTokenHash(token), c.protocol],
          );
          await audit(tx, user, 'online.create', 'online-config', machine.id, `Created the online connection of "${machine.name}" (gateway ${gatewayId}, protocol ${c.protocol})`, { ...c, versionId, gatewayId });
        }
      });
      return toOnlineConfig(db, (await getConfigRow(db, machine.id))!, token);
    });

    app.post<M>('/api/machines/:machineId/online/rotate-token', async (req) => {
      const user = requireAdmin(req);
      const row = await requireConfig(req.params.machineId);
      const token = newGatewayToken();
      await db.transaction(async (tx) => {
        await tx.query('UPDATE online_configs SET token_hash = $2, updated_at = now() WHERE machine_id = $1', [row.machine_id, gatewayTokenHash(token)]);
        await audit(tx, user, 'online.rotate-token', 'online-config', row.machine_id, `Rotated the gateway token of ${row.gateway_id}`, { gatewayId: row.gateway_id });
      });
      return { gatewayToken: token };
    });

    // ---------------------------------------------------------------- v0.13 pairing from the browser
    // The admin creates a one-time code (15 min) and pastes it into the gateway's first-run page on the plant PC;
    // the gateway redeems it for a fresh token. PLC passwords are typed on the gateway PC only, never here.
    app.post<M>('/api/machines/:machineId/online/pairing', async (req, reply): Promise<GatewayPairing> => {
      const user = requireAdmin(req);
      const row = await requireConfig(req.params.machineId);
      const code = `tpc_${randomBytes(20).toString('base64url')}`;
      const expiresAt = new Date(Date.now() + PAIRING_TTL_MS).toISOString();
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM gateway_pairings WHERE machine_id = $1 AND used_at IS NULL', [row.machine_id]);
        await tx.query('INSERT INTO gateway_pairings (code_hash, machine_id, created_by, expires_at) VALUES ($1,$2,$3,$4)', [gatewayTokenHash(code), row.machine_id, user.id, expiresAt]);
        await audit(tx, user, 'online.pairing', 'online-config', row.machine_id, `Created a pairing code for ${row.gateway_id} (valid 15 min)`, { gatewayId: row.gateway_id, expiresAt });
      });
      return reply.status(201).send({ code, expiresAt });
    });

    app.post<{ Body: GatewayPairRequest }>('/api/gateway/pair', async (req): Promise<GatewayPairResult> => {
      if (req.cookies[SESSION_COOKIE] || req.user) throw new HttpError(401, 'unauthorized', 'Pairing is for the gateway (session cookies are not accepted)');
      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
      const host = typeof req.body?.host === 'string' ? req.body.host.slice(0, 120) : '';
      const refused = new HttpError(401, 'unauthorized', 'Pairing code not accepted (wrong, already used or expired): create a new one in Online → Settings');
      if (!/^tpc_[A-Za-z0-9_-]{27}$/.test(code)) throw refused;
      return db.transaction(async (tx) => {
        const { rows } = await tx.query<{ machine_id: string }>(
          'UPDATE gateway_pairings SET used_at = now(), used_by = $2 WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING machine_id',
          [gatewayTokenHash(code), host || null],
        );
        if (!rows[0]) throw refused;
        const row = await getConfigRow(tx as never, rows[0].machine_id);
        if (!row) throw new HttpError(409, 'conflict', 'The machine has no online connection any more');
        const token = newGatewayToken();
        await tx.query('UPDATE online_configs SET token_hash = $2, updated_at = now() WHERE machine_id = $1', [row.machine_id, gatewayTokenHash(token)]);
        await audit(tx, { id: null, displayName: 'Gateway' }, 'online.pair', 'online-config', row.machine_id, `Gateway ${row.gateway_id} paired${host ? ` from ${host}` : ''} (new token)`, {
          gatewayId: row.gateway_id,
          host: host || null,
          gatewayVersion: typeof req.body?.gatewayVersion === 'string' ? req.body.gatewayVersion.slice(0, 40) : null,
        });
        return { gatewayId: row.gateway_id, gatewayToken: token, protocol: protocolOf(row), endpointUrl: row.endpoint_url, ...(row.username ? { username: row.username } : {}) };
      });
    });

    app.put<M & { Body: { thumbprint?: string | null } }>('/api/machines/:machineId/online/certificate', async (req): Promise<OnlineConfig> => {
      const user = requireAdmin(req);
      const row = await requireConfig(req.params.machineId);
      const raw = req.body?.thumbprint;
      if (raw !== null && typeof raw !== 'string') throw badRequest('thumbprint is required');
      const tp = raw ? raw.replace(/[\s:]/g, '').toLowerCase() : null;
      if (tp && !/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(tp)) throw badRequest('thumbprint must be a SHA-1 hex fingerprint');
      const reported = statusOf(row).serverCertificate;
      await db.transaction(async (tx) => {
        await tx.query('UPDATE online_configs SET approved_thumbprint = $2, updated_at = now() WHERE machine_id = $1', [row.machine_id, tp]);
        await audit(
          tx,
          user,
          tp ? 'online.certificate-approve' : 'online.certificate-revoke',
          'online-config',
          row.machine_id,
          tp ? `Approved PLC server certificate ${tp}${reported?.thumbprint === tp ? ` (${reported.subject})` : ''}` : 'Revoked the approved PLC server certificate',
          { thumbprint: tp, previous: row.approved_thumbprint, reported: reported ?? null },
        );
      });
      return toOnlineConfig(db, (await getConfigRow(db, row.machine_id))!);
    });

    app.delete<M>('/api/machines/:machineId/online', async (req, reply) => {
      const user = requireAdmin(req);
      const row = await requireConfig(req.params.machineId);
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM online_configs WHERE machine_id = $1', [row.machine_id]);
        await audit(tx, user, 'online.delete', 'online-config', row.machine_id, `Deleted the online connection (gateway ${row.gateway_id}); stored samples stay until retention`, { gatewayId: row.gateway_id });
      });
      hub.forgetMachine(row.machine_id);
      return reply.status(204).send();
    });

    // ================================================================ gateway (machine-to-machine)

    app.post<{ Body: GatewaySync }>('/api/gateway/sync', { bodyLimit: 32 * 1024 * 1024 }, async (req): Promise<GatewayInstructions> => {
      // Gateway token only: a browser session must never reach this route, even a valid admin one.
      if (req.cookies[SESSION_COOKIE] || req.user) throw new HttpError(401, 'unauthorized', 'Gateway token required (session cookies are not accepted)');
      // v0.9 mTLS uplink: when required, only requests forwarded by the client-certificate listener get through
      if (config.gatewayMtls?.required && req.headers[MTLS_HEADER] !== mtlsSecret) throw new HttpError(403, 'forbidden', 'Gateways must connect over the mTLS port (client certificate required)');
      const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
      const gatewayId = typeof req.body?.gatewayId === 'string' ? req.body.gatewayId : '';
      const row = m && gatewayId ? (await db.query<ConfigRow>('SELECT * FROM online_configs WHERE gateway_id = $1', [gatewayId])).rows[0] : undefined;
      const presented = gatewayTokenHash(m?.[1] ?? '');
      const ok = sameHash(presented, row?.token_hash ?? '0'.repeat(64)) && !!row;
      if (!ok || !row) throw new HttpError(401, 'unauthorized', 'Gateway token rejected');
      // v0.18 the machine must be covered by the licence (the route guard checks the Live add-on itself)
      if (!(await licensing.isCovered(row.machine_id))) throw licenceError('This machine is not covered by the licence: the Live add-on is off for it');
      return handleSync(deps, row, req.body);
    });

    // ================================================================ live values (user sessions)

    app.get<M & { Querystring: { keys?: string } }>('/api/machines/:machineId/live/snapshot', async (req): Promise<LiveValue[]> => {
      requireUser(req);
      const row = await requireConfig(req.params.machineId);
      const keys = parseKeys(req.query.keys);
      const { map } = await mappingFor(db, versions, row);
      await seedLatest(db, hub, row.machine_id, keys.filter((k) => map.has(k)));
      const now = Date.now();
      return keys.map((k) => liveValue(hub, row.machine_id, map, k, now));
    });

    app.get<M & { Querystring: { keys?: string } }>('/api/machines/:machineId/live', async (req, reply) => {
      requireUser(req);
      const row = await requireConfig(req.params.machineId);
      const machineId = row.machine_id;
      const keys = parseKeys(req.query.keys);
      const { map } = await mappingFor(db, versions, row);
      await seedLatest(db, hub, machineId, keys.filter((k) => map.has(k)));

      reply.hijack();
      const raw = reply.raw;
      raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'X-Content-Type-Options': 'nosniff',
      });
      raw.flushHeaders?.();
      let closed = false;
      const send = (event: string, data: unknown) => {
        if (!closed) raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      const interestId = hub.register(machineId, keys.filter((k) => map.has(k)));
      const keySet = new Set(keys);
      const lastSent = new Map<string, string>();
      const pending = new Set<string>();
      let lastFlush = 0;
      let flushTimer: NodeJS.Timeout | undefined;

      const flush = () => {
        flushTimer = undefined;
        if (closed || !pending.size) return;
        const now = Date.now();
        const out: LiveValue[] = [];
        for (const k of pending) {
          const v = liveValue(hub, machineId, map, k, now);
          const sig = JSON.stringify([v.value, v.quality]);
          if (lastSent.get(k) === sig) continue;
          lastSent.set(k, sig);
          out.push(v);
        }
        pending.clear();
        lastFlush = now;
        if (out.length) send('values', out);
      };
      const schedule = () => {
        if (flushTimer || closed) return;
        const wait = Math.max(0, lastFlush + VALUES_MIN_INTERVAL_MS - Date.now());
        flushTimer = setTimeout(flush, wait);
      };
      const onSamples = (changed: Set<string>) => {
        for (const k of changed) if (keySet.has(k)) pending.add(k);
        if (pending.size) schedule();
      };
      const sendStatus = async () => {
        try {
          const r = await getConfigRow(db, machineId);
          if (r) send('status', statusOf(r));
        } catch {
          /* database closing: the stream ends with the connection */
        }
      };

      hub.bus.on(`samples:${machineId}`, onSamples);
      const statusTimer = setInterval(() => {
        hub.refresh(interestId);
        void sendStatus();
      }, STATUS_INTERVAL_MS);

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(statusTimer);
        if (flushTimer) clearTimeout(flushTimer);
        hub.bus.off(`samples:${machineId}`, onSamples);
        hub.release(interestId);
      };
      const end = () => {
        cleanup();
        raw.end();
      };
      streams.add(end);
      raw.on('close', () => streams.delete(end));
      req.raw.on('close', cleanup);
      raw.on('close', cleanup);
      raw.on('error', cleanup);

      // first frame: every requested key (unmapped ones as Bad_NotMapped), then the status
      for (const k of keys) pending.add(k);
      flush();
      if (!keys.length) raw.write(': no keys\n\n');
      await sendStatus();
    });

    // ================================================================ node mapping, events, device tree

    app.get<M>('/api/machines/:machineId/online/nodes', async (req): Promise<NodeMapping[]> => {
      requireUser(req);
      await getMachine(db, req.params.machineId);
      const row = await getConfigRow(db, req.params.machineId);
      const { map } = await mappingForMachine(db, versions, req.params.machineId);
      const checked = hub.syncState(req.params.machineId)?.checked;
      const missing = new Set(row ? statusOf(row).missingNodes : []);
      return [...map.values()].map((m) => {
        const online = checked?.get(m.nodeId) ?? (missing.has(m.nodeId) ? false : undefined);
        return online === undefined ? { ...m } : { ...m, online };
      });
    });

    app.get<M & { Querystring: { kind?: string; from?: string; to?: string; limit?: string } }>('/api/machines/:machineId/online/events', async (req): Promise<PlcEvent[]> => {
      requireUser(req);
      await getMachine(db, req.params.machineId);
      const params: unknown[] = [req.params.machineId];
      const where = ['machine_id = $1'];
      if (req.query.kind) {
        if (req.query.kind !== 'alarm' && req.query.kind !== 'diagnostic') throw badRequest('kind must be alarm or diagnostic');
        params.push(req.query.kind);
        where.push(`kind = $${params.length}`);
      }
      if (req.query.from) {
        params.push(new Date(parseTime(req.query.from, 'from', 0)).toISOString());
        where.push(`source_time >= $${params.length}`);
      }
      if (req.query.to) {
        params.push(new Date(parseTime(req.query.to, 'to', 0)).toISOString());
        where.push(`source_time <= $${params.length}`);
      }
      const limit = Math.min(Math.max(Number(req.query.limit) || 500, 1), 5000);
      params.push(limit);
      const { rows } = await db.query<EventRow>(`SELECT * FROM plc_events WHERE ${where.join(' AND ')} ORDER BY source_time DESC, seq DESC LIMIT $${params.length}`, params);
      return rows.map(toEvent);
    });

    /** F1 live: samples of the alarm's trigger and cone around the alarm, and the cone evaluated at the alarm time. */
    app.get<M & { Params: { seq: string } }>('/api/machines/:machineId/online/events/:seq/capture', async (req): Promise<AlarmCapture> => {
      requireUser(req);
      await getMachine(db, req.params.machineId);
      const seq = Number(req.params.seq);
      if (!Number.isSafeInteger(seq) || seq <= 0) throw badRequest('seq must be a positive integer');
      return buildCapture(deps, req.params.machineId, await eventBySeq(db, req.params.machineId, seq));
    });

    app.get<M>('/api/machines/:machineId/online/device-tree', async (req): Promise<DeviceNode[]> => {
      requireUser(req);
      await getMachine(db, req.params.machineId);
      const row = await getConfigRow(db, req.params.machineId);
      const { version } = await mappingForMachine(db, versions, req.params.machineId);
      const hardware = version?.model.hardware ?? [];
      const { rows } = await db.query<EventRow>(
        `SELECT DISTINCT ON (event_id) * FROM plc_events WHERE machine_id = $1 AND kind = 'diagnostic' AND source_time > now() - interval '30 days'
         ORDER BY event_id, source_time DESC, seq DESC`,
        [req.params.machineId],
      );
      const active = rows.map(toEvent).filter((e) => e.state !== 'cleared' && e.state !== 'acked' && !/\(cleared\)/i.test(e.text));
      const byId = new Map(hardware.map((h) => [h.id, h]));
      const byNameLen = [...hardware].filter((h) => h.name).sort((a, b) => b.name.length - a.name.length);
      const faults = new Map<string, PlcEvent[]>();
      for (const e of active) {
        const h = (e.hardwareId && byId.get(e.hardwareId)) || byNameLen.find((x) => e.text.includes(x.name));
        if (!h) continue;
        const list = faults.get(h.id) ?? [];
        list.push(e);
        faults.set(h.id, list);
      }
      const st = row ? statusOf(row) : undefined;
      const live = st?.state === 'connected';
      return hardware.map((h) => {
        const f = faults.get(h.id) ?? [];
        const n: DeviceNode = { hardwareId: h.id, name: h.name, type: h.type, faults: f, state: f.length ? 'fault' : live ? 'ok' : 'unknown' };
        if (h.parentId) n.parentId = h.parentId;
        return n;
      });
    });

    // ================================================================ watch tables (F4)

    async function labelled(machineId: string, list: { key: string; label?: string; format?: Format }[]): Promise<WatchTable['keys']> {
      const ctx = await mappingForMachine(db, versions, machineId);
      const seen = new Set<string>();
      const out: WatchTable['keys'] = [];
      for (const k of list) {
        if (seen.has(k.key)) continue;
        seen.add(k.key);
        const label = k.label?.trim() || ctx.map.get(k.key)?.label || ctx.version?.index.target(k.key)?.label || k.key;
        const e: WatchTable['keys'][number] = { key: k.key, label: label.slice(0, 300) };
        if (k.format && k.format !== 'auto') e.format = k.format;
        out.push(e);
      }
      return out;
    }

    function cleanKeys(raw: unknown): { key: string; label?: string; format?: Format }[] {
      if (!Array.isArray(raw)) throw badRequest('keys must be a list');
      if (raw.length > MAX_WATCH_KEYS) throw badRequest(`At most ${MAX_WATCH_KEYS} keys per watch table`);
      return raw.map((k) => {
        const o = typeof k === 'string' ? { key: k } : (k as { key?: unknown; label?: unknown; format?: unknown });
        if (!o || typeof o.key !== 'string' || !o.key.trim() || o.key.length > 500) throw badRequest('Each key needs a key');
        const format = o.format === undefined ? undefined : (o.format as Format);
        if (format !== undefined && !FORMATS.includes(format)) throw badRequest(`format must be one of ${FORMATS.join(', ')}`);
        return { key: o.key.trim(), label: typeof o.label === 'string' ? o.label : undefined, format };
      });
    }

    const cleanName = (n: unknown) => {
      if (typeof n !== 'string' || !n.trim()) throw badRequest('name is required');
      return n.trim().slice(0, 200);
    };

    async function createTable(req: FastifyRequest, machineId: string, name: string, keys: WatchTable['keys'], action: string, details: Record<string, unknown> = {}): Promise<WatchTable> {
      const user = requireUser(req);
      const id = randomUUID();
      await db.transaction(async (tx) => {
        await tx.query('INSERT INTO watch_tables (id, machine_id, name, keys, created_by, created_by_name) VALUES ($1,$2,$3,$4::jsonb,$5,$6)', [
          id,
          machineId,
          name,
          JSON.stringify(keys),
          user.id,
          user.displayName,
        ]);
        await audit(tx, user, action, 'watch-table', id, `Created watch table "${name}" (${keys.length} operands)`, { machineId, keys: keys.map((k) => k.key), ...details });
      });
      return getTable(id);
    }

    async function getTable(id: string): Promise<WatchTable> {
      if (!isUuid(id)) throw notFound('Watch table');
      const { rows } = await db.query<WatchRow>('SELECT * FROM watch_tables WHERE id = $1', [id]);
      if (!rows[0]) throw notFound('Watch table');
      return toTable(rows[0]);
    }

    app.get<M>('/api/machines/:machineId/watch-tables', async (req): Promise<WatchTable[]> => {
      requireUser(req);
      await getMachine(db, req.params.machineId);
      const { rows } = await db.query<WatchRow>('SELECT * FROM watch_tables WHERE machine_id = $1 ORDER BY lower(name), created_at', [req.params.machineId]);
      return rows.map(toTable);
    });

    /** JSON { name, keys } or a multipart SimaticML watch table export ("file"). */
    app.post<M & { Body: { name?: string; keys?: unknown } }>('/api/machines/:machineId/watch-tables', async (req, reply) => {
      requireUser(req);
      const machine = await getMachine(db, req.params.machineId);
      if (req.isMultipart()) return reply.status(201).send(await importTable(req, machine.id));
      const name = cleanName(req.body?.name);
      const keys = await labelled(machine.id, cleanKeys(req.body?.keys));
      return reply.status(201).send(await createTable(req, machine.id, name, keys, 'watch-table.create'));
    });

    app.post<M>('/api/machines/:machineId/watch-tables/import', async (req, reply) => {
      requireUser(req);
      const machine = await getMachine(db, req.params.machineId);
      return reply.status(201).send(await importTable(req, machine.id));
    });

    async function importTable(req: FastifyRequest, machineId: string): Promise<WatchTable> {
      const { files, fields } = await readMultipart(req);
      const file = files.find((f) => f.fieldname === 'file') ?? files[0];
      if (!file) throw badRequest('Upload the watch table export as "file"');
      const xml = file.data.toString('utf8').replace(/^﻿/, '');
      const parsed = parseWatchTableXml(xml);
      if (!parsed.entries.length) throw badRequest('No watch table entries found (expected a SimaticML watch table export)');
      const { version } = await mappingForMachine(db, versions, machineId);
      if (!version) throw badRequest('The machine has no program version to resolve the operands');
      const list: { key: string; label?: string; format?: Format }[] = [];
      const unresolved: string[] = [];
      for (const e of parsed.entries) {
        const key = keyForEntry(version.index, e);
        if (key) list.push({ key, format: e.format });
        else unresolved.push(e.name ?? e.address ?? '?');
      }
      if (!list.length) throw badRequest('None of the watch table entries matches an operand of the program');
      const name = (fields.name?.trim() || parsed.name || file.filename.replace(/\.[^.]+$/, '') || 'Imported watch table').slice(0, 200);
      const keys = await labelled(machineId, list.slice(0, MAX_WATCH_KEYS));
      return createTable(req, machineId, name, keys, 'watch-table.import', { file: file.filename, entries: parsed.entries.length, unresolved });
    }

    app.post<M & { Body: { name?: string; key?: string } }>('/api/machines/:machineId/watch-tables/from-xref', async (req, reply) => {
      requireUser(req);
      const machine = await getMachine(db, req.params.machineId);
      const name = cleanName(req.body?.name);
      const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
      if (!key) throw badRequest('key is required');
      const { version } = await mappingForMachine(db, versions, machine.id);
      if (!version) throw badRequest('The machine has no program version');
      const c = cone(version.model, key, 4);
      const list = [key, ...c.leaves.map((l) => l.key)].filter((k, i, a) => a.indexOf(k) === i).slice(0, FROM_XREF_MAX);
      const keys = await labelled(machine.id, list.map((k) => ({ key: k })));
      return reply.status(201).send(await createTable(req, machine.id, name, keys, 'watch-table.create', { fromXref: key }));
    });

    app.put<{ Params: { id: string }; Body: { name?: string; keys?: unknown } }>('/api/watch-tables/:id', async (req): Promise<WatchTable> => {
      const user = requireUser(req);
      const before = await getTable(req.params.id);
      const name = req.body?.name === undefined ? before.name : cleanName(req.body.name);
      const keys = req.body?.keys === undefined ? before.keys : await labelled(before.machineId, cleanKeys(req.body.keys));
      await db.transaction(async (tx) => {
        await tx.query('UPDATE watch_tables SET name = $2, keys = $3::jsonb, updated_at = now() WHERE id = $1', [before.id, name, JSON.stringify(keys)]);
        await audit(tx, user, 'watch-table.update', 'watch-table', before.id, `Updated watch table "${name}" (${keys.length} operands)`, { machineId: before.machineId, keys: keys.map((k) => k.key) });
      });
      return getTable(before.id);
    });

    app.delete<{ Params: { id: string } }>('/api/watch-tables/:id', async (req, reply) => {
      const user = requireUser(req);
      const t = await getTable(req.params.id);
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM watch_tables WHERE id = $1', [t.id]);
        await audit(tx, user, 'watch-table.delete', 'watch-table', t.id, `Deleted watch table "${t.name}"`, { machineId: t.machineId });
      });
      return reply.status(204).send();
    });

    // ================================================================ trends (F3)

    app.get<M>('/api/machines/:machineId/trends', async (req): Promise<TrendDef[]> => {
      requireUser(req);
      await getMachine(db, req.params.machineId);
      const { rows } = await db.query<TrendRow>('SELECT * FROM trend_defs WHERE machine_id = $1 ORDER BY created_at', [req.params.machineId]);
      return rows.map(toTrend);
    });

    app.post<M & { Body: { key?: string; samplingMs?: number; deadband?: number } }>('/api/machines/:machineId/trends', async (req, reply) => {
      const user = requireUser(req);
      const row = await requireConfig(req.params.machineId);
      const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
      if (!key) throw badRequest('key is required');
      const { map } = await mappingFor(db, versions, row);
      const m = map.get(key);
      if (!m) throw new HttpError(400, 'not-mapped', `${key} has no OPC UA node (only PLC tags and DB members can be trended)`);
      const checked = hub.syncState(row.machine_id)?.checked.get(m.nodeId);
      if (checked === false || statusOf(row).missingNodes.includes(m.nodeId)) {
        throw new HttpError(409, 'not-online', `${m.label} was not found in the PLC (${m.nodeId}); the program export and the CPU differ`);
      }
      const samplingMs = req.body?.samplingMs === undefined ? row.sampling_ms : Number(req.body.samplingMs);
      if (!Number.isInteger(samplingMs) || samplingMs < 100 || samplingMs > 3_600_000) throw badRequest('samplingMs must be a whole number of at least 100');
      const deadband = req.body?.deadband === undefined || req.body.deadband === null ? null : Number(req.body.deadband);
      if (deadband !== null && (!Number.isFinite(deadband) || deadband < 0)) throw badRequest('deadband must be a positive number');
      const exists = await db.query('SELECT 1 FROM trend_defs WHERE machine_id = $1 AND key = $2', [row.machine_id, key]);
      if (exists.rows.length) throw new HttpError(409, 'conflict', `${m.label} is already trended`);
      const id = randomUUID();
      await db.transaction(async (tx) => {
        await tx.query(
          'INSERT INTO trend_defs (id, machine_id, key, label, sampling_ms, deadband, created_by, created_by_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
          [id, row.machine_id, key, m.label, samplingMs, deadband, user.id, user.displayName],
        );
        await audit(tx, user, 'trend.create', 'trend', id, `Started trending ${m.label}`, { machineId: row.machine_id, key, nodeId: m.nodeId, samplingMs, deadband });
      });
      const { rows } = await db.query<TrendRow>('SELECT * FROM trend_defs WHERE id = $1', [id]);
      return reply.status(201).send(toTrend(rows[0]!));
    });

    app.delete<{ Params: { id: string } }>('/api/trends/:id', async (req, reply) => {
      const user = requireUser(req);
      if (!isUuid(req.params.id)) throw notFound('Trend');
      const { rows } = await db.query<TrendRow>('SELECT * FROM trend_defs WHERE id = $1', [req.params.id]);
      const t = rows[0];
      if (!t) throw notFound('Trend');
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM trend_defs WHERE id = $1', [t.id]);
        await audit(tx, user, 'trend.delete', 'trend', t.id, `Stopped trending ${t.label} (samples stay until retention)`, { machineId: t.machine_id, key: t.key });
      });
      return reply.status(204).send();
    });

    type SQ = M & { Querystring: { keys?: string; from?: string; to?: string; maxPoints?: string } };

    function sampleRange(q: SQ['Querystring']) {
      const keys = parseKeys(q.keys, 50);
      if (!keys.length) throw badRequest('keys is required');
      const to = parseTime(q.to, 'to', Date.now());
      const from = parseTime(q.from, 'from', to - 3600_000);
      if (from >= to) throw badRequest('from must be before to');
      return { keys, from, to };
    }

    app.get<SQ>('/api/machines/:machineId/samples', async (req): Promise<SampleSeries[]> => {
      requireUser(req);
      await getMachine(db, req.params.machineId);
      const { keys, from, to } = sampleRange(req.query);
      const maxPoints = Math.min(Math.max(Number(req.query.maxPoints) || 2000, 10), 20_000);
      const { map } = await mappingForMachine(db, versions, req.params.machineId);
      const out: SampleSeries[] = [];
      const fromIso = new Date(from).toISOString();
      const toIso = new Date(to).toISOString();
      for (const key of keys) {
        const label = map.get(key)?.label ?? key;
        const cnt = await db.query<{ n: string | number }>('SELECT count(*) AS n FROM samples WHERE machine_id = $1 AND key = $2 AND t >= $3 AND t <= $4', [
          req.params.machineId,
          key,
          fromIso,
          toIso,
        ]);
        const n = Number(cnt.rows[0]?.n ?? 0);
        if (n <= maxPoints) {
          const { rows } = await db.query<{ t: unknown; value: unknown }>(
            'SELECT t, value FROM samples WHERE machine_id = $1 AND key = $2 AND t >= $3 AND t <= $4 ORDER BY t, seq',
            [req.params.machineId, key, fromIso, toIso],
          );
          out.push({ key, label, points: rows.map((r) => ({ t: iso(r.t), v: pointValue(json(r.value)) })) });
          continue;
        }
        // min/max per bucket: a pulse shorter than a bucket still shows in max (or min)
        const buckets = Math.max(1, Math.floor(maxPoints / 2));
        const width = (to - from) / buckets;
        const { rows } = await db.query<{ b: number; mn: number | null; mx: number | null; av: number | null; last: unknown }>(
          `SELECT b, min(n) AS mn, max(n) AS mx, avg(n) AS av, (array_agg(value ORDER BY t DESC, seq DESC))[1] AS last
           FROM (
             SELECT floor(extract(epoch FROM (t - $3::timestamptz)) * 1000 / $5)::int AS b, t, seq, value,
               CASE jsonb_typeof(value) WHEN 'boolean' THEN CASE WHEN value = 'true'::jsonb THEN 1 ELSE 0 END
                 WHEN 'number' THEN (value #>> '{}')::float8 ELSE NULL END AS n
             FROM samples WHERE machine_id = $1 AND key = $2 AND t >= $3 AND t <= $4
           ) x GROUP BY b ORDER BY b`,
          [req.params.machineId, key, fromIso, toIso, width],
        );
        out.push({
          key,
          label,
          points: rows.map((r) => {
            const last = pointValue(json(r.last));
            const p: SampleSeries['points'][number] = { t: new Date(from + Math.min(r.b, buckets - 1) * width).toISOString(), v: typeof last === 'boolean' || r.av === null ? last : Number(r.av) };
            if (r.mn !== null) p.min = Number(r.mn);
            if (r.mx !== null) p.max = Number(r.mx);
            return p;
          }),
        });
      }
      return out;
    });

    app.get<SQ>('/api/machines/:machineId/samples.csv', async (req, reply) => {
      requireUser(req);
      const machine = await getMachine(db, req.params.machineId);
      const { keys, from, to } = sampleRange(req.query);
      const { map } = await mappingForMachine(db, versions, machine.id);
      const { rows } = await db.query<{ t: unknown; key: string; value: unknown; quality: string; server_time: unknown }>(
        `SELECT t, key, value, quality, server_time FROM samples WHERE machine_id = $1 AND key = ANY($2::text[]) AND t >= $3 AND t <= $4
         ORDER BY t, seq LIMIT 500000`,
        [machine.id, keys, new Date(from).toISOString(), new Date(to).toISOString()],
      );
      const esc = (s: string) => (/[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
      const lines = ['time,key,label,value,quality,gateway_time'];
      for (const r of rows) {
        const v = json<unknown>(r.value);
        lines.push([iso(r.t), r.key, map.get(r.key)?.label ?? r.key, v === null || v === undefined ? '' : String(v), r.quality, iso(r.server_time)].map(esc).join(','));
      }
      const fname = `samples-${machine.name.replace(/[^\w.-]+/g, '_')}-${new Date(from).toISOString().slice(0, 10)}.csv`;
      return reply.type('text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${fname}"`).send(lines.join('\r\n') + '\r\n');
    });
  };

// ---------------------------------------------------------------- rows

interface EventRow {
  seq: string | number;
  kind: 'alarm' | 'diagnostic';
  event_id: string;
  text: string;
  severity: number | null;
  state: string | null;
  hardware_id: string | null;
  source_time: unknown;
  server_time: unknown;
}

function toEvent(r: EventRow): PlcEvent {
  const e: PlcEvent = { seq: Number(r.seq), kind: r.kind, id: r.event_id, text: r.text, sourceTime: iso(r.source_time), serverTime: iso(r.server_time) };
  if (r.severity !== null) e.severity = r.severity;
  if (r.state === 'raised' || r.state === 'cleared' || r.state === 'acked') e.state = r.state;
  if (r.hardware_id) e.hardwareId = r.hardware_id;
  return e;
}

interface WatchRow {
  id: string;
  machine_id: string;
  name: string;
  keys: unknown;
  created_by_name: string;
  updated_at: unknown;
}

const toTable = (r: WatchRow): WatchTable => ({
  id: r.id,
  machineId: r.machine_id,
  name: r.name,
  keys: json<WatchTable['keys']>(r.keys) ?? [],
  createdByName: r.created_by_name,
  updatedAt: iso(r.updated_at),
});

interface TrendRow {
  id: string;
  machine_id: string;
  key: string;
  label: string;
  sampling_ms: number;
  deadband: number | null;
  created_by_name: string;
  created_at: unknown;
}

function toTrend(r: TrendRow): TrendDef {
  const t: TrendDef = { id: r.id, machineId: r.machine_id, key: r.key, label: r.label, samplingMs: r.sampling_ms, createdByName: r.created_by_name, createdAt: iso(r.created_at) };
  if (r.deadband !== null) t.deadband = Number(r.deadband);
  return t;
}

function pointValue(v: unknown): number | boolean | null {
  if (typeof v === 'boolean' || v === null) return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return null;
}

