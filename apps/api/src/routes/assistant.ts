/** R4 F11 assistant routes (contract: packages/api-contract/src/r4.ts). */
import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type {
  AssistantActivityDetail,
  AssistantActivityRow,
  AssistantConversation,
  AssistantConversationDetail,
  AssistantHoldDecision,
  AssistantQuestion,
  AssistantRating,
  AssistantSettingsInput,
  AssistantStatus,
  AssistantTrace,
  AssistantTurn,
  WatchdogSettings,
} from '@technician/api-contract';
import type { AppDeps } from '../app.js';
import { audit } from '../audit.js';
import { requireAdmin, requireUser } from '../auth.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { isUuid } from '../repo.js';
import { ask } from '../assistant/agent.js';
import type { Msg } from '../assistant/provider.js';
import { insertTurn, iso, json, toTurn, type TurnRow } from '../assistant/store.js';
import { aiSwitch } from '../assistant/approval.js';
import { approvedDescription, checkModelSettings, modelOption, modelSettings, selectableModels, type ModelSettings } from '../assistant/models.js';
import { toolNames, toolRunner, type Source } from '../assistant/tools.js';
import { builtInFlags, siteRuleFlags, type Flag, type WatchdogRule } from '../assistant/watchdog.js';
import { conversationUsage, metered, sumUsage } from '../assistant/usage.js';
import { noteBody, transcriptHtml } from '../assistant/transcript.js';

/** Questions per user per hour (cost guard); TECHNICIAN_AI_MAX_QUESTIONS_PER_HOUR. */
const perHour = Math.max(Number(process.env.TECHNICIAN_AI_MAX_QUESTIONS_PER_HOUR) || 60, 1);

