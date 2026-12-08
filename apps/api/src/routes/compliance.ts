import { createHash, randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { zipSync, type Zippable } from 'fflate';
import type { BulkMachineRow, Machine, MachineCompliance } from '@technician/api-contract';
import { requireAdmin, requireUser } from '../auth.js';
import { audit } from '../audit.js';
import { cleanCompliance, getCompliance, setCompliance } from '../compliance.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { cycloneDx } from '../lifecycle/installed.js';
import { labelSheetSvg } from '../qr.js';
import { getMachine, isUuid, listDocuments, listMachines } from '../repo.js';
import { cleanMachine, newSlug } from './machines.js';
import type { AppDeps } from '../app.js';

const MAX_BULK = 500;
const MAX_LABELS = 240;
const safeName = (s: string) => s.replace(/[^\w.\- ]+/g, '_').replace(/^\.+/, '_').slice(0, 150) || 'file';

/** Compliance page per serial (F13): nameplate / DoC data, per-serial pack, bulk serials, label sheets. */
export const complianceRoutes =
  ({ db, files, versions, config }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get<{ Params: { id: string } }>('/api/machines/:id/compliance', async (req): Promise<MachineCompliance> => {
      const m = await getMachine(db, req.params.id);
      return getCompliance(db, m.id);
    });

    app.put<{ Params: { id: string }; Body: MachineCompliance }>('/api/machines/:id/compliance', async (req): Promise<MachineCompliance> => {
      const user = requireAdmin(req);
      const m = await getMachine(db, req.params.id);
      const c = cleanCompliance(req.body);
      await db.transaction(async (tx) => {
        await setCompliance(tx, m.id, c);
        await audit(tx, user, 'compliance.update', 'machine', m.id, `Updated compliance data of "${m.name}"`, { compliance: c });
      });
      return c;
    });

    /** Per-serial export: compliance.json, public documents with hashes, sbom.json, manifest.json. */
    app.get<{ Params: { id: string } }>('/api/machines/:id/compliance-pack', async (req, reply) => {
      const user = requireAdmin(req);
      const m = await getMachine(db, req.params.id);
      const c = await getCompliance(db, m.id);
      const docs = await listDocuments(db, m.id, true);
      const hardware = m.latestVersion ? (await versions.get(m.latestVersion.id)).model.hardware : [];
      const out: Record<string, Uint8Array> = {};
      const enc = (s: string) => new TextEncoder().encode(s);
      const machine = { name: m.name, site: m.site, line: m.line, serial: m.serial, publicUrl: `${config.publicBaseUrl}/m/${m.publicSlug}` };
      out['compliance.json'] = enc(JSON.stringify({ machine, compliance: c }, null, 2));
      const index = [];
      for (const d of docs) {
        const path = `documents/${d.id}/${safeName(d.fileName)}`;
        out[path] = await files.get(d.sha256);
        index.push({ id: d.id, title: d.title, category: d.category, fileName: d.fileName, contentType: d.contentType, bytes: d.bytes, version: d.version, createdAt: d.createdAt, sha256: d.sha256, path });
      }
      out['documents/index.json'] = enc(JSON.stringify(index, null, 2));
      const bom = cycloneDx({ id: m.id, name: m.name, serial: m.serial, manufacturer: c.manufacturer, model: c.model }, hardware, { appVersion: config.version, publicView: true });
      out['sbom.json'] = enc(JSON.stringify(bom, null, 2));
      const manifest = {
        format: 'technician-compliance-pack',
        formatVersion: 1,
        appVersion: config.version,
        exportedAt: new Date().toISOString(),
        machine: { name: m.name, serial: m.serial },
        files: Object.entries(out).map(([path, data]) => ({ path, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') })),
      };
      out['manifest.json'] = enc(JSON.stringify(manifest, null, 2));
      await audit(db, user, 'compliance.export', 'machine', m.id, `Exported compliance pack of "${m.name}"`, { documents: docs.length });
      const zip = zipSync(out as Zippable, { level: 6 });
      const name = safeName(`compliance-${m.serial ?? m.publicSlug}`).replace(/ /g, '_');
      return reply
        .type('application/zip')
        .header('Content-Disposition', `attachment; filename="${name}.zip"`)
        .send(Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength));
    });

    /** Many serials at once (machine builders). All or nothing; duplicate serials are refused. */
    app.post<{ Body: { rows?: BulkMachineRow[]; template?: string } }>('/api/machines/bulk', async (req, reply): Promise<Machine[]> => {
      const user = requireAdmin(req);
      const b = req.body;
      if (!b || !Array.isArray(b.rows) || !b.rows.length) throw badRequest('rows: a non-empty list expected');
      if (b.rows.length > MAX_BULK) throw badRequest(`at most ${MAX_BULK} rows at once`);
      const rows = b.rows.map((r, i) => {
        let m;
        try {
          m = cleanMachine({ name: r?.name, serial: r?.serial, site: r?.site, line: r?.line }, true);
        } catch (e) {
          throw badRequest(`row ${i + 1}: ${(e as Error).message}`);
        }
        if (!m.serial) throw badRequest(`row ${i + 1}: serial is required`);
        return m as Required<Pick<BulkMachineRow, 'name' | 'serial'>> & Partial<BulkMachineRow>;
      });
      const seen = new Map<string, number>();
      for (const [i, r] of rows.entries()) {
        const k = r.serial.toLowerCase();
        if (seen.has(k)) throw new HttpError(409, 'conflict', `Serial ${r.serial} appears twice (rows ${seen.get(k)! + 1} and ${i + 1})`);
        seen.set(k, i);
      }
      let template: { id: string; name: string; compliance: MachineCompliance } | undefined;
      if (b.template !== undefined && b.template !== null && b.template !== '') {
        if (typeof b.template !== 'string' || !isUuid(b.template)) throw badRequest('template must be a machine id');
        const t = await getMachine(db, b.template).catch(() => undefined);
        if (!t) throw badRequest('template machine not found');
        template = { id: t.id, name: t.name, compliance: await getCompliance(db, t.id) };
      }
      const templateDocs = template ? await listDocuments(db, template.id, true) : [];

      const ids = await db.transaction(async (tx) => {
        const existing = await tx.query<{ serial: string }>('SELECT serial FROM machines WHERE lower(serial) = ANY($1::text[])', [[...seen.keys()]]);
        if (existing.rows.length) throw new HttpError(409, 'conflict', `Serial already registered: ${existing.rows.map((r) => r.serial).slice(0, 10).join(', ')}`);
        const created: string[] = [];
        for (const r of rows) {
          const id = randomUUID();
          await tx.query('INSERT INTO machines (id, public_slug, name, site, line, serial, compliance) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)', [
            id,
            newSlug(),
            r.name,
            r.site || null,
            r.line || null,
            r.serial,
            JSON.stringify(template?.compliance ?? {}),
          ]);
          // Public documents of the template: new rows pointing at the same stored files (no byte copies).
          for (const d of templateDocs) {
            await tx.query(
              `INSERT INTO documents (id, machine_id, title, category, visibility, file_name, content_type, bytes, sha256, version, created_by)
               VALUES ($1,$2,$3,$4,'public',$5,$6,$7,$8,1,$9)`,
              [randomUUID(), id, d.title, d.category, d.fileName, d.contentType, d.bytes, d.sha256, user.id],
            );
          }
          await audit(tx, user, 'machine.create', 'machine', id, `Created machine "${r.name}" (bulk)`, { ...r, template: template?.id });
          created.push(id);
        }
        await audit(tx, user, 'machine.bulk-create', 'machine', null, `Created ${rows.length} machines in bulk${template ? ` from template "${template.name}"` : ''}`, {
          count: rows.length,
          template: template?.id,
          documentsPerMachine: templateDocs.length,
        });
        return created;
      });
      const all = await listMachines(db);
      const byId = new Map(all.map((m) => [m.id, m]));
      return reply.status(201).send(ids.map((id) => byId.get(id)!));
    });

    /** A4 label sheet for several machines: GET /api/labels?machineIds=a,b,c */
    app.get<{ Querystring: { machineIds?: string } }>('/api/labels', async (req, reply) => {
      requireUser(req);
      const ids = (req.query.machineIds ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      if (!ids.length) throw badRequest('machineIds is required');
      if (ids.length > MAX_LABELS) throw badRequest(`at most ${MAX_LABELS} labels per sheet`);
      const machines = [];
      for (const id of ids) {
        const m = await getMachine(db, id).catch(() => undefined);
        if (!m) throw notFound(`Machine ${id}`);
        machines.push(m);
      }
      const svg = labelSheetSvg(
        machines.map((m) => ({ url: `${config.publicBaseUrl}/m/${m.publicSlug}`, title: m.name, detail: [m.serial, m.site, m.line].filter(Boolean).join(' · ') })),
      );
      return reply.type('image/svg+xml').header('Cache-Control', 'private, max-age=60').send(svg);
    });
  };
