/**
 * v0.8 HMI pictures: stored with the version, listed in the screen view, served read-only with a sandboxing CSP.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import type { HmiScreenView } from '@technician/api-contract';
import { FIXTURES, multipart, setup, teardown, type Ctx } from './onlineHelpers.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><rect width="10" height="10"/></svg>');
const EMF = (() => {
  const b = Buffer.alloc(88);
  b.writeUInt32LE(1, 0);
  b.writeInt32LE(9, 16);
  b.writeInt32LE(9, 20);
  b.write(' EMF', 40, 'latin1');
  return b;
})();

const view = (id: number, name: string, picture: string, top: number) => `
          <Hmi.Screen.GraphicView ID="${id}" CompositionName="ScreenItems">
            <AttributeList><AutoSizing>StretchPicture</AutoSizing><Height>40</Height><Left>10</Left><ObjectName>${name}</ObjectName><Top>${top}</Top><Width>40</Width></AttributeList>
            <LinkList><Picture TargetID="@OpenLink"><Name>${picture}</Name></Picture></LinkList>
          </Hmi.Screen.GraphicView>`;
const SCREEN = `<?xml version="1.0" encoding="utf-8"?>
<Document>
  <Engineering version="V20" />
  <Hmi.Screen.Screen ID="0">
    <AttributeList><Height>480</Height><Name>Pictures</Name><Number>90</Number><Width>800</Width></AttributeList>
    <ObjectList>
      <Hmi.Screen.ScreenLayer ID="1" CompositionName="Layers">
        <AttributeList><Index>0</Index></AttributeList>
        <ObjectList>${view(2, 'Logo', 'Line logo', 10)}${view(3, 'Sketch', 'Sketch', 60)}${view(4, 'Old', 'Old drawing', 110)}${view(5, 'Gone', 'Not_Exported', 160)}
        </ObjectList>
      </Hmi.Screen.ScreenLayer>
    </ObjectList>
  </Hmi.Screen.Screen>
</Document>`;

function zipWithPictures(): Buffer {
  const out: Record<string, Uint8Array> = {};
  const dir = path.join(FIXTURES, 'tia/conveyor-pump-line');
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out[path.relative(dir, full).split(path.sep).join('/')] = new Uint8Array(fs.readFileSync(full));
    }
  };
  walk(dir);
  out['HMI_1/Screens/Pictures.xml'] = Buffer.from(SCREEN);
  out['HMI_1/Graphics/Line logo.png'] = PNG;
  out['HMI_1/Graphics/Sketch.svg'] = SVG;
  out['HMI_1/Graphics/Old drawing.emf'] = EMF;
  return Buffer.from(zipSync(out));
}

describe('HMI pictures through the API', () => {
  let c: Ctx;
  let vid = '';
  let first = '';
  const screenUrl = (v: string) => `/api/versions/${v}/hmi/HMI_1/screens/Pictures`;

  beforeAll(async () => {
    c = await setup('technician-hmi-gfx-');
    first = (await c.app.inject({ method: 'GET', url: `/api/machines/${c.machineId}/versions`, headers: { cookie: c.tech } })).json()[0].id;
    const form = multipart([{ name: 'files', filename: 'export.zip', data: zipWithPictures(), type: 'application/zip' }]);
    const r = await c.app.inject({ method: 'POST', url: `/api/machines/${c.machineId}/versions`, headers: { cookie: c.admin, ...form.headers }, payload: form.payload });
    expect(r.statusCode, r.body).toBe(201);
    vid = r.json().id;
  });
  afterAll(async () => teardown(c));

  it('lists the pictures of a screen: url, not shown (EMF), missing', async () => {
    const r = await c.app.inject({ method: 'GET', url: screenUrl(vid), headers: { cookie: c.tech } });
    expect(r.statusCode, r.body).toBe(200);
    const v = r.json() as HmiScreenView;
    expect(v.screen.items.find((i) => i.id === 'Logo')).toMatchObject({ picture: 'Line logo', pictureFit: 'stretch' });
    expect(v.pictures!['Line logo']).toMatchObject({ mime: 'image/png', width: 1, height: 1 });
    expect(v.pictures!['Line logo']!.url).toMatch(new RegExp(`^/api/versions/${vid}/hmi/HMI_1/graphics/Line%20logo\\?h=[0-9a-f]{16}$`));
    expect(v.pictures!['Sketch']!.mime).toBe('image/svg+xml');
    expect(v.pictures!['Old drawing']).toEqual({ mime: 'image/emf', notShown: true });
    expect(v.pictures!['Not_Exported']).toEqual({ missing: true });
  });

  it('serves the bytes, cacheable, with a sandboxing CSP (an SVG cannot run script)', async () => {
    const v = (await c.app.inject({ method: 'GET', url: screenUrl(vid), headers: { cookie: c.tech } })).json() as HmiScreenView;
    const png = await c.app.inject({ method: 'GET', url: v.pictures!['Line logo']!.url!, headers: { cookie: c.tech } });
    expect(png.statusCode).toBe(200);
    expect(png.headers['content-type']).toBe('image/png');
    expect(png.rawPayload.equals(PNG)).toBe(true);
    expect(png.headers['cache-control']).toMatch(/immutable/);
    expect(png.headers['x-content-type-options']).toBe('nosniff');
    const again = await c.app.inject({ method: 'GET', url: v.pictures!['Line logo']!.url!, headers: { cookie: c.tech, 'if-none-match': String(png.headers.etag) } });
    expect(again.statusCode).toBe(304);

    const svg = await c.app.inject({ method: 'GET', url: v.pictures!['Sketch']!.url!, headers: { cookie: c.tech } });
    expect(svg.headers['content-type']).toMatch(/^image\/svg\+xml/);
    expect(svg.headers['content-security-policy']).toMatch(/default-src 'none'.*sandbox/);
  });

  it('needs a login, answers 404 for unknown pictures, and has nothing for earlier versions', async () => {
    const url = `/api/versions/${vid}/hmi/HMI_1/graphics/Line%20logo`;
    expect((await c.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    expect((await c.app.inject({ method: 'GET', url: `/api/versions/${vid}/hmi/HMI_1/graphics/Nope`, headers: { cookie: c.tech } })).statusCode).toBe(404);
    expect((await c.app.inject({ method: 'GET', url: `/api/versions/${vid}/hmi/HMI_9/graphics/Line%20logo`, headers: { cookie: c.tech } })).statusCode).toBe(404);
    expect((await c.app.inject({ method: 'GET', url: `/api/versions/${first}/hmi/HMI_1/graphics/Line%20logo`, headers: { cookie: c.tech } })).statusCode).toBe(404);
    expect((await c.app.inject({ method: 'GET', url: screenUrl(first), headers: { cookie: c.tech } })).statusCode).toBe(404);
  });

  it('deleting the machine removes the pictures', async () => {
    const before = await c.db.query<{ n: number }>('SELECT count(*)::int AS n FROM hmi_graphics WHERE version_id = $1', [vid]);
    expect(before.rows[0]!.n).toBe(3);
    const del = await c.app.inject({ method: 'DELETE', url: `/api/machines/${c.machineId}`, headers: { cookie: c.admin } });
    expect([200, 204]).toContain(del.statusCode);
    const after = await c.db.query<{ n: number }>('SELECT count(*)::int AS n FROM hmi_graphics');
    expect(after.rows[0]!.n).toBe(0);
  });
});
