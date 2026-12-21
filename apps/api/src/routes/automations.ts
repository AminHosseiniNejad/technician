/**
 * Unattended assistant runs (v0.10): started by the clock, by a PLC alarm the gateway records, or by another
 * system through a webhook. The instruction is written in advance; the event is handed over as data; each
 * automation names the tools it may use and has a fixed step limit. A run reads and reports, nothing else: the
 * report is a conversation of the automation's owner, listed with its trigger and outcome.
 */
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { AssistantAutomation, AutomationInput, AutomationRun, AutomationTrigger } from '@tagzon/api-contract';
import type { AppDeps } from '../app.js';
import { audit } from '../audit.js';
import { createSession, logout, requireAdmin, SESSION_COOKIE, tokenHash, toUser } from '../auth.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { isUuid } from '../repo.js';
import { ask } from '../assistant/agent.js';
import { plcAlarms, type RaisedAlarm } from '../assistant/events.js';
import type { AssistantProvider } from '../assistant/provider.js';
import { insertTurn, iso, json } from '../assistant/store.js';
import { metered } from '../assistant/usage.js';
import { aiSwitch } from '../assistant/approval.js';
import { toolNames, toolRunner } from '../assistant/tools.js';
import type { Db } from '../db.js';

interface AutoRow {
  id: string;
  name: string;
  machine_id: string | null;
  owner_id: string;
  trigger: AutomationTrigger | string;
  instruction: string;
  tools: string[] | string | null;
  max_tool_calls: number;
  enabled: boolean;
  hook_token_hash: string | null;
  last_fired_at: string | Date | null;
  created_at: string | Date;
  owner_name?: string;
  last_run_at?: string | Date | null;
  last_run_status?: AutomationRun['status'] | null;
}
interface RunRow {
  id: string;
  automation_id: string;
  trigger: string;
  event: unknown;
  status: AutomationRun['status'];
  conversation_id: string | null;
  error: string | null;
  started_at: string | Date;
  finished_at: string | Date | null;
}

const toRun = (r: RunRow): AutomationRun => ({
  id: r.id,
  automationId: r.automation_id,
  trigger: r.trigger,
  ...(r.event !== null && r.event !== undefined ? { event: json(r.event as string) } : {}),
  status: r.status,
  ...(r.conversation_id ? { conversationId: r.conversation_id } : {}),
  ...(r.error ? { error: r.error } : {}),
  startedAt: iso(r.started_at),
  ...(r.finished_at ? { finishedAt: iso(r.finished_at) } : {}),
});

const toAutomation = (r: AutoRow): AssistantAutomation => ({
  id: r.id,
  name: r.name,
  machineId: r.machine_id,
  trigger: json<AutomationTrigger>(r.trigger),
  instruction: r.instruction,
  tools: r.tools === null ? null : json<string[]>(r.tools),
  maxToolCalls: r.max_tool_calls,
  enabled: r.enabled,
  ownerName: r.owner_name ?? '',
  createdAt: iso(r.created_at),
  ...(r.last_run_at ? { lastRun: { at: iso(r.last_run_at), status: r.last_run_status! } } : {}),
});

const SELECT = `SELECT a.*, u.display_name AS owner_name,
  (SELECT started_at FROM assistant_runs r WHERE r.automation_id = a.id ORDER BY started_at DESC LIMIT 1) AS last_run_at,
  (SELECT status FROM assistant_runs r WHERE r.automation_id = a.id ORDER BY started_at DESC LIMIT 1) AS last_run_status
  FROM assistant_automations a JOIN users u ON u.id = a.owner_id`;

