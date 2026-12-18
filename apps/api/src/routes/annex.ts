/** R4 F6 maintenance annex routes (contract: packages/api-contract/src/r4.ts). */
import { createHash, randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { AnnexParagraph, AnnexRole, AnnexSection, AnnexSignInput, AnnexSignature, AnnexSummary, MaintenanceAnnex } from '@technician/api-contract';
import type { AppDeps } from '../app.js';
import { audit, canonicalJson } from '../audit.js';
import { requireUser, verifyPassword } from '../auth.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { getMachine, isUuid } from '../repo.js';
import { qrLabelSvg } from '../qr.js';
import { buildSections, checkParagraph, takeSnapshot, type Lang } from '../annex/build.js';
import { annexHtml } from '../annex/html.js';
import type { Source } from '../assistant/tools.js';
import { aiSwitch } from '../assistant/approval.js';
import { metered } from '../assistant/usage.js';

const ROLES: AnnexRole[] = ['author', 'technical', 'safety', 'approver'];

interface Row {
  id: string;
  machine_id: string;
  version_id: string;
  version_seq: number;
  language: Lang;
  status: MaintenanceAnnex['status'];
  round: number;
  sections: AnnexSection[] | string;
  sources: Source[] | string;
  model: string | null;
  content_hash: string;
  document_id: string | null;
  created_at: string | Date;
  created_by_name: string | null;
  created_by: string | null;
  latest_version: string | null;
}

const json = <T>(v: T | string): T => (typeof v === 'string' ? (JSON.parse(v) as T) : v);
const iso = (v: string | Date) => new Date(v).toISOString();
export const contentHash = (versionId: string, language: string, sections: AnnexSection[]) =>
  createHash('sha256').update(canonicalJson({ versionId, language, sections })).digest('hex');

const SELECT = `SELECT a.*, v.seq AS version_seq, u.display_name AS created_by_name,
  (SELECT id FROM program_versions WHERE machine_id = a.machine_id ORDER BY seq DESC LIMIT 1) AS latest_version
  FROM maintenance_annexes a JOIN program_versions v ON v.id = a.version_id LEFT JOIN users u ON u.id = a.created_by`;

export const annexRoutes =
  ({ db, files, assistant, config }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    const summary = (r: Row): AnnexSummary => ({
      id: r.id,
      machineId: r.machine_id,
      versionId: r.version_id,
      versionSeq: r.version_seq,
      language: r.language,
      status: r.status,
      stale: !!r.latest_version && r.latest_version !== r.version_id,
      createdAt: iso(r.created_at),
      createdBy: r.created_by_name ?? '',
    });

    async function load(id: string): Promise<{ row: Row; annex: MaintenanceAnnex }> {
      if (!isUuid(id)) throw notFound('Annex');
      const { rows } = await db.query<Row>(`${SELECT} WHERE a.id = $1`, [id]);
      const row = rows[0];
      if (!row) throw notFound('Annex');
      const sigs = await db.query<{ role: AnnexRole; user_id: string; display_name: string; decision: 'approve' | 'reject'; comment: string | null; signed_at: string | Date; content_hash: string }>(
        'SELECT * FROM annex_signatures WHERE annex_id = $1 AND round = $2 ORDER BY signed_at',
        [id, row.round],
      );
      const sections = json<AnnexSection[]>(row.sections);
      return {
        row,
        annex: {
          ...summary(row),
          sections,
          sources: json<Source[]>(row.sources).map(({ id: sid, title, text }) => ({ id: sid, title, text })),
          ...(row.model ? { model: row.model } : {}),
          aiGenerated: sections.some((s) => s.paragraphs.some((p) => p.origin === 'ai')),
          contentHash: row.content_hash,
          signatures: sigs.rows.map(
            (s): AnnexSignature => ({
              role: s.role,
              userId: s.user_id,
              displayName: s.display_name,
              decision: s.decision,
              ...(s.comment ? { comment: s.comment } : {}),
              signedAt: iso(s.signed_at),
              contentHash: s.content_hash,
            }),
          ),
          ...(row.document_id ? { documentId: row.document_id } : {}),
        },
      };
    }

    // on, and approved for the provider the server runs now
    const aiOn = async (): Promise<boolean> => (await aiSwitch(db, assistant)).enabled;

    app.get<{ Params: { id: string } }>('/api/machines/:id/annexes', async (req) => {
      requireUser(req);
      await getMachine(db, req.params.id);
      const { rows } = await db.query<Row>(`${SELECT} WHERE a.machine_id = $1 ORDER BY a.created_at DESC`, [req.params.id]);
      return rows.map(summary);
    });

    app.post<{ Params: { id: string }; Body: { language?: string; versionId?: string } }>('/api/machines/:id/annexes', async (req, reply) => {
      const user = requireUser(req);
      const m = await getMachine(db, req.params.id);
      const language = (req.body?.language ?? user.locale) as Lang;
      if (language !== 'sv' && language !== 'en') throw badRequest('language must be sv or en');
      const { rows: vs } = await db.query<{ id: string }>(
        req.body?.versionId ? 'SELECT id FROM program_versions WHERE machine_id = $1 AND id = $2' : 'SELECT id FROM program_versions WHERE machine_id = $1 ORDER BY seq DESC LIMIT 1',
        req.body?.versionId ? [m.id, req.body.versionId] : [m.id],
      );
      if (!vs[0]) throw badRequest('The machine has no program version to describe');
      const cookie = req.headers.cookie ?? '';
      const get = async (url: string) => {
        const r = await app.inject({ method: 'GET', url, headers: { cookie } });
        if (r.statusCode >= 400) throw new Error(`${url}: ${r.statusCode}`);
        return r.json();
      };
      const snap = await takeSnapshot(get, m.id, vs[0].id);
      // v0.15: the id is fixed first, so every model call is recorded against this annex
      const id = randomUUID();
      let built;
      try {
        const provider = assistant && (await aiOn()) ? metered(assistant, db, { feature: 'annex', userId: user.id, ref: id }, (e) => req.log.error({ err: e }, 'ai usage not recorded')) : undefined;
        built = await buildSections(snap, language, provider);
      } catch (e) {
        req.log.error({ err: e }, 'annex drafting failed');
        throw new HttpError(502, 'assistant-failed', 'The AI provider did not answer. Try again later.');
      }
      const hash = contentHash(vs[0].id, language, built.sections);
      await db.query(
        `INSERT INTO maintenance_annexes (id, machine_id, version_id, language, sections, sources, model, content_hash, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [id, m.id, vs[0].id, language, JSON.stringify(built.sections), JSON.stringify(snap.sources), built.model ?? null, hash, user.id],
      );
      await audit(db, user, 'annex.create', 'maintenance_annex', id, `Drafted a maintenance annex (${language}) for "${m.name}"`, {
        machineId: m.id,
        versionId: vs[0].id,
        model: built.model ?? null,
        contentHash: hash,
      });
      return reply.code(201).send((await load(id)).annex);
    });

    app.get<{ Params: { annexId: string } }>('/api/annexes/:annexId', async (req) => {
      requireUser(req);
      return (await load(req.params.annexId)).annex;
    });

    /** Editing reopens a rejected annex as a new draft round; approved and in-review annexes are frozen. */
    app.put<{ Params: { annexId: string; sectionId: string }; Body: { paragraphs?: { text?: unknown; sources?: unknown; safety?: unknown }[] } }>(
      '/api/annexes/:annexId/sections/:sectionId',
      async (req) => {
        const user = requireUser(req);
        const { row, annex } = await load(req.params.annexId);
        if (annex.status === 'approved' || annex.status === 'in-review') throw new HttpError(409, 'conflict', 'This annex is in review or approved and cannot be changed; draft a new one');
        const section = annex.sections.find((s) => s.id === req.params.sectionId);
        if (!section) throw notFound('Section');
        if (section.kind === 'fixed') throw badRequest('Tables come from the records and cannot be edited');
        const input = req.body?.paragraphs;
        if (!Array.isArray(input) || input.length > 200) throw badRequest('paragraphs must be a list');
        const sources = json<Source[]>(row.sources);
        const old = new Map(section.paragraphs.map((p) => [p.text, p]));
        section.paragraphs = input
          .filter((p) => typeof p.text === 'string' && p.text.trim())
          .map((p): AnnexParagraph => {
            const text = String(p.text).trim().slice(0, 5000);
            const kept = old.get(text);
            if (kept) return kept; // unchanged AI or human paragraph keeps its origin
            const ids = Array.isArray(p.sources) ? p.sources.filter((x): x is string => typeof x === 'string') : [];
            const para: AnnexParagraph = { text, sources: ids, safety: p.safety === true, origin: 'human', editedBy: user.displayName };
            // people may write without sources; identifiers they cite are still checked
            return section.kind === 'manual' ? para : ids.length ? checkParagraph(para, sources) : { ...para, safety: para.safety || checkParagraph(para, sources).safety };
          });
        const hash = contentHash(annex.versionId, annex.language, annex.sections);
        const reopen = annex.status === 'rejected';
        await db.query(
          `UPDATE maintenance_annexes SET sections = $1, content_hash = $2, status = 'draft', round = round + $3, updated_at = now() WHERE id = $4`,
          [JSON.stringify(annex.sections), hash, reopen ? 1 : 0, annex.id],
        );
        await audit(db, user, 'annex.edit', 'maintenance_annex', annex.id, `Edited section "${section.title}"`, { sectionId: section.id, contentHash: hash });
        return (await load(annex.id)).annex;
      },
    );

    app.post<{ Params: { annexId: string } }>('/api/annexes/:annexId/submit', async (req) => {
      const user = requireUser(req);
      const { annex } = await load(req.params.annexId);
      if (annex.status !== 'draft') throw new HttpError(409, 'conflict', 'Only a draft can be sent for review');
      const missing = annex.sections.filter((s) => s.kind === 'manual' && !s.paragraphs.length).map((s) => s.title);
      if (missing.length) throw badRequest(`Write these sections first: ${missing.join(', ')}`);
      const bad = annex.sections.filter((s) => s.paragraphs.some((p) => p.problems?.length)).map((s) => s.title);
      if (bad.length) throw badRequest(`Fix or remove the paragraphs that failed the source check in: ${bad.join(', ')}`);
      await db.query(`UPDATE maintenance_annexes SET status = 'in-review', updated_at = now() WHERE id = $1`, [annex.id]);
      await audit(db, user, 'annex.submit', 'maintenance_annex', annex.id, 'Sent the maintenance annex for review', { contentHash: annex.contentHash });
      return (await load(annex.id)).annex;
    });

    app.post<{ Params: { annexId: string }; Body: AnnexSignInput }>('/api/annexes/:annexId/sign', async (req) => {
      const user = requireUser(req);
      const { row, annex } = await load(req.params.annexId);
      const b = req.body ?? ({} as AnnexSignInput);
      if (!ROLES.includes(b.role)) throw badRequest(`role must be one of ${ROLES.join(', ')}`);
      if (b.decision !== 'approve' && b.decision !== 'reject') throw badRequest('decision must be approve or reject');
      if (b.decision === 'reject' && !b.comment?.trim()) throw badRequest('Say why you reject it');
      if (annex.status !== 'in-review') throw new HttpError(409, 'conflict', 'The annex is not in review');
      if (b.role === 'approver' && user.role !== 'admin') throw new HttpError(403, 'forbidden', 'Only an administrator can approve');
      if (annex.signatures.some((s) => s.role === b.role)) throw new HttpError(409, 'conflict', 'This role has already signed this round');
      const authorSig = annex.signatures.find((s) => s.role === 'author');
      if (b.role === 'author' && annex.signatures.some((s) => s.userId === user.id)) throw new HttpError(409, 'conflict', 'The author must not also review');
      if (b.role !== 'author' && authorSig?.userId === user.id) throw new HttpError(409, 'conflict', 'The author must not also review');
      // electronic signature: the password again (local accounts)
      const { rows: us } = await db.query<{ password_hash: string; auth_source: string }>('SELECT password_hash, auth_source FROM users WHERE id = $1', [user.id]);
      if (us[0]?.auth_source !== 'oidc' && !(await verifyPassword(String(b.password ?? ''), us[0]?.password_hash ?? ''))) {
        throw new HttpError(403, 'bad-signature', 'Wrong password: not signed');
      }
      await db.query(
        `INSERT INTO annex_signatures (annex_id, round, role, user_id, display_name, decision, comment, content_hash) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [annex.id, row.round, b.role, user.id, user.displayName, b.decision, b.comment?.trim().slice(0, 2000) || null, annex.contentHash],
      );
      await audit(db, user, `annex.${b.decision}`, 'maintenance_annex', annex.id, `${b.decision === 'approve' ? 'Approved' : 'Rejected'} the maintenance annex as ${b.role}`, {
        role: b.role,
        round: row.round,
        contentHash: annex.contentHash,
        comment: b.comment ?? null,
      });
      if (b.decision === 'reject') {
        await db.query(`UPDATE maintenance_annexes SET status = 'rejected', updated_at = now() WHERE id = $1`, [annex.id]);
        return (await load(annex.id)).annex;
      }
      const after = (await load(annex.id)).annex;
      if (ROLES.every((r) => after.signatures.some((s) => s.role === r && s.decision === 'approve' && s.contentHash === after.contentHash))) {
        // approved: keep a copy with the machine's documents (retention with the machine file)
        const approved: MaintenanceAnnex = { ...after, status: 'approved' };
        const html = Buffer.from(await renderHtml(approved), 'utf8');
        const sha256 = await files.put(html);
        const docId = randomUUID();
        const title = `${annex.language === 'sv' ? 'Underhållsbilaga' : 'Maintenance annex'} (${annex.language}), program v${annex.versionSeq}`;
        await db.transaction(async (tx) => {
          const { rows: n } = await tx.query<{ next: number }>(
            'SELECT coalesce(max(version), 0) + 1 AS next FROM documents WHERE machine_id = $1 AND lower(title) = lower($2) AND deleted_at IS NULL',
            [annex.machineId, title],
          );
          await tx.query(
            `INSERT INTO documents (id, machine_id, title, category, visibility, file_name, content_type, bytes, sha256, version, created_by, ai_generated, ai_model, reviewed_by)
             VALUES ($1, $2, $3, 'manual', 'internal', $4, 'text/html', $5, $6, $7, $8, $9, $10, $8)`,
            [docId, annex.machineId, title, `maintenance-annex-${annex.language}-v${annex.versionSeq}.html`, html.length, sha256, n[0]!.next, user.id, approved.aiGenerated, approved.aiGenerated ? (approved.model ?? null) : null],
          );
          await tx.query(`UPDATE maintenance_annexes SET status = 'approved', document_id = $1, updated_at = now() WHERE id = $2`, [docId, annex.id]);
          await audit(tx, user, 'annex.approved', 'maintenance_annex', annex.id, 'Maintenance annex approved by all four roles and stored as a document', { documentId: docId, sha256, contentHash: annex.contentHash });
        });
      }
      return (await load(annex.id)).annex;
    });

    async function renderHtml(a: MaintenanceAnnex): Promise<string> {
      const m = await getMachine(db, a.machineId);
      const publicUrl = `${config.publicBaseUrl}/m/${m.publicSlug}`;
      const qrSvg = await qrLabelSvg(publicUrl, m.name, [m.site, m.line, m.serial].filter(Boolean).join(' · '));
      return annexHtml(a, { machineName: m.name, publicUrl, qrSvg });
    }

    app.get<{ Params: { annexId: string } }>('/api/annexes/:annexId/html', async (req, reply) => {
      requireUser(req);
      const { annex } = await load(req.params.annexId);
      return reply
        .type('text/html; charset=utf-8')
        .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:")
        .send(await renderHtml(annex));
    });
  };

