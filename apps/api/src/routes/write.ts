/**
 * v0.12 routes for writing values: passkeys, the per-action challenge, the machine's write setup (admin), the
 * allow-list (admin), write requests, four-eyes decisions and each user's write level (set by another admin).
 * Every change of setup and every request or decision needs the password and a passkey for exactly that action.
 */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import type {
  Passkey,
  StepUp,
  User,
  WriteAction,
  WriteAllowInput,
  WriteDecisionInput,
  WriteLevel,
  WriteOverview,
  WriteRequest,
  WriteRequestInput,
  WriteSettingsInput,
} from '@technician/api-contract';
import type { AppDeps } from '../app.js';
import { requireAdmin, requireUser } from '../auth.js';
import { audit } from '../audit.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { getMachine, isUuid } from '../repo.js';
import { actionOptions, levelAllows, originOf, passkeysOf, registerPasskey, registrationOptions, verifyStepUp, writeLevelOf } from '../write/identity.js';
import {
  allowProblems,
  checkValue,
  createRequest,
  decide,
  getRequestRow,
  listRequests,
  machineState,
  toAllow,
  userBlockers,
  writeSettings,
} from '../write/service.js';

const LEVELS: WriteLevel[] = ['none', 'plant', 'remote'];
const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : typeof v === 'number' && Number.isFinite(v) ? v : NaN);