export const assistantRoutes =
  ({ db, assistant, config }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    const recent = new Map<string, number[]>();

    // v0.14: background features (automations, drafts, watchdog) use the admin's default model
    if (assistant?.setDefaultModel) assistant.setDefaultModel((await modelSettings(db, assistant)).default);

    async function status(admin = false): Promise<AssistantStatus> {
      const s = await aiSwitch(db, assistant);
      const ms = assistant ? await modelSettings(db, assistant) : undefined;
      const choice = !!assistant && selectableModels(assistant).length > 1;
      return {
        available: !!assistant,
        enabled: s.enabled,
        provider: assistant && ms ? approvedDescription(assistant, ms) : null,
        tools: toolNames(),
        ...(s.providerChanged !== undefined ? { providerChanged: s.providerChanged } : {}),
        ...(s.changedAt ? { changedAt: iso(s.changedAt), changedBy: s.changedBy } : {}),
        ...(ms ? { defaultModel: ms.default } : {}),
        ...(choice && ms ? { models: ms.offered.map(modelOption) } : {}),
        ...(choice && admin ? { catalogue: selectableModels(assistant!).map(modelOption) } : {}),
      };
    }

    async function ownConversation(req: FastifyRequest, id: string) {
      const user = requireUser(req);
      if (!isUuid(id)) throw notFound('Conversation');
      const { rows } = await db.query<{ id: string; title: string; machine_id: string | null; updated_at: string | Date; hold: 'flagged' | 'stopped' | null; automation_id: string | null }>(
        'SELECT id, title, machine_id, updated_at, hold, automation_id FROM assistant_conversations WHERE id = $1 AND user_id = $2',
        [id, user.id],
      );
      if (!rows[0]) throw notFound('Conversation');
      return rows[0];
    }

    async function turn(conversationId: string, seq: number): Promise<TurnRow> {
      const { rows } = await db.query<TurnRow>('SELECT * FROM assistant_turns WHERE conversation_id = $1 AND seq = $2', [conversationId, seq]);
      if (!rows[0]) throw notFound('Answer');
      return rows[0];
    }

    async function watchdogRules(): Promise<WatchdogRule[]> {
      const { rows } = await db.query<{ watchdog: { rules: WatchdogRule[] } | string }>('SELECT watchdog FROM assistant_settings WHERE id = 1');
      return rows[0] ? json<{ rules: WatchdogRule[] }>(rows[0].watchdog).rules ?? [] : [];
    }

    app.get('/api/assistant/status', async (req) => {
      const user = requireUser(req);
      return status(user.role === 'admin');
    });

    app.put<{ Body: AssistantSettingsInput }>('/api/admin/assistant', async (req) => {
      const user = requireAdmin(req);
      const b = req.body ?? ({} as AssistantSettingsInput);
      if (typeof b.enabled !== 'boolean') throw badRequest('enabled must be true or false');
      if (b.enabled && !assistant) throw new HttpError(409, 'not-configured', 'No AI provider is configured on the server (TECHNICIAN_AI_PROVIDER)');
      const before = await aiSwitch(db, assistant);
      let models: ModelSettings | undefined;
      if (b.models !== undefined) {
        if (!assistant) throw new HttpError(409, 'not-configured', 'No AI provider is configured on the server (TECHNICIAN_AI_PROVIDER)');
        try {
          models = checkModelSettings(b.models, assistant);
        } catch (e) {
          throw badRequest((e as Error).message);
        }
      }
      const prevModels = assistant ? await modelSettings(db, assistant) : undefined;
      const modelsChanged = !!models && !!prevModels && (models.default !== prevModels.default || models.offered.join() !== prevModels.offered.join());
      // switching on, or a new set of models while on: the admin confirms again where the data goes
      const newRecipient = !!models && !!prevModels && models.offered.join() !== prevModels.offered.join();
      if (b.enabled && (!before.enabled || newRecipient) && b.acknowledgeDataTransfer !== true) {
        throw badRequest('Confirm that questions and the records the assistant reads are sent to the AI provider');
      }
      const recipient = assistant ? approvedDescription(assistant, models ?? prevModels!) : null;
      await db.query(
        `INSERT INTO assistant_settings (id, enabled, changed_by, changed_at, provider, models) VALUES (1, $1, $2, now(), $3, $4)
         ON CONFLICT (id) DO UPDATE SET enabled = $1, changed_by = $2, changed_at = now(), provider = $3, models = COALESCE($4, assistant_settings.models)`,
        [b.enabled, user.id, JSON.stringify(recipient), models ? JSON.stringify(models) : null],
      );
      if (models) assistant?.setDefaultModel?.(models.default);
      // a switch (as before), or a model change that also switched it on or off
      if (!models || b.enabled !== before.enabled) {
        await audit(db, user, b.enabled ? 'assistant.enable' : 'assistant.disable', 'assistant', null, b.enabled ? `AI assistant switched on (${recipient!.provider}, ${recipient!.model})` : 'AI assistant switched off', {
          provider: recipient,
        });
      }
      if (modelsChanged) {
        await audit(db, user, 'assistant.models', 'assistant', null, `AI models offered: ${models!.offered.join(', ')} (default ${models!.default})`, { models });
      }
      return status(true);
    });

    app.post<{ Body: AssistantQuestion }>('/api/assistant/ask', async (req): Promise<AssistantTurn> => {
      const user = requireUser(req);
      const st = await status();
      if (!assistant || !st.enabled) throw new HttpError(503, 'assistant-off', 'The assistant is not switched on');
      const b = req.body ?? ({} as AssistantQuestion);
      const question = typeof b.question === 'string' ? b.question.trim() : '';
      if (!question) throw badRequest('question is required');
      if (question.length > 2000) throw badRequest('The question is too long (2,000 characters at most)');
      // v0.14: the user's model, one of the offered ones
      const ms = await modelSettings(db, assistant);
      if (b.model !== undefined && (typeof b.model !== 'string' || !ms.offered.includes(b.model))) {
        throw badRequest(`model must be one of the offered models: ${ms.offered.join(', ')}`);
      }
      const model = b.model ?? ms.default;

      const now = Date.now();
      const times = (recent.get(user.id) ?? []).filter((t) => t > now - 3600_000);
      if (times.length >= perHour) throw new HttpError(429, 'too-many-questions', `At most ${perHour} questions an hour`);
      times.push(now);
      recent.set(user.id, times);

      const cookie = req.headers.cookie ?? '';
      let conversationId = b.conversationId;
      let history: Msg[] = [];
      let sources: Source[] = [];
      let seq = 1;
      let machineId: string | undefined;
      const earlier: string[] = [];
      if (conversationId) {
        const c = await ownConversation(req, conversationId);
        if (c.hold === 'flagged') throw new HttpError(409, 'held', 'A watchdog flagged this conversation: choose Continue or Stop first');
        if (c.hold === 'stopped') throw new HttpError(409, 'stopped', 'This conversation was stopped; start a new one');
        machineId = c.machine_id ?? undefined;
        const { rows } = await db.query<{ seq: number; messages: Msg[] | string; sources: Source[] | string; question: string }>(
          'SELECT seq, messages, sources, question FROM assistant_turns WHERE conversation_id = $1 ORDER BY seq',
          [conversationId],
        );
        for (const r of rows) {
          history.push(...json<Msg[]>(r.messages));
          earlier.push(r.question);
          seq = r.seq + 1;
        }
        // source numbers continue across the conversation: the last turn holds all of them
        if (rows.length) sources = json<Source[]>(rows[rows.length - 1]!.sources);
      } else if (b.machineId) {
        if (!isUuid(b.machineId)) throw badRequest('machineId must be a UUID');
        machineId = b.machineId;
      }

      // the machine context, read as the user (404 when outside the user's scope)
      let machine: { id: string; name: string; latestVersionId?: string; viewedVersionId?: string } | undefined;
      if (machineId) {
        const m = await app.inject({ method: 'GET', url: `/api/machines/${machineId}`, headers: { cookie } });
        if (m.statusCode === 404) throw notFound('Machine');
        if (m.statusCode === 200) {
          const v = await app.inject({ method: 'GET', url: `/api/machines/${machineId}/versions`, headers: { cookie } });
          const versions = v.statusCode === 200 ? (v.json() as { id: string }[]) : [];
          // v0.14: the version open in the machine's assistant tab, if it is one of this machine's versions
          const viewed = typeof b.versionId === 'string' && versions.some((x) => x.id === b.versionId) ? b.versionId : undefined;
          machine = { id: machineId, name: (m.json() as { name: string }).name, latestVersionId: versions[0]?.id, ...(viewed ? { viewedVersionId: viewed } : {}) };
        }
      }

      const runner = toolRunner(app, cookie, sources);
      // v0.15: the id is fixed before the first model call, so every call is recorded against this turn
      const isNew = !conversationId;
      const cid = conversationId ?? randomUUID();
      // the watchdog runs beside the answer and never delays it
      const flags: Flag[] = builtInFlags(question);
      const siteCheck = siteRuleFlags(metered(assistant, db, { feature: 'watchdog', userId: user.id, conversationId: cid, seq }, (e) => req.log.error({ err: e }, 'ai usage not recorded')), await watchdogRules(), [...earlier, question]);
      let result;
      try {
        const provider = metered(assistant, db, { feature: 'assistant', userId: user.id, conversationId: cid, seq }, (e) => req.log.error({ err: e }, 'ai usage not recorded'));
        // v0.15: the language the app is shown in now (the browser's switch), else the profile's
        const locale = b.locale === 'en' || b.locale === 'sv' ? b.locale : user.locale === 'en' ? 'en' : 'sv';
        result = await ask(provider, runner, history, { question, locale, machine, model });
      } catch (e) {
        req.log.error({ err: e }, 'assistant provider failed');
        throw new HttpError(502, 'assistant-failed', 'The AI provider did not answer. Try again later.');
      }
      const site = await siteCheck;
      flags.push(...site.flags);

      conversationId = cid;
      if (isNew) {
        await db.query('INSERT INTO assistant_conversations (id, user_id, machine_id, title) VALUES ($1, $2, $3, $4)', [
          conversationId,
          user.id,
          machine?.id ?? null,
          question.length > 80 ? question.slice(0, 77) + '...' : question,
        ]);
      }
      const row = await insertTurn(db, { conversationId, seq, question, result, runner, flags, watchdogNote: site.error });
      if (flags.length) {
        await db.query("UPDATE assistant_conversations SET hold = 'flagged' WHERE id = $1", [conversationId]);
        await audit(db, user, 'assistant.flag', 'assistant_conversation', conversationId, `Watchdog flagged a question: ${flags.map((f) => f.rule).join(', ')}`, { seq, flags });
      }
      await audit(db, user, 'assistant.ask', 'assistant_conversation', conversationId, `Asked the assistant: ${question.slice(0, 120)}`, {
        seq,
        machineId: machine?.id ?? null,
        model: result.model,
        outcome: result.stop,
        checkOk: result.check.ok,
        toolCalls: result.toolCalls,
        revisions: result.revisions,
        usage: result.usage,
        costUsd: json<AssistantTrace>(row.trace!).costUsd,
        durationMs: result.durationMs,
        flags: flags.map((f) => f.rule),
      });
      return toTurn(row, (await conversationUsage(db, conversationId)).bySeq.get(seq));
    });

    /** Continue or stop a flagged conversation; the decision is recorded. */
    app.post<{ Params: { id: string }; Body: AssistantHoldDecision }>('/api/assistant/conversations/:id/hold', async (req): Promise<AssistantConversation> => {
      const user = requireUser(req);
      const c = await ownConversation(req, req.params.id);
      const d = req.body?.decision;
      if (d !== 'continue' && d !== 'stop') throw badRequest('decision must be continue or stop');
      if (c.hold !== 'flagged') throw new HttpError(409, 'not-held', 'This conversation is not waiting for a decision');
      await db.query('UPDATE assistant_conversations SET hold = $1 WHERE id = $2', [d === 'stop' ? 'stopped' : null, c.id]);
      await audit(db, user, d === 'stop' ? 'assistant.flag.stop' : 'assistant.flag.continue', 'assistant_conversation', c.id, d === 'stop' ? 'Stopped a flagged conversation' : 'Continued a flagged conversation', {});
      const turns = await db.query<{ n: string | number }>('SELECT count(*) AS n FROM assistant_turns WHERE conversation_id = $1', [c.id]);
      return { id: c.id, title: c.title, machineId: c.machine_id ?? undefined, turns: Number(turns.rows[0]?.n ?? 0), updatedAt: iso(c.updated_at), ...(d === 'stop' ? { hold: 'stopped' as const } : {}) };
    });

    app.get('/api/admin/assistant/watchdog', async (req): Promise<WatchdogSettings> => {
      requireAdmin(req);
      return { rules: await watchdogRules() };
    });

    app.put<{ Body: WatchdogSettings }>('/api/admin/assistant/watchdog', async (req): Promise<WatchdogSettings> => {
      const user = requireAdmin(req);
      const rules = req.body?.rules;
      if (!Array.isArray(rules) || rules.length > 50) throw badRequest('rules must be a list of at most 50 rules');
      const clean = rules.map((r, i) => {
        const text = typeof r?.text === 'string' ? r.text.trim() : '';
        if (!text || text.length > 500) throw badRequest(`Rule ${i + 1}: text is required (500 characters at most)`);
        const id = typeof r.id === 'string' && /^[a-z0-9-]{1,40}$/.test(r.id) ? r.id : `rule-${i + 1}`;
        return { id, text, enabled: r.enabled !== false };
      });
      if (new Set(clean.map((r) => r.id)).size !== clean.length) throw badRequest('Rule ids must be unique');
      await db.query(
        `INSERT INTO assistant_settings (id, enabled, watchdog) VALUES (1, false, $1)
         ON CONFLICT (id) DO UPDATE SET watchdog = $1`,
        [JSON.stringify({ rules: clean })],
      );
      await audit(db, user, 'assistant.watchdog', 'assistant', null, `Watchdog rules saved (${clean.length})`, { rules: clean });
      return { rules: clean };
    });

    type ActRow = TurnRow & { display_name: string; machine_id: string | null; hold: 'flagged' | 'stopped' | null; automation_name: string | null };
    const toActivity = (r: ActRow): AssistantActivityRow => {
      const trace = r.trace ? json<AssistantTrace>(r.trace) : undefined;
      return {
        conversationId: r.conversation_id,
        seq: r.seq,
        userName: r.display_name,
        machineId: r.machine_id ?? undefined,
        question: r.question,
        createdAt: iso(r.created_at),
        outcome: r.outcome,
        model: r.model,
        toolCalls: r.tool_calls,
        failedCalls: trace?.steps.filter((s) => !s.ok).length ?? 0,
        checkOk: json<{ ok: boolean }>(r.check_result).ok,
        flags: json<Flag[]>(r.flags ?? '[]'),
        ...(r.hold ? { hold: r.hold } : {}),
        ...(r.duration_ms !== null ? { durationMs: r.duration_ms } : {}),
        ...(trace ? { costUsd: r.cost_usd } : {}),
        ...(r.automation_name ? { automationName: r.automation_name } : {}),
      };
    };
    const ACT_SQL = `SELECT t.*, u.display_name, c.machine_id, c.hold, a.name AS automation_name
      FROM assistant_turns t JOIN assistant_conversations c ON c.id = t.conversation_id JOIN users u ON u.id = c.user_id
      LEFT JOIN assistant_automations a ON a.id = c.automation_id`;

    /** Everything recorded: every question, its tool calls, flags, time and cost, for all users. */
    app.get<{ Querystring: { from?: string; to?: string; flagged?: string; userId?: string } }>('/api/admin/assistant/activity', async (req): Promise<AssistantActivityRow[]> => {
      requireAdmin(req);
      const where: string[] = [];
      const params: unknown[] = [];
      const add = (sql: string, v: unknown) => {
        params.push(v);
        where.push(sql.replace('?', `$${params.length}`));
      };
      if (req.query.from) add('t.created_at >= ?', new Date(req.query.from).toISOString());
      if (req.query.to) add('t.created_at <= ?', new Date(req.query.to).toISOString());
      if (req.query.userId && isUuid(req.query.userId)) add('c.user_id = ?', req.query.userId);
      if (req.query.flagged === 'true') where.push("t.flags <> '[]'::jsonb");
      const { rows } = await db.query<ActRow>(`${ACT_SQL} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.created_at DESC LIMIT 500`, params);
      return rows.map(toActivity);
    });

    app.get<{ Params: { cid: string; seq: string } }>('/api/admin/assistant/activity/:cid/:seq', async (req): Promise<AssistantActivityDetail> => {
      requireAdmin(req);
      if (!isUuid(req.params.cid)) throw notFound('Answer');
      const { rows } = await db.query<ActRow>(`${ACT_SQL} WHERE t.conversation_id = $1 AND t.seq = $2`, [req.params.cid, Number(req.params.seq)]);
      const r = rows[0];
      if (!r) throw notFound('Answer');
      const t = toTurn(r);
      return { ...toActivity(r), answer: r.answer, trace: t.trace, sources: json<Source[]>(r.sources) };
    });

    app.get<{ Querystring: { machineId?: string } }>('/api/assistant/conversations', async (req): Promise<AssistantConversation[]> => {
      const user = requireUser(req);
      // v0.14: ?machineId= lists only that machine's conversations (the machine's assistant tab)
      const machineFilter = req.query?.machineId;
      if (machineFilter !== undefined && !isUuid(machineFilter)) throw badRequest('machineId must be a UUID');
      const { rows } = await db.query<{ id: string; title: string; machine_id: string | null; updated_at: string | Date; turns: number | string; hold: 'flagged' | 'stopped' | null; automation_id: string | null }>(
        `SELECT c.id, c.title, c.machine_id, c.updated_at, c.hold, c.automation_id, (SELECT count(*) FROM assistant_turns t WHERE t.conversation_id = c.id) AS turns
         FROM assistant_conversations c WHERE c.user_id = $1 AND ($2::uuid IS NULL OR c.machine_id = $2::uuid) ORDER BY c.updated_at DESC LIMIT 100`,
        [user.id, machineFilter ?? null],
      );
      return rows.map((r) => ({
        id: r.id,
        title: r.title,
        machineId: r.machine_id ?? undefined,
        turns: Number(r.turns),
        updatedAt: iso(r.updated_at),
        ...(r.hold ? { hold: r.hold } : {}),
        ...(r.automation_id ? { automationId: r.automation_id } : {}),
      }));
    });

    app.get<{ Params: { id: string } }>('/api/assistant/conversations/:id', async (req): Promise<AssistantConversationDetail> => {
      const c = await ownConversation(req, req.params.id);
      const { rows } = await db.query<TurnRow>('SELECT * FROM assistant_turns WHERE conversation_id = $1 ORDER BY seq', [c.id]);
      const usage = await conversationUsage(db, c.id);
      const items = rows.map((r) => toTurn(r, usage.bySeq.get(r.seq)));
      // turns saved before v0.15 have no ledger rows: their stored model calls fill in
      const total = items.some((i) => !usage.bySeq.has(i.seq)) ? sumUsage(items.map((i) => i.usage)) : usage.total;
      return {
        id: c.id,
        title: c.title,
        machineId: c.machine_id ?? undefined,
        turns: rows.length,
        updatedAt: iso(c.updated_at),
        ...(c.hold ? { hold: c.hold } : {}),
        ...(c.automation_id ? { automationId: c.automation_id } : {}),
        items,
        ...(total ? { usage: total } : {}),
      };
    });

    app.put<{ Params: { id: string; seq: string }; Body: AssistantRating }>('/api/assistant/conversations/:id/turns/:seq/rating', async (req, reply) => {
      const c = await ownConversation(req, req.params.id);
      const b = req.body ?? ({} as AssistantRating);
      if (b.rating !== 1 && b.rating !== -1) throw badRequest('rating must be 1 or -1');
      const t = await turn(c.id, Number(req.params.seq));
      await db.query('UPDATE assistant_turns SET rating = $1, rating_comment = $2 WHERE conversation_id = $3 AND seq = $4', [
        b.rating,
        typeof b.comment === 'string' ? b.comment.slice(0, 2000) : null,
        c.id,
        t.seq,
      ]);
      return reply.code(204).send();
    });

    /** Saves an answer as a logbook note, as the user (viewers and out-of-scope machines are refused by the logbook route). */
    app.post<{ Params: { id: string; seq: string }; Body: { machineId?: string } }>('/api/assistant/conversations/:id/turns/:seq/logbook', async (req) => {
      const user = requireUser(req);
      const c = await ownConversation(req, req.params.id);
      const t = toTurn(await turn(c.id, Number(req.params.seq)));
      if (t.logbookEntryId) return { entryId: t.logbookEntryId };
      if (c.hold) throw new HttpError(409, 'held', c.hold === 'flagged' ? 'A watchdog flagged this conversation: choose Continue or Stop first' : 'This conversation was stopped');
      const machineId = req.body?.machineId ?? c.machine_id;
      if (!machineId || !isUuid(machineId)) throw badRequest('Choose the machine the note belongs to');
      if (t.outcome !== 'answer' || !t.answer) throw badRequest('Only answers can be saved');
      // v0.15: the whole conversation up to this answer, and a fixed HTML copy of it linked from the note
      const entryId = randomUUID();
      const { turns, total } = await turnsUpTo(c.id, t.seq);
      const machineName = await machineNameOf(machineId);
      const meta = { machineName, savedBy: user.displayName, savedAt: new Date(), url: conversationUrl(entryId), baseUrl: config.publicBaseUrl };
      const body = noteBody(turns, meta);
      const r = await app.inject({
        method: 'PUT',
        url: `/api/logbook/entries/${entryId}`,
        headers: { cookie: req.headers.cookie ?? '' },
        payload: { machineId, type: 'note', title: `Assistant: ${t.question.slice(0, 100)}`, body, status: 'closed' },
      });
      if (r.statusCode >= 300) {
        let msg = 'The logbook refused the note';
        try {
          msg = (r.json() as { message?: string }).message ?? msg;
        } catch {
          /* keep */
        }
        throw new HttpError(r.statusCode, 'logbook-refused', msg);
      }
      await db.query('INSERT INTO assistant_transcripts (entry_id, conversation_id, seq, html) VALUES ($1, $2, $3, $4)', [entryId, c.id, t.seq, transcriptHtml(turns, meta, total)]);
      await db.query('UPDATE assistant_turns SET logbook_entry_id = $1 WHERE conversation_id = $2 AND seq = $3', [entryId, c.id, t.seq]);
      return { entryId };
    });

    /** Questions 1..seq of a conversation with their usage, and the total over them. */
    async function turnsUpTo(conversationId: string, seq: number) {
      const { rows } = await db.query<TurnRow>('SELECT * FROM assistant_turns WHERE conversation_id = $1 AND seq <= $2 ORDER BY seq', [conversationId, seq]);
      const usage = await conversationUsage(db, conversationId);
      const turns = rows.map((r) => toTurn(r, usage.bySeq.get(r.seq)));
      return { turns, total: sumUsage(turns.map((x) => x.usage)) };
    }

    async function machineNameOf(machineId: string): Promise<string> {
      const { rows } = await db.query<{ name: string }>('SELECT name FROM machines WHERE id = $1', [machineId]);
      return rows[0]?.name ?? 'Machine';
    }

    const conversationUrl = (entryId: string) => `${config.publicBaseUrl}/api/logbook/entries/${entryId}/conversation`;

    /**
     * v0.15: the conversation behind an assistant note, for everyone who can read the note (the logbook's scope rules
     * apply to this route). The copy saved with the note; a note saved before v0.15 is shown from the conversation.
     */
    app.get<{ Params: { id: string } }>('/api/logbook/entries/:id/conversation', async (req, reply) => {
      requireUser(req);
      if (!isUuid(req.params.id)) throw notFound('Conversation');
      const send = (html: string) =>
        reply.type('text/html; charset=utf-8').header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:").send(html);
      const saved = await db.query<{ html: string }>('SELECT html FROM assistant_transcripts WHERE entry_id = $1', [req.params.id]);
      if (saved.rows[0]) return send(saved.rows[0].html);
      const old = await db.query<{ conversation_id: string; seq: number; machine_id: string; created_at: string | Date }>(
        `SELECT t.conversation_id, t.seq, e.machine_id, e.created_at FROM assistant_turns t JOIN logbook_entries e ON e.id = t.logbook_entry_id WHERE t.logbook_entry_id = $1`,
        [req.params.id],
      );
      const o = old.rows[0];
      if (!o) throw notFound('Conversation');
      const { turns, total } = await turnsUpTo(o.conversation_id, o.seq);
      const savedBy = (await db.query<{ created_by_label: string | null; display_name: string | null }>(
        'SELECT e.created_by_label, u.display_name FROM logbook_entries e LEFT JOIN users u ON u.id = e.created_by WHERE e.id = $1',
        [req.params.id],
      )).rows[0];
      return send(
        transcriptHtml(
          turns,
          { machineName: await machineNameOf(o.machine_id), savedBy: savedBy?.display_name ?? savedBy?.created_by_label ?? '', savedAt: new Date(o.created_at), url: conversationUrl(req.params.id), baseUrl: config.publicBaseUrl },
          total,
        ),
      );
    });
  };
