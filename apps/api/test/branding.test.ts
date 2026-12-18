/**
 * v0.8 customer branding: public read for the login page, admin-only changes, logo checked by its bytes and served
 * with a sandbox CSP. Test logos are generated stand-ins (no real company logos in the repository).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Branding } from '@technician/api-contract';
import { setup, teardown, type Ctx } from './onlineHelpers.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60"><rect width="200" height="60" fill="#0a5"/><text x="10" y="40">Customer A</text></svg>');
const SVG_SCRIPT = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
const SVG_HANDLER = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" onload="alert(1)"><rect width="10" height="10"/></svg>');

function form(fields: Record<string, string>, logo?: { data: Buffer; filename: string; type?: string }) {
  const boundary = '----brand' + Math.random().toString(16).slice(2);
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  if (logo) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="logo"; filename="${logo.filename}"\r\nContent-Type: ${logo.type ?? 'application/octet-stream'}\r\n\r\n`));
    chunks.push(logo.data, Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

let ctx: Ctx;
beforeAll(async () => {
  ctx = await setup('tech-brand-');
});
afterAll(async () => teardown(ctx));

describe('branding', () => {
  it('is empty and public before anything is set', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/public/branding' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({});
    expect((await ctx.app.inject({ method: 'GET', url: '/api/public/branding/logo' })).statusCode).toBe(404);
  });

  it('only an admin can change it', async () => {
    const f = form({ companyName: 'Customer A' }, { data: PNG, filename: 'a.png' });
    expect((await ctx.app.inject({ method: 'PUT', url: '/api/admin/branding', ...f })).statusCode).toBe(401);
    const f2 = form({ companyName: 'Customer A' }, { data: PNG, filename: 'a.png' });
    const r = await ctx.app.inject({ method: 'PUT', url: '/api/admin/branding', payload: f2.payload, headers: { ...f2.headers, cookie: ctx.tech } });
    expect(r.statusCode).toBe(403);
  });

  it('stores name and logo, serves the logo publicly with a sandbox CSP, and audits the change', async () => {
    const f = form({ companyName: '  Customer A  ' }, { data: PNG, filename: 'logo.png', type: 'image/png' });
    const r = await ctx.app.inject({ method: 'PUT', url: '/api/admin/branding', payload: f.payload, headers: { ...f.headers, cookie: ctx.admin } });
    expect(r.statusCode, r.body).toBe(200);
    const b = r.json<Branding>();
    expect(b.companyName).toBe('Customer A');
    expect(b.logoUrl).toMatch(/^\/api\/public\/branding\/logo\?h=[0-9a-f]{16}$/);
    expect([b.logoWidth, b.logoHeight]).toEqual([1, 1]);

    const pub = await ctx.app.inject({ method: 'GET', url: '/api/public/branding' });
    expect(pub.json<Branding>()).toEqual(b);
    const img = await ctx.app.inject({ method: 'GET', url: b.logoUrl! });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['content-security-policy']).toContain('sandbox');
    expect(img.headers['cache-control']).toContain('immutable');
    expect(img.rawPayload.equals(PNG)).toBe(true);
    const again = await ctx.app.inject({ method: 'GET', url: b.logoUrl!, headers: { 'if-none-match': img.headers.etag as string } });
    expect(again.statusCode).toBe(304);

    const log = await ctx.app.inject({ method: 'GET', url: '/api/audit?limit=5', headers: { cookie: ctx.admin } });
    expect(log.body).toContain('branding.update');
  });

  it('replaces the logo (new URL), keeps the name when only a logo is sent, and accepts a clean SVG', async () => {
    const before = (await ctx.app.inject({ method: 'GET', url: '/api/public/branding' })).json<Branding>();
    const f = form({}, { data: SVG, filename: 'logo.svg', type: 'image/svg+xml' });
    const r = await ctx.app.inject({ method: 'PUT', url: '/api/admin/branding', payload: f.payload, headers: { ...f.headers, cookie: ctx.admin } });
    expect(r.statusCode, r.body).toBe(200);
    const b = r.json<Branding>();
    expect(b.companyName).toBe('Customer A');
    expect(b.logoUrl).not.toBe(before.logoUrl);
    const img = await ctx.app.inject({ method: 'GET', url: b.logoUrl! });
    expect(img.headers['content-type']).toBe('image/svg+xml');
  });

  it('refuses files that are not images, SVGs with script or handlers, and too-large files', async () => {
    const cases: [Buffer, string, number][] = [
      [Buffer.from('MZ not an image'), 'logo.png', 400],
      [Buffer.from('%PDF-1.7'), 'logo.pdf', 400],
      [SVG_SCRIPT, 'logo.svg', 400],
      [SVG_HANDLER, 'logo.svg', 400],
      [Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]), 'big.png', 413],
    ];
    for (const [data, filename, code] of cases) {
      const f = form({}, { data, filename });
      const r = await ctx.app.inject({ method: 'PUT', url: '/api/admin/branding', payload: f.payload, headers: { ...f.headers, cookie: ctx.admin } });
      expect(r.statusCode, `${filename}: ${r.body}`).toBe(code);
    }
    // the stored logo is unchanged
    const b = (await ctx.app.inject({ method: 'GET', url: '/api/public/branding' })).json<Branding>();
    expect((await ctx.app.inject({ method: 'GET', url: b.logoUrl! })).headers['content-type']).toBe('image/svg+xml');
  });

  it('removes the logo and keeps the name; an empty name clears it', async () => {
    const r = await ctx.app.inject({ method: 'DELETE', url: '/api/admin/branding/logo', headers: { cookie: ctx.admin } });
    expect(r.statusCode).toBe(200);
    expect(r.json<Branding>().logoUrl).toBeUndefined();
    expect(r.json<Branding>().companyName).toBe('Customer A');
    expect((await ctx.app.inject({ method: 'GET', url: '/api/public/branding/logo' })).statusCode).toBe(404);
    const f = form({ companyName: '' });
    const c = await ctx.app.inject({ method: 'PUT', url: '/api/admin/branding', payload: f.payload, headers: { ...f.headers, cookie: ctx.admin } });
    expect(c.json<Branding>().companyName).toBeUndefined();
  });
});
