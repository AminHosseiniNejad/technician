/**
 * AI-generated documents (contract: packages/api-contract/src/r4.ts). The assistant drafts from the records as the
 * admin who asks (same tools, scope and source check as a question); the draft is reviewed and edited, then
 * published as a machine document marked as AI-generated.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { AiDocumentDraft, AiDocumentDraftInput, AiDocumentDraftSummary, AiDocumentKind, AiDocumentProblem, AiDocumentPublishInput } from '@technician/api-contract';
import type { AppDeps } from '../app.js';
import { audit } from '../audit.js';
import { requireAdmin } from '../auth.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { getDocument, getMachine, isUuid } from '../repo.js';
import { ask } from '../assistant/agent.js';
import { aiSwitch } from '../assistant/approval.js';
import { toolRunner, type Source } from '../assistant/tools.js';
import { checkAnswer } from '../assistant/validate.js';
import { builtInFlags, costUsd } from '../assistant/watchdog.js';
import { metered, SUM_SQL, toUsage, type SumRow } from '../assistant/usage.js';
import { aiDocumentHtml, draftQuestion, forbiddenKind, KIND_IDS, KINDS, type Lang } from '../documents/aiDocument.js';
import { CATEGORIES } from './documents.js';

const PER_HOUR = 10;
const MAX_BODY = 200_000;

interface Row {
  id: string;
  machine_id: string;
  kind: AiDocumentKind;
  language: Lang;
  title: string;
  instructions: string | null;
  body: string;
  sources: Source[] | string;
  problems: AiDocumentProblem[] | string;
  model: string;
  cost_usd: number | null;
  edited: boolean;
  incomplete: boolean;
  document_id: string | null;
  created_at: string | Date;
  created_by_name: string | null;
}

const json = <T>(v: T | string): T => (typeof v === 'string' ? (JSON.parse(v) as T) : v);
const iso = (v: string | Date) => new Date(v).toISOString();
const SELECT = 'SELECT d.*, u.display_name AS created_by_name FROM document_drafts d LEFT JOIN users u ON u.id = d.created_by';

const summary = (r: Row): AiDocumentDraftSummary => ({
  id: r.id,
  machineId: r.machine_id,
  kind: r.kind,
  language: r.language,
  title: r.title,
  problems: json<AiDocumentProblem[]>(r.problems).length,
  createdAt: iso(r.created_at),
  createdBy: r.created_by_name ?? '',
});

const toDraft = (r: Row): AiDocumentDraft => ({
  ...summary(r),
  ...(r.instructions ? { instructions: r.instructions } : {}),
  body: r.body,
  sources: json<Source[]>(r.sources).map(({ id, tool, title, link, text }) => ({ id, tool, title, ...(link ? { link } : {}), text })),
  problems: json<AiDocumentProblem[]>(r.problems),
  model: r.model,
  costUsd: r.cost_usd,
  edited: r.edited,
  ...(r.incomplete ? { incomplete: true } : {}),
});

export const documentDraftRoutes =
  ({ db, files, assistant }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    const recent = new Map<string, number[]>();

    async function load(id: string): Promise<Row> {
      if (!isUuid(id)) throw notFound('Draft');
      const { rows } = await db.query<Row>(`${SELECT} WHERE d.id = $1`, [id]);
      if (!rows[0] || rows[0].document_id) throw notFound('Draft');
      return rows[0];
    }

    /** v0.15: the draft with the tokens and cost of writing it (drafts from before v0.15 have none recorded). */
    async function withUsage(d: AiDocumentDraft): Promise<AiDocumentDraft> {
      const { rows } = await db.query<SumRow>(`SELECT ${SUM_SQL} FROM ai_usage WHERE feature = 'document' AND ref = $1`, [d.id]);
      return rows[0] && Number(rows[0].calls) > 0 ? { ...d, usage: toUsage(rows[0]) } : d;
    }

    // on, and approved for the provider the server runs now
    const aiOn = async (): Promise<boolean> => (await aiSwitch(db, assistant)).enabled;

    app.get<{ Params: { id: string } }>('/api/machines/:id/document-drafts', async (req) => {
      requireAdmin(req);
      await getMachine(db, req.params.id);
      const { rows } = await db.query<Row>(`${SELECT} WHERE d.machine_id = $1 AND d.document_id IS NULL ORDER BY d.created_at DESC`, [req.params.id]);
      return rows.map(summary);
    });

    app.post<{ Params: { id: string }; Body: AiDocumentDraftInput }>('/api/machines/:id/document-drafts', async (req, reply) => {
      const user = requireAdmin(req);
      const m = await getMachine(db, req.params.id);
      if (!assistant || !(await aiOn())) throw new HttpError(503, 'assistant-off', 'The AI assistant is not switched on');
      const b = req.body ?? ({} as AiDocumentDraftInput);
      if (!KIND_IDS.includes(b.kind)) throw badRequest(`kind must be one of ${KIND_IDS.join(', ')}`);
      const language = (b.language ?? user.locale) as Lang;
      if (language !== 'sv' && language !== 'en') throw badRequest('language must be sv or en');
      const instructions = typeof b.instructions === 'string' ? b.instructions.trim() : '';
      if (instructions.length > 2000) throw badRequest('instructions are too long (2,000 characters at most)');
      if (b.kind === 'custom' && !instructions) throw badRequest('Say what the document should contain');
      const title = (typeof b.title === 'string' ? b.title.trim() : '') || KINDS[b.kind].title[language];
      if (title.length > 200) throw badRequest('title is too long');
      if (forbiddenKind(`${title} ${instructions}`)) {
        throw badRequest('Declarations of conformity, risk assessments and circuit diagrams are not written by AI: upload the builder’s own document');
      }
      const flags = builtInFlags(`${title}\n${instructions}`);
      if (flags.length) {
        await audit(db, user, 'document.ai-refused', 'machine', m.id, `AI document refused by the watchdog: ${flags.map((f) => f.rule).join(', ')}`, { flags, title });
        throw new HttpError(400, 'watchdog', `The AI does not write this: ${flags.map((f) => f.reason).join('; ')}`);
      }

      const now = Date.now();
      const times = (recent.get(user.id) ?? []).filter((t) => t > now - 3600_000);
      if (times.length >= PER_HOUR) throw new HttpError(429, 'too-many-drafts', `At most ${PER_HOUR} AI documents an hour`);
      times.push(now);
      recent.set(user.id, times);

      const cookie = req.headers.cookie ?? '';
      const v = await app.inject({ method: 'GET', url: `/api/machines/${m.id}/versions`, headers: { cookie } });
      const versions = v.statusCode === 200 ? (v.json() as { id: string }[]) : [];
      const sources: Source[] = [];
      const runner = toolRunner(app, cookie, sources);
      // v0.15: the id is fixed first, so every model call is recorded against this draft (also when it fails)
      const id = randomUUID();
      let result;
      try {
        result = await ask(metered(assistant, db, { feature: 'document', userId: user.id, ref: id }, (e) => req.log.error({ err: e }, 'ai usage not recorded')), runner, [], {
          question: draftQuestion(b.kind, language, title, instructions),
          locale: language,
          machine: { id: m.id, name: m.name, latestVersionId: versions[0]?.id },
        });
      } catch (e) {
        req.log.error({ err: e }, 'AI document drafting failed');
        throw new HttpError(502, 'assistant-failed', 'The AI provider did not answer. Try again later.');
      }
      if (result.stop === 'refusal' || !result.answer.trim()) {
        throw new HttpError(422, 'assistant-declined', 'The AI declined to write this document');
      }
      const cost = costUsd(result.modelSteps);
      await db.query(
        `INSERT INTO document_drafts (id, machine_id, kind, language, title, instructions, body, sources, problems, model, cost_usd, incomplete, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          id,
          m.id,
          b.kind,
          language,
          title,
          instructions || null,
          result.answer,
          JSON.stringify(runner.sources),
          JSON.stringify(result.check.problems),
          result.model,
          cost,
          result.stop !== 'answer',
          user.id,
        ],
      );
      await audit(db, user, 'document.ai-draft', 'document_draft', id, `AI drafted "${title}" for "${m.name}"`, {
        machineId: m.id,
        kind: b.kind,
        language,
        model: result.model,
        toolCalls: result.toolCalls,
        problems: result.check.problems.length,
        outcome: result.stop,
        usage: result.usage,
        costUsd: cost,
        durationMs: result.durationMs,
      });
      return reply.code(201).send(await withUsage(toDraft(await load(id))));
    });

    app.get<{ Params: { draftId: string } }>('/api/document-drafts/:draftId', async (req) => {
      requireAdmin(req);
      return withUsage(toDraft(await load(req.params.draftId)));
    });

    /** Edits are checked again against the same sources: identifiers the reviewer adds must exist in them. */
    app.put<{ Params: { draftId: string }; Body: { title?: unknown; body?: unknown } }>('/api/document-drafts/:draftId', async (req) => {
      const user = requireAdmin(req);
      const row = await load(req.params.draftId);
      const title = typeof req.body?.title === 'string' ? req.body.title.trim() : row.title;
      if (!title || title.length > 200) throw badRequest('bad title');
      const body = typeof req.body?.body === 'string' ? req.body.body.replace(/\r\n?/g, '\n') : row.body;
      if (!body.trim()) throw badRequest('The document is empty');
      if (body.length > MAX_BODY) throw badRequest('The document is too long');
      const changed = body !== row.body;
      const problems = changed ? checkAnswer(body, json<Source[]>(row.sources)).problems : json<AiDocumentProblem[]>(row.problems);
      await db.query('UPDATE document_drafts SET title = $1, body = $2, problems = $3, edited = edited OR $4, updated_at = now() WHERE id = $5', [
        title,
        body,
        JSON.stringify(problems),
        changed,
        row.id,
      ]);
      await audit(db, user, 'document.ai-edit', 'document_draft', row.id, `Edited the AI draft "${title}"`, { changedBody: changed, problems: problems.length });
      return withUsage(toDraft(await load(row.id)));
    });

    app.post<{ Params: { draftId: string }; Body: AiDocumentPublishInput }>('/api/document-drafts/:draftId/publish', async (req, reply) => {
      const user = requireAdmin(req);
      const row = await load(req.params.draftId);
      const b = req.body ?? {};
      const title = (typeof b.title === 'string' ? b.title.trim() : '') || row.title;
      if (title.length > 200) throw badRequest('title is too long');
      const category = b.category ?? KINDS[row.kind].category;
      if (!CATEGORIES.includes(category)) throw badRequest(`category must be one of ${CATEGORIES.join(', ')}`);
      if (category === 'doc' || category === 'circuit-diagram') throw badRequest('Declarations of conformity and circuit diagrams cannot be AI-generated');
      const visibility = b.visibility ?? 'internal';
      if (visibility !== 'public' && visibility !== 'internal') throw badRequest('visibility must be public or internal');
      const problems = json<AiDocumentProblem[]>(row.problems);
      if (problems.length && b.confirmUnchecked !== true) {
        throw badRequest(`${problems.length} sentence(s) failed the source check: fix them, or confirm that you publish them unverified`);
      }
      const m = await getMachine(db, row.machine_id);
      const reviewedAt = new Date().toISOString();
      const html = Buffer.from(
        aiDocumentHtml({
          title,
          language: row.language,
          body: row.body,
          model: row.model,
          machineName: m.name,
          createdAt: iso(row.created_at),
          reviewer: user.displayName,
          reviewedAt,
          edited: row.edited,
          unchecked: problems.length,
          sources: json<Source[]>(row.sources),
        }),
        'utf8',
      );
      const sha256 = await files.put(html);
      const docId = randomUUID();
      const slug = title.toLowerCase().replace(/[^a-z0-9åäö]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'document';
      await db.transaction(async (tx) => {
        const { rows: n } = await tx.query<{ next: number }>(
          'SELECT coalesce(max(version), 0) + 1 AS next FROM documents WHERE machine_id = $1 AND lower(title) = lower($2) AND deleted_at IS NULL',
          [row.machine_id, title],
        );
        await tx.query(
          `INSERT INTO documents (id, machine_id, title, category, visibility, file_name, content_type, bytes, sha256, version, created_by, ai_generated, ai_model, reviewed_by)
           VALUES ($1, $2, $3, $4, $5, $6, 'text/html', $7, $8, $9, $10, true, $11, $10)`,
          [docId, row.machine_id, title, category, visibility, `${slug}.html`, html.length, sha256, n[0]!.next, user.id, row.model],
        );
        await tx.query('UPDATE document_drafts SET document_id = $1, updated_at = now() WHERE id = $2', [docId, row.id]);
        await audit(tx, user, 'document.ai-publish', 'document', docId, `Published the AI-generated document "${title}" version ${n[0]!.next}`, {
          machineId: row.machine_id,
          draftId: row.id,
          model: row.model,
          category,
          visibility,
          edited: row.edited,
          uncheckedSentences: problems.length,
          bodySha256: createHash('sha256').update(row.body).digest('hex'),
          sha256,
        });
      });
      return reply.code(201).send(await getDocument(db, docId));
    });

    app.delete<{ Params: { draftId: string } }>('/api/document-drafts/:draftId', async (req, reply) => {
      const user = requireAdmin(req);
      const row = await load(req.params.draftId);
      await db.query('DELETE FROM document_drafts WHERE id = $1', [row.id]);
      await audit(db, user, 'document.ai-discard', 'document_draft', row.id, `Discarded the AI draft "${row.title}"`, { machineId: row.machine_id });
      return reply.code(204).send();
    });
  };