export const writeRoutes =
  ({ db, config, versions, hub }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    const deps = { db, versions, hub };

    // the AI assistant can never take part in writing, not even read the write setup (its tool calls carry this header)
    app.addHook('onRequest', async (req) => {
      if (req.headers['x-technician-assistant']) throw new HttpError(403, 'forbidden', 'The assistant can never request, approve or set up writes');
    });

    /** Identity for one action, plus a write level that allows acting from where the request comes from. */
    async function proven(req: FastifyRequest, action: WriteAction, stepUp: StepUp | undefined, needLevel: boolean) {
      const user = requireUser(req);
      const origin = originOf(req, config);
      if (needLevel) {
        const level = await writeLevelOf(db, user.id);
        if (level === 'none') throw new HttpError(403, 'forbidden', 'You have no write right');
        if (!levelAllows(level, origin)) throw new HttpError(403, 'forbidden', 'Your write right is for the plant network only');
      }
      await verifyStepUp(db, config, user, action, stepUp);
      return { user, origin };
    }

    // ================================================================ passkeys (own)

    app.get('/api/auth/passkeys', async (req): Promise<Passkey[]> => {
      const user = requireUser(req);
      return (await db.query<{ id: string; name: string; created_at: Date | string; last_used_at: Date | string | null }>(
        'SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = $1 ORDER BY created_at',
        [user.id],
      )).rows.map((r) => ({ id: r.id, name: r.name, createdAt: new Date(r.created_at).toISOString(), ...(r.last_used_at ? { lastUsedAt: new Date(r.last_used_at).toISOString() } : {}) }));
    });

    app.post('/api/auth/passkeys/options', async (req) => registrationOptions(db, config, requireUser(req)));

    app.post<{ Body: { name?: string; password?: string; response?: unknown } }>('/api/auth/passkeys', async (req, reply) => {
      const user = requireUser(req);
      return reply.status(201).send(await registerPasskey(db, config, user, req.body ?? {}));
    });

    // removing a key needs a proof with another (or the same) key: a stolen session cannot strip the user's keys
    app.post<{ Params: { id: string }; Body: { stepUp?: StepUp } }>('/api/auth/passkeys/:id/remove', async (req) => {
      const user = requireUser(req);
      const own = (await passkeysOf(db, user.id)).find((k) => k.id === req.params.id);
      if (!own) throw notFound('Passkey');
      await verifyStepUp(db, config, user, { kind: 'settings', machineId: `passkey:${own.id}` }, req.body?.stepUp);
      await db.query('DELETE FROM passkeys WHERE id = $1 AND user_id = $2', [own.id, user.id]);
      await audit(db, user, 'passkey.remove', 'user', user.id, `Removed passkey "${own.name}"`, { credentialId: own.id });
      return { ok: true };
    });

    // ================================================================ challenge for one action

    app.post<{ Body: { action?: WriteAction } }>('/api/write/challenge', async (req) => {
      const user = requireUser(req);
      const a = req.body?.action;
      if (!a || typeof a !== 'object' || !['request', 'approve', 'reject', 'settings'].includes(a.kind)) throw badRequest('action required');
      return actionOptions(db, config, user, a);
    });

    // ================================================================ machine overview and setup

    app.get<{ Params: { machineId: string } }>('/api/machines/:machineId/write', async (req): Promise<WriteOverview> => {
      const user = requireUser(req);
      const m = await getMachine(db, req.params.machineId);
      const [st, level, keys, s] = await Promise.all([machineState(deps, m.id), writeLevelOf(db, user.id), passkeysOf(db, user.id), writeSettings(db, m.id)]);
      const origin = originOf(req, config);
      return {
        enabled: st.enabled,
        ...(st.enableKey ? { enableKey: st.enableKey } : {}),
        ...(st.enableValue !== undefined ? { enableValue: st.enableValue } : {}),
        gatewayReady: st.gatewayReady,
        allow: st.allow.map(toAllow),
        me: { level, origin, passkeys: keys.length, blockers: user.role === 'viewer' ? ['Viewers cannot write'] : userBlockers(level, origin, keys.length, st) },
        ...(s ? { changedAt: new Date(s.changed_at).toISOString(), changedBy: s.display_name ?? undefined } : {}),
      };
    });

    app.put<{ Params: { machineId: string }; Body: WriteSettingsInput & { stepUp?: StepUp } }>('/api/machines/:machineId/write', async (req) => {
      requireAdmin(req);
      const m = await getMachine(db, req.params.machineId);
      const b = req.body ?? ({} as WriteSettingsInput);
      if (typeof b.enabled !== 'boolean') throw badRequest('enabled must be true or false');
      const st = await machineState(deps, m.id);
      const enableKey = typeof b.enableKey === 'string' && b.enableKey.trim() ? b.enableKey.trim() : undefined;
      if (enableKey) {
        const node = st.nodeOf(enableKey);
        if (!node) throw badRequest('The enable bit has no PLC address in the current program version');
        if ((node.datatype ?? '').toLowerCase() !== 'bool') throw badRequest('The enable bit must be a Bool');
      }
      if (b.enabled && !enableKey) throw badRequest('Writing needs a PLC enable bit');
      // switching off never needs a proof: stopping must always be easy
      const user = b.enabled ? (await proven(req, { kind: 'settings', machineId: m.id }, b.stepUp, false)).user : requireUser(req);
      await db.query(
        `INSERT INTO write_settings (machine_id, enabled, enable_key, changed_by, changed_at) VALUES ($1,$2,$3,$4, now())
         ON CONFLICT (machine_id) DO UPDATE SET enabled = $2, enable_key = coalesce($3, write_settings.enable_key), changed_by = $4, changed_at = now()`,
        [m.id, b.enabled, enableKey ?? null, user.id],
      );
      // switching off cancels everything that is waiting
      if (!b.enabled) await db.query(`UPDATE write_requests SET status = 'cancelled', done_at = now() WHERE machine_id = $1 AND status IN ('pending', 'approved')`, [m.id]);
      await audit(db, user, b.enabled ? 'write.enable' : 'write.disable', 'machine', m.id, b.enabled ? `Switched writing on (enable bit ${enableKey})` : 'Switched writing off', {
        enableKey: enableKey ?? null,
        origin: originOf(req, config),
      });
      return { ok: true };
    });

    app.post<{ Params: { machineId: string }; Body: WriteAllowInput & { stepUp?: StepUp } }>('/api/machines/:machineId/write/allow', async (req, reply) => {
      requireAdmin(req);
      const m = await getMachine(db, req.params.machineId);
      const b = req.body ?? ({} as WriteAllowInput);
      const key = typeof b.key === 'string' ? b.key.trim() : '';
      const st = await machineState(deps, m.id);
      const node = st.nodeOf(key);
      if (!node) throw badRequest('This value has no PLC address in the current program version');
      const problems = allowProblems(st.version, key, node.datatype);
      const min = num(b.min);
      const max = num(b.max);
      const maxStep = num(b.maxStep);
      if ([min, max, maxStep].some((x) => Number.isNaN(x))) problems.push('Limits must be numbers');
      if (min !== undefined && max !== undefined && min > max) problems.push('The minimum is above the maximum');
      if (maxStep !== undefined && maxStep <= 0) problems.push('The largest single change must be above 0');
      if ((node.datatype ?? '').toLowerCase() !== 'bool' && (min === undefined || max === undefined)) problems.push('Numbers need a minimum and a maximum');
      const readback = typeof b.readbackKey === 'string' && b.readbackKey.trim() ? b.readbackKey.trim() : undefined;
      if (readback && !st.nodeOf(readback)) problems.push('The readback value has no PLC address');
      if (problems.length) throw new HttpError(422, 'not-writable', problems.join('; '));
      const { user } = await proven(req, { kind: 'settings', machineId: m.id }, b.stepUp, false);
      const id = randomUUID();
      const label = typeof b.label === 'string' && b.label.trim() ? b.label.trim().slice(0, 120) : key.replace(/^(tag|db):/, '');
      await db.query(
        `INSERT INTO write_allowlist (id, machine_id, key, label, datatype, min_value, max_value, max_step, remote_allowed, readback_key, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (machine_id, key) DO UPDATE SET label = $4, datatype = $5, min_value = $6, max_value = $7, max_step = $8, remote_allowed = $9, readback_key = $10`,
        [id, m.id, key, label, node.datatype, min ?? null, max ?? null, maxStep ?? null, b.remoteAllowed === true, readback ?? null, user.id],
      );
      await audit(db, user, 'write.allow', 'machine', m.id, `Allowed writing ${label} (${min ?? '-'}..${max ?? '-'}${b.remoteAllowed ? ', remote too' : ''})`, {
        key,
        min: min ?? null,
        max: max ?? null,
        maxStep: maxStep ?? null,
        remoteAllowed: b.remoteAllowed === true,
      });
      return reply.status(201).send((await machineState(deps, m.id)).allow.map(toAllow));
    });

    // removing from the allow-list only narrows what can be written: no proof needed
    app.delete<{ Params: { machineId: string; entryId: string } }>('/api/machines/:machineId/write/allow/:entryId', async (req) => {
      const user = requireAdmin(req);
      const m = await getMachine(db, req.params.machineId);
      if (!isUuid(req.params.entryId)) throw notFound('Entry');
      const { rows } = await db.query<{ key: string; label: string }>('DELETE FROM write_allowlist WHERE id = $1 AND machine_id = $2 RETURNING key, label', [req.params.entryId, m.id]);
      if (!rows[0]) throw notFound('Entry');
      await db.query(`UPDATE write_requests SET status = 'cancelled', done_at = now() WHERE machine_id = $1 AND key = $2 AND status IN ('pending', 'approved')`, [m.id, rows[0].key]);
      await audit(db, user, 'write.disallow', 'machine', m.id, `Removed ${rows[0].label} from the write allow-list`, { key: rows[0].key });
      return { ok: true };
    });

    // ================================================================ requests and four eyes

    app.get<{ Params: { machineId: string } }>('/api/machines/:machineId/write/requests', async (req): Promise<WriteRequest[]> => {
      requireUser(req);
      const m = await getMachine(db, req.params.machineId);
      return listRequests(db, m.id);
    });

    app.post<{ Params: { machineId: string }; Body: WriteRequestInput }>('/api/machines/:machineId/write/requests', async (req, reply) => {
      const user = requireUser(req);
      if (user.role === 'viewer') throw new HttpError(403, 'forbidden', 'Viewers cannot write');
      const m = await getMachine(db, req.params.machineId);
      const b = req.body ?? ({} as WriteRequestInput);
      const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
      if (reason.length < 5) throw badRequest('Give a reason for the change');
      if (typeof b.key !== 'string' || (typeof b.value !== 'number' && typeof b.value !== 'boolean')) throw badRequest('key and value required');
      const st = await machineState(deps, m.id);
      const origin = originOf(req, config);
      const level = await writeLevelOf(db, user.id);
      const blockers = userBlockers(level, origin, (await passkeysOf(db, user.id)).length, st);
      if (blockers.length) throw new HttpError(409, 'not-allowed', blockers.join('; '));
      const entry = checkValue(deps, m.id, st, origin, b.key, b.value);
      const proof = await proven(req, { kind: 'request', machineId: m.id, key: b.key, value: b.value }, b.stepUp, true);
      return reply.status(201).send(await createRequest(deps, proof.user, m.id, proof.origin, st, entry, b.value, reason.slice(0, 500)));
    });

    async function decision(req: FastifyRequest<{ Params: { requestId: string }; Body: WriteDecisionInput }>, approve: boolean) {
      const user: User = requireUser(req);
      if (user.role === 'viewer') throw new HttpError(403, 'forbidden', 'Viewers cannot write');
      if (!isUuid(req.params.requestId)) throw notFound('Write request');
      const r = await getRequestRow(db, req.params.requestId);
      if (!r) throw notFound('Write request');
      if (r.status !== 'pending') throw new HttpError(409, 'conflict', 'The request is no longer pending');
      // four eyes: never the person who asked
      if (r.requested_by === user.id) throw new HttpError(403, 'four-eyes', 'A second person must decide on a write request');
      const origin = originOf(req, config);
      if (approve) {
        const st = await machineState(deps, r.machine_id);
        const level = await writeLevelOf(db, user.id);
        const blockers = userBlockers(level, origin, (await passkeysOf(db, user.id)).length, st);
        if (blockers.length) throw new HttpError(409, 'not-allowed', blockers.join('; '));
        // the value is checked again now: limits, origin and the step from the current value
        checkValue(deps, r.machine_id, st, origin, r.key, typeof r.new_value === 'string' ? JSON.parse(r.new_value) : r.new_value);
      }
      const note = typeof req.body?.note === 'string' && req.body.note.trim() ? req.body.note.trim().slice(0, 500) : undefined;
      const proof = await proven(req, { kind: approve ? 'approve' : 'reject', requestId: r.id }, req.body?.stepUp, approve);
      return decide(deps, proof.user, r, proof.origin, approve, note);
    }

    app.post<{ Params: { requestId: string }; Body: WriteDecisionInput }>('/api/write/requests/:requestId/approve', (req) => decision(req, true));
    app.post<{ Params: { requestId: string }; Body: WriteDecisionInput }>('/api/write/requests/:requestId/reject', (req) => decision(req, false));

    // the requester can withdraw a request that is still waiting (no proof: it only stops a write)
    app.post<{ Params: { requestId: string } }>('/api/write/requests/:requestId/cancel', async (req) => {
      const user = requireUser(req);
      if (!isUuid(req.params.requestId)) throw notFound('Write request');
      const r = await getRequestRow(db, req.params.requestId);
      if (!r) throw notFound('Write request');
      if (r.requested_by !== user.id && user.role !== 'admin') throw new HttpError(403, 'forbidden', 'Only the requester or an admin can cancel');
      const { rows: changed } = await db.query(`UPDATE write_requests SET status = 'cancelled', done_at = now() WHERE id = $1 AND status IN ('pending', 'approved') RETURNING id`, [r.id]);
      if (!changed.length) throw new HttpError(409, 'conflict', 'The request can no longer be cancelled');
      await audit(db, user, 'write.cancel', 'machine', r.machine_id, `Cancelled writing ${r.label}`, { requestId: r.id });
      return { ok: true };
    });

    // ================================================================ write levels (admin, never for oneself)

    app.put<{ Params: { id: string }; Body: { level?: WriteLevel } }>('/api/users/:id/write-level', async (req) => {
      const admin = requireAdmin(req);
      if (!isUuid(req.params.id)) throw notFound('User');
      const level = req.body?.level;
      if (!level || !LEVELS.includes(level)) throw badRequest('level must be none, plant or remote');
      if (req.params.id === admin.id && level !== 'none') throw new HttpError(403, 'forbidden', 'Another administrator must give you a write right');
      const { rows } = await db.query<{ role: string; auth_source: string; display_name: string; write_level: WriteLevel }>(
        'SELECT role, auth_source, display_name, write_level FROM users WHERE id = $1',
        [req.params.id],
      );
      const u = rows[0];
      if (!u) throw notFound('User');
      if (level !== 'none' && u.role === 'viewer') throw badRequest('Viewers cannot get a write right');
      if (level !== 'none' && u.auth_source !== 'local') throw badRequest('Writing needs a local user with a password (not single sign-on)');
      await db.query('UPDATE users SET write_level = $2 WHERE id = $1', [req.params.id, level]);
      await audit(db, admin, 'user.write-level', 'user', req.params.id, `Write right of ${u.display_name}: ${u.write_level} -> ${level}`, { from: u.write_level, to: level });
      return { ok: true, level };
    });
  };