function cleanInput(b: AutomationInput | undefined, machineCheck: boolean): Required<Omit<AutomationInput, 'machineId'>> & { machineId: string | null } {
  if (!b || typeof b !== 'object') throw badRequest('Body required');
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > 120) throw badRequest('name is required (120 characters at most)');
  const instruction = typeof b.instruction === 'string' ? b.instruction.trim() : '';
  if (!instruction || instruction.length > 2000) throw badRequest('instruction is required (2,000 characters at most)');
  const t = b.trigger as AutomationTrigger | undefined;
  let trigger: AutomationTrigger;
  if (t?.kind === 'schedule') {
    if (typeof t.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(t.time)) throw badRequest('trigger.time must be HH:MM');
    const days = Array.isArray(t.days) ? [...new Set(t.days.map(Number))].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort() : [];
    if (!days.length) throw badRequest('trigger.days must name at least one weekday (1 = Monday)');
    trigger = { kind: 'schedule', time: t.time, days };
  } else if (t?.kind === 'plc-alarm') {
    trigger = { kind: 'plc-alarm', ...(typeof t.match === 'string' && t.match.trim() ? { match: t.match.trim().slice(0, 200) } : {}) };
  } else if (t?.kind === 'webhook') trigger = { kind: 'webhook' };
  else throw badRequest('trigger.kind must be schedule, plc-alarm or webhook');
  const machineId = b.machineId ?? null;
  if (machineId !== null && !isUuid(machineId)) throw badRequest('machineId must be a UUID');
  if (machineCheck && trigger.kind === 'plc-alarm' && !machineId) throw badRequest('A plc-alarm trigger needs a machine');
  let tools: string[] | null = null;
  if (Array.isArray(b.tools)) {
    const known = new Set(toolNames());
    const bad = b.tools.filter((x) => !known.has(x));
    if (bad.length) throw badRequest(`Unknown tools: ${bad.join(', ')}`);
    tools = [...new Set(b.tools)];
    if (!tools.length) throw badRequest('Name at least one tool, or none to allow all read tools');
  }
  const maxToolCalls = Math.min(Math.max(Number(b.maxToolCalls) || 20, 1), 40);
  return { name, machineId, trigger, instruction, tools, maxToolCalls, enabled: b.enabled !== false };
}

const MAX_CONCURRENT = 2;
let running = 0;

/** One run, as the automation's owner, through a session that lives only for the run. */
export async function runAutomation(
  deps: { db: Db; app: FastifyInstance; provider: AssistantProvider | undefined },
  a: AutoRow,
  trigger: string,
  event?: unknown,
  runId: string = randomUUID(),
): Promise<AutomationRun> {
  const { db, app, provider } = deps;
  await db.query('INSERT INTO assistant_runs (id, automation_id, trigger, event, status) VALUES ($1, $2, $3, $4, $5)', [
    runId,
    a.id,
    trigger,
    event === undefined ? null : JSON.stringify(event),
    'running',
  ]);
  const finish = async (status: 'done' | 'failed', extra: { conversationId?: string; error?: string }) => {
    const { rows } = await db.query<RunRow>('UPDATE assistant_runs SET status = $2, conversation_id = $3, error = $4, finished_at = now() WHERE id = $1 RETURNING *', [
      runId,
      status,
      extra.conversationId ?? null,
      extra.error ?? null,
    ]);
    return toRun(rows[0]!);
  };
  const st = await aiSwitch(db, provider);
  if (!provider || !st.enabled)
    return finish('failed', { error: st.providerChanged !== undefined ? 'The AI provider changed: an admin must approve the new one' : 'The assistant is not switched on' });
  const owner = (await db.query<{ id: string; username: string; display_name: string; role: 'admin' | 'technician' | 'viewer'; locale: 'sv' | 'en'; disabled: boolean }>('SELECT * FROM users WHERE id = $1', [a.owner_id])).rows[0];
  if (!owner || owner.disabled) return finish('failed', { error: 'The owner of the automation is disabled' });
  if (running >= MAX_CONCURRENT) return finish('failed', { error: 'Too many runs at the same time; skipped' });
  running++;
  const token = await createSession(db, owner.id, 1);
  const cookie = `${SESSION_COOKIE}=${token}`;
  try {
    let machine: { id: string; name: string; latestVersionId?: string } | undefined;
    if (a.machine_id) {
      const m = await app.inject({ method: 'GET', url: `/api/machines/${a.machine_id}`, headers: { cookie } });
      if (m.statusCode !== 200) return await finish('failed', { error: 'The machine is gone or outside the owner\'s access' });
      const v = await app.inject({ method: 'GET', url: `/api/machines/${a.machine_id}/versions`, headers: { cookie } });
      machine = { id: a.machine_id, name: (m.json() as { name: string }).name, latestVersionId: v.statusCode === 200 ? (v.json() as { id: string }[])[0]?.id : undefined };
    }
    const tools = a.tools === null ? undefined : json<string[]>(a.tools);
    const runner = toolRunner(app, cookie, [], tools);
    // v0.15: the report's conversation id is fixed first, so every model call is recorded against it
    const conversationId = randomUUID();
    const result = await ask(metered(provider, db, { feature: 'automation', userId: owner.id, conversationId, seq: 1, ref: a.id }), runner, [], {
      question: a.instruction,
      locale: owner.locale === 'en' ? 'en' : 'sv',
      machine,
      unattended: { automation: a.name, trigger, event },
      maxToolCalls: a.max_tool_calls,
    });
    await db.query('INSERT INTO assistant_conversations (id, user_id, machine_id, title, automation_id) VALUES ($1, $2, $3, $4, $5)', [
      conversationId,
      owner.id,
      machine?.id ?? null,
      `${a.name} · ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`.slice(0, 120),
      a.id,
    ]);
    await insertTurn(db, { conversationId, seq: 1, question: a.instruction, result, runner, flags: [] });
    await audit(db, toUser(owner), 'assistant.run', 'assistant_automation', a.id, `Automation "${a.name}" ran (${trigger})`, {
      runId,
      conversationId,
      outcome: result.stop,
      checkOk: result.check.ok,
      toolCalls: result.toolCalls,
    });
    return await finish('done', { conversationId });
  } catch (e) {
    return await finish('failed', { error: `The run failed: ${(e as Error).message}`.slice(0, 500) });
  } finally {
    running--;
    await logout(db, token);
  }
}

