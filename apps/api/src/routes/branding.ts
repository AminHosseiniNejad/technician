/**
 * Customer branding (contract: packages/api-contract/src/branding.ts). The read routes are public, under
 * /api/public/, because the login page shows the logo before anyone is logged in. Changes are admin-only and
 * audit-logged. The logo is checked by its bytes (not its name or declared type) and served with a sandbox CSP, so
 * an SVG cannot run script even when opened directly.
 */
import { createHash } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { sniffImage } from '@technician/parser';
import { BRANDING_LOGO_TYPES, BRANDING_MAX_LOGO_BYTES, BRANDING_MAX_NAME, type Branding } from '@technician/api-contract';
import { requireAdmin } from '../auth.js';
import { audit } from '../audit.js';
import type { Db } from '../db.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import type { AppDeps } from '../app.js';

interface Row {
  company_name: string | null;
  logo_mime: string | null;
  logo_sha256: string | null;
  logo_width: number | null;
  logo_height: number | null;
  updated_at: unknown;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

export async function getBranding(db: Db): Promise<Branding> {
  const { rows } = await db.query<Row>('SELECT company_name, logo_mime, logo_sha256, logo_width, logo_height, updated_at FROM branding WHERE id = 1');
  const r = rows[0];
  if (!r) return {};
  const out: Branding = { updatedAt: iso(r.updated_at) };
  if (r.company_name) out.companyName = r.company_name;
  if (r.logo_sha256) {
    out.logoUrl = `/api/public/branding/logo?h=${r.logo_sha256.slice(0, 16)}`;
    if (r.logo_width) out.logoWidth = r.logo_width;
    if (r.logo_height) out.logoHeight = r.logo_height;
  }
  return out;
}

/** Accepts only real images of the allowed types; an SVG must not carry script, event handlers or javascript: links. */
export function checkLogo(data: Buffer): { mime: string; width?: number; height?: number } {
  if (data.length === 0) throw badRequest('logo: the file is empty');
  if (data.length > BRANDING_MAX_LOGO_BYTES) throw new HttpError(413, 'too-large', `logo: at most ${BRANDING_MAX_LOGO_BYTES / 1024 / 1024} MB`);
  const info = sniffImage(data);
  if (!info || !(BRANDING_LOGO_TYPES as readonly string[]).includes(info.mime)) {
    throw badRequest('logo: use a PNG, JPEG, SVG, WebP or GIF image');
  }
  if (info.mime === 'image/svg+xml') {
    const text = data.toString('utf8');
    if (/<script|<foreignObject|\son[a-z]+\s*=|javascript:|<!ENTITY/i.test(text)) throw badRequest('logo: the SVG contains script or event handlers');
  }
  return { mime: info.mime, width: info.width || undefined, height: info.height || undefined };
}

function toBuffer(v: unknown): Buffer {
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  if (typeof v === 'string' && v.startsWith('\\x')) return Buffer.from(v.slice(2), 'hex');
  throw new Error('Unexpected logo value');
}

async function readForm(req: FastifyRequest): Promise<{ companyName?: string; logo?: Buffer }> {
  if (!req.isMultipart()) throw badRequest('multipart/form-data expected');
  const out: { companyName?: string; logo?: Buffer } = {};
  for await (const part of req.parts({ limits: { fileSize: BRANDING_MAX_LOGO_BYTES + 1, files: 1, fields: 5 } })) {
    if (part.type === 'file') {
      if (part.fieldname !== 'logo') {
        await part.toBuffer();
        continue;
      }
      const data = await part.toBuffer();
      if (part.file.truncated) throw new HttpError(413, 'too-large', `logo: at most ${BRANDING_MAX_LOGO_BYTES / 1024 / 1024} MB`);
      out.logo = data;
    } else if (part.fieldname === 'companyName') {
      out.companyName = String(part.value ?? '');
    }
  }
  return out;
}

export const brandingRoutes =
  ({ db }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get('/api/public/branding', async (_req, reply): Promise<Branding> => {
      reply.header('Cache-Control', 'no-cache');
      return getBranding(db);
    });

    app.get<{ Querystring: { h?: string } }>('/api/public/branding/logo', async (req, reply) => {
      const { rows } = await db.query<{ logo_mime: string | null; logo_sha256: string | null; logo_data: unknown }>(
        'SELECT logo_mime, logo_sha256, logo_data FROM branding WHERE id = 1',
      );
      const r = rows[0];
      if (!r?.logo_sha256 || !r.logo_mime) throw notFound('Logo');
      const etag = `"${r.logo_sha256}"`;
      const current = req.query.h === r.logo_sha256.slice(0, 16);
      reply
        .header('Cache-Control', current ? 'public, max-age=31536000, immutable' : 'no-cache')
        .header('ETag', etag)
        .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox")
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Disposition', 'inline');
      if (req.headers['if-none-match'] === etag) return reply.status(304).send();
      return reply.type(r.logo_mime).send(toBuffer(r.logo_data));
    });

    app.put('/api/admin/branding', async (req): Promise<Branding> => {
      const user = requireAdmin(req);
      const form = await readForm(req);
      const name = form.companyName?.trim();
      if (name !== undefined && name.length > BRANDING_MAX_NAME) throw badRequest(`companyName: at most ${BRANDING_MAX_NAME} characters`);
      const logo = form.logo ? { ...checkLogo(form.logo), data: form.logo } : undefined;
      if (name === undefined && !logo) throw badRequest('companyName or logo expected');

      await db.query('INSERT INTO branding (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
      if (name !== undefined) await db.query('UPDATE branding SET company_name = $1, updated_at = now() WHERE id = 1', [name || null]);
      if (logo) {
        const sha = createHash('sha256').update(logo.data).digest('hex');
        await db.query(
          'UPDATE branding SET logo_mime = $1, logo_sha256 = $2, logo_width = $3, logo_height = $4, logo_data = $5, updated_at = now() WHERE id = 1',
          [logo.mime, sha, logo.width ?? null, logo.height ?? null, logo.data],
        );
      }
      const parts = [name !== undefined ? `company name "${name}"` : '', logo ? `logo (${logo.mime}, ${logo.data.length} bytes)` : ''].filter(Boolean);
      await audit(db, user, 'branding.update', 'branding', null, `Updated the branding: ${parts.join(', ')}`, {});
      return getBranding(db);
    });

    app.delete('/api/admin/branding/logo', async (req): Promise<Branding> => {
      const user = requireAdmin(req);
      await db.query('UPDATE branding SET logo_mime = NULL, logo_sha256 = NULL, logo_width = NULL, logo_height = NULL, logo_data = NULL, updated_at = now() WHERE id = 1');
      await audit(db, user, 'branding.remove-logo', 'branding', null, 'Removed the logo', {});
      return getBranding(db);
    });
  };