const words = (s: string) => s.toLowerCase().split(/\s+/).filter(Boolean);

export const automationRoutes =
  ({ db, assistant }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    const deps = { db, app, provider: assistant };
    const fire = (a: AutoRow, trigger: string, event?: unknown) =>
      void runAutomation(deps, a, trigger, event).catch((e) => app.log.error({ err: e, automation: a.id }, 'automation run failed'));

    async function get(id: string): Promise<AutoRow> {
      if (!isUuid(id)) throw notFound('Automation');
      const { rows } = await db.query<AutoRow>(`${SELECT} WHERE a.id = $1`, [id]);
      if (!rows[0]) throw notFound('Automation');
      return rows[0];
    }

    async function checkMachine(cookie: string, machineId: string | null) {
      if (!machineId) return;
      const m = await app.inject({ method: 'GET', url: `/api/machines/${machineId}`, headers: { cookie } });
      if (m.statusCode !== 200) throw notFound('Machine');
    }

    app.get('/api/admin/assistant/automations', async (req): Promise<AssistantAutomation[]> => {
      requireAdmin(req);
      const { rows } = await db.query<AutoRow>(`${SELECT} ORDER BY a.created_at`);
      return rows.map(toAutomation);
    });

    app.post<{ Body: AutomationInput }>('/api/admin/assistant/automations', async (req, reply): Promise<AssistantAutomation> => {
      const user = requireAdmin(req);
      const b = cleanInput(req.body, true);
      await checkMachine(req.headers.cookie ?? '', b.machineId);
      const id = randomUUID();
      const token = b.trigger.kind === 'webhook' ? randomBytes(24).toString('base64url') : undefined;
      await db.query(
        `INSERT INTO assistant_automations (id, name, machine_id, owner_id, trigger, instruction, tools, max_tool_calls, enabled, hook_token_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [id, b.name, b.machineId, user.id, JSON.stringify(b.trigger), b.instruction, b.tools === null ? null : JSON.stringify(b.tools), b.maxToolCalls, b.enabled, token ? tokenHash(token) : null],
      );
      await audit(db, user, 'assistant.automation.create', 'assistant_automation', id, `Automation "${b.name}" created (${b.trigger.kind})`, { ...b });
      reply.code(201);
      return { ...toAutomation(await get(id)), ...(token ? { hookToken: token } : {}) };
    });

    app.put<{ Params: { id: string }; Body: AutomationInput }>('/api/admin/assistant/automations/:id', async (req): Promise<AssistantAutomation> => {
      const user = requireAdmin(req);
      const a = await get(req.params.id);
      const b = cleanInput(req.body, true);
      await checkMachine(req.headers.cookie ?? '', b.machineId);
      const needsToken = b.trigger.kind === 'webhook' && !a.hook_token_hash;
      const token = needsToken ? randomBytes(24).toString('base64url') : undefined;
      await db.query(
        `UPDATE assistant_automations SET name = $2, machine_id = $3, trigger = $4, instruction = $5, tools = $6, max_tool_calls = $7, enabled = $8,
           hook_token_hash = CASE WHEN $9::text IS NOT NULL THEN $9 WHEN $10 THEN hook_token_hash ELSE NULL END, updated_at = now() WHERE id = $1`,
        [a.id, b.name, b.machineId, JSON.stringify(b.trigger), b.instruction, b.tools === null ? null : JSON.stringify(b.tools), b.maxToolCalls, b.enabled, token ? tokenHash(token) : null, b.trigger.kind === 'webhook'],
      );
      await audit(db, user, 'assistant.automation.update', 'assistant_automation', a.id, `Automation "${b.name}" changed`, { ...b });
      return { ...toAutomation(await get(a.id)), ...(token ? { hookToken: token } : {}) };
    });

    app.delete<{ Params: { id: string } }>('/api/admin/assistant/automations/:id', async (req, reply) => {
      const user = requireAdmin(req);
      const a = await get(req.params.id);
      // runs and their reports stay as conversations; the run list goes with the automation
      await db.query('UPDATE assistant_conversations SET automation_id = NULL WHERE automation_id = $1', [a.id]);
      await db.query('DELETE FROM assistant_automations WHERE id = $1', [a.id]);
      await audit(db, user, 'assistant.automation.delete', 'assistant_automation', a.id, `Automation "${a.name}" deleted`, {});
      return reply.code(204).send();
    });

    app.post<{ Params: { id: string } }>('/api/admin/assistant/automations/:id/rotate-token', async (req) => {
      const user = requireAdmin(req);
      const a = await get(req.params.id);
      if (json<AutomationTrigger>(a.trigger).kind !== 'webhook') throw badRequest('Only webhook automations have a token');
      const token = randomBytes(24).toString('base64url');
      await db.query('UPDATE assistant_automations SET hook_token_hash = $2 WHERE id = $1', [a.id, tokenHash(token)]);
      await audit(db, user, 'assistant.automation.token', 'assistant_automation', a.id, `New webhook token for "${a.name}"`, {});
      return { hookToken: token };
    });

    /** Runs now and waits for the report (for trying an automation out). */
    app.post<{ Params: { id: string } }>('/api/admin/assistant/automations/:id/run', async (req): Promise<AutomationRun> => {
      const user = requireAdmin(req);
      const a = await get(req.params.id);
      return runAutomation(deps, a, `run now by ${user.displayName}`);
    });

    app.get<{ Params: { id: string } }>('/api/admin/assistant/automations/:id/runs', async (req): Promise<AutomationRun[]> => {
      requireAdmin(req);
      const a = await get(req.params.id);
      const { rows } = await db.query<RunRow>('SELECT * FROM assistant_runs WHERE automation_id = $1 ORDER BY started_at DESC LIMIT 100', [a.id]);
      return rows.map(toRun);
    });

    /** Another system starts a run. No session: the hook token is the credential. */
    app.post<{ Params: { id: string }; Body: { event?: unknown } }>('/api/assistant/hooks/:id', { bodyLimit: 64 * 1024 }, async (req, reply) => {
      // v0.21: callers set up before the rename to Tagzon still send x-technician-hook-token
      const given = String(req.headers['x-tagzon-hook-token'] ?? req.headers['x-technician-hook-token'] ?? '');
      const a = isUuid(req.params.id) ? (await db.query<AutoRow>(`${SELECT} WHERE a.id = $1`, [req.params.id])).rows[0] : undefined;
      const ok =
        !!a?.hook_token_hash &&
        given.length > 0 &&
        timingSafeEqual(Buffer.from(tokenHash(given), 'hex'), Buffer.from(a.hook_token_hash, 'hex')) &&
        json<AutomationTrigger>(a.trigger).kind === 'webhook';
      if (!a || !ok) throw new HttpError(401, 'unauthorized', 'Unknown automation or wrong token');
      if (!a.enabled) throw new HttpError(409, 'disabled', 'The automation is switched off');
      const recent = await db.query<{ n: string | number }>("SELECT count(*) AS n FROM assistant_runs WHERE automation_id = $1 AND started_at > now() - interval '1 hour'", [a.id]);
      if (Number(recent.rows[0]?.n ?? 0) >= 20) throw new HttpError(429, 'too-many-runs', 'At most 20 runs an hour');
      const event = req.body?.event;
      if (event !== undefined && JSON.stringify(event).length > 16_000) throw badRequest('event too large');
      const runId = randomUUID();
      // answer at once; the run goes on in the background
      void runAutomation(deps, a, 'webhook', event, runId).catch((e) => app.log.error({ err: e }, 'webhook run failed'));
      return reply.code(202).send({ accepted: true, runId });
    });

    if (process.env.TAGZON_AI_AUTOMATIONS?.toLowerCase() === 'off') return;

    // the clock: every 30 s, automations whose HH:MM and weekday match fire once
    let lastMinute = '';
    const tick = async () => {
      const now = new Date();
      const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      if (hm === lastMinute) return;
      lastMinute = hm;
      const day = ((now.getDay() + 6) % 7) + 1;
      const { rows } = await db.query<AutoRow>(
        `${SELECT} WHERE a.enabled AND a.trigger->>'kind' = 'schedule' AND a.trigger->>'time' = $1 AND (a.last_fired_at IS NULL OR a.last_fired_at < now() - interval '2 minutes')`,
        [hm],
      );
      for (const a of rows) {
        if (!(json<AutomationTrigger>(a.trigger) as { days: number[] }).days.includes(day)) continue;
        await db.query('UPDATE assistant_automations SET last_fired_at = now() WHERE id = $1', [a.id]);
        fire(a, `schedule ${hm}`);
      }
    };
    const timer = setInterval(() => void tick().catch((e) => app.log.error({ err: e }, 'automation clock failed')), 30_000);
    timer.unref();

    // PLC alarms: one run per automation per 10 minutes at most (an alarm storm is one report)
    const onAlarm = (e: RaisedAlarm) =>
      void (async () => {
        const { rows } = await db.query<AutoRow>(
          `${SELECT} WHERE a.enabled AND a.trigger->>'kind' = 'plc-alarm' AND a.machine_id = $1 AND (a.last_fired_at IS NULL OR a.last_fired_at < now() - interval '10 minutes')`,
          [e.machineId],
        );
        for (const a of rows) {
          const match = (json<AutomationTrigger>(a.trigger) as { match?: string }).match;
          if (match && !words(match).every((w) => e.text.toLowerCase().includes(w))) continue;
          await db.query('UPDATE assistant_automations SET last_fired_at = now() WHERE id = $1', [a.id]);
          fire(a, `PLC alarm ${e.id}`, { alarm: e });
        }
      })().catch((err) => app.log.error({ err }, 'automation alarm trigger failed'));
    plcAlarms.on('raised', onAlarm);
    app.addHook('onClose', async () => {
      clearInterval(timer);
      plcAlarms.off('raised', onAlarm);
    });
  };
