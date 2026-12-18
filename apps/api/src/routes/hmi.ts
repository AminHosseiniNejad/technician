import type { FastifyPluginAsync } from 'fastify';
import type { HmiDeviceSummary, HmiScreenView, HmiUsage } from '@technician/api-contract';
import type { HmiDevice, HmiGraphic, HmiGraphicList, HmiScreen, HmiTag } from '@technician/program-model';
import { DISPLAYABLE_IMAGE_TYPES } from '@technician/parser';
import { badRequest, notFound } from '../errors.js';
import type { LoadedVersion } from '../versionCache.js';
import type { AppDeps } from '../app.js';

/** Xref keys of PLC operands an HMI tag can resolve to (same format as the live stream and /xref). */
const KEY = /^(tag|db|addr|local):\S/;
const MAX_KEY = 500;
/** The parser keeps screen templates in HmiDevice.screens under this folder (the model has no template list). */
const TEMPLATE_FOLDER = '@Templates';

interface HmiDerived {
  summaries: HmiDeviceSummary[];
  devices: Map<
    string,
    {
      device: HmiDevice;
      tags: Map<string, HmiTag>;
      screens: Map<string, HmiScreen>;
      templates: Map<string, HmiScreen>;
      graphics: Map<string, HmiGraphic>;
      graphicLists: Map<string, HmiGraphicList>;
    }
  >;
  /** plcKey -> every item use of it on any screen or template. */
  usage: Map<string, HmiUsage[]>;
}

/** Versions are immutable: derived HMI data lives as long as the cached version entry. */
const derivedCache = new WeakMap<LoadedVersion, HmiDerived>();

function derive(v: LoadedVersion): HmiDerived {
  let d = derivedCache.get(v);
  if (d) return d;
  const devices: HmiDerived['devices'] = new Map();
  const summaries: HmiDeviceSummary[] = [];
  const usage = new Map<string, HmiUsage[]>();
  for (const device of v.model.hmi ?? []) {
    const tags = new Map(device.tags.map((t) => [t.name, t]));
    const isTemplate = (s: HmiScreen) => s.folder === TEMPLATE_FOLDER;
    const templates = new Map(device.screens.filter(isTemplate).map((s) => [s.name, s]));
    // a screen and a template may share a name: the screen wins the screen route, the template stays reachable otherwise
    const screens = new Map([...templates, ...device.screens.filter((s) => !isTemplate(s)).map((s) => [s.name, s] as const)]);
    const graphics = new Map((device.graphics ?? []).map((g) => [g.name, g]));
    const graphicLists = new Map((device.graphicLists ?? []).map((l) => [l.name, l]));
    devices.set(device.name, { device, tags, screens, templates, graphics, graphicLists });
    summaries.push({
      name: device.name,
      deviceType: device.deviceType,
      orderNumber: device.orderNumber,
      width: device.width,
      height: device.height,
      startScreen: device.startScreen,
      screens: device.screens.map((s) => ({ name: s.name, number: s.number, folder: s.folder, itemCount: s.items.length })),
      tagCount: device.tags.length,
      unresolvedTagCount: device.tags.filter((t) => t.connection && !t.plcKey).length,
    });
    for (const screen of device.screens) {
      for (const item of screen.items) {
        for (const ref of item.tags) {
          const key = tags.get(ref.tag)?.plcKey;
          if (!key) continue;
          const u: HmiUsage = { device: device.name, screen: screen.name, itemId: item.id, itemName: item.name, itemKind: item.kind, hmiTag: ref.tag, role: ref.role };
          if (ref.event) u.event = ref.event;
          if (ref.action) u.action = ref.action;
          let list = usage.get(key);
          if (!list) usage.set(key, (list = []));
          list.push(u);
        }
      }
    }
  }
  d = { summaries, devices, usage };
  derivedCache.set(v, d);
  return d;
}

function toBuffer(v: unknown): Buffer {
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  if (typeof v === 'string' && v.startsWith('\\x')) return Buffer.from(v.slice(2), 'hex');
  throw new Error('Unexpected picture value');
}

const pickTag = (t: HmiTag): HmiScreenView['tags'][string] => {
  const out: HmiScreenView['tags'][string] = { name: t.name };
  for (const k of ['dataType', 'connection', 'plcTag', 'address', 'plcKey', 'comment'] as const) if (t[k] !== undefined) out[k] = t[k];
  return out;
};

type P = { Params: { vid: string } };

/**
 * v0.7 HMI screens (WinCC Comfort) of a program version. Display-only: every route here is a GET; nothing is ever
 * written to an HMI or a PLC. Live values come from the R3 stream with the screen's liveKeys.
 */
export const hmiRoutes =
  ({ versions, db }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get<P>('/api/versions/:vid/hmi', async (req): Promise<HmiDeviceSummary[]> => derive(await versions.get(req.params.vid)).summaries);

    app.get<P & { Querystring: { key?: string } }>('/api/versions/:vid/hmi/usage', async (req): Promise<HmiUsage[]> => {
      const key = (req.query.key ?? '').trim();
      if (!key) throw badRequest('key is required');
      if (key.length > MAX_KEY || !KEY.test(key)) throw badRequest('key must be an operand key such as tag:Motor_Run or db:Plant_Data.Conveyor.Running');
      return derive(await versions.get(req.params.vid)).usage.get(key) ?? [];
    });

    app.get<{ Params: { vid: string; device: string; screen: string } }>('/api/versions/:vid/hmi/:device/screens/:screen', async (req): Promise<HmiScreenView> => {
      const d = derive(await versions.get(req.params.vid)).devices.get(req.params.device);
      if (!d) throw notFound('HMI device');
      const screen = d.screens.get(req.params.screen);
      if (!screen) throw notFound('HMI screen');
      const template = screen.template && screen !== d.templates.get(screen.template) ? (d.templates.get(screen.template) ?? d.screens.get(screen.template)) : undefined;
      const tags: HmiScreenView['tags'] = {};
      const keys = new Set<string>();
      const pictures: NonNullable<HmiScreenView['pictures']> = {};
      const graphicLists: NonNullable<HmiScreenView['graphicLists']> = {};
      const addPicture = (name: string | undefined) => {
        if (!name || pictures[name]) return;
        const g = d.graphics.get(name);
        if (!g) pictures[name] = { missing: true };
        else if (!DISPLAYABLE_IMAGE_TYPES.has(g.mime)) pictures[name] = { mime: g.mime, notShown: true };
        else {
          const url = `/api/versions/${encodeURIComponent(req.params.vid)}/hmi/${encodeURIComponent(d.device.name)}/graphics/${encodeURIComponent(name)}?h=${g.sha256.slice(0, 16)}`;
          pictures[name] = { url, mime: g.mime, ...(g.width && g.height ? { width: g.width, height: g.height } : {}) };
        }
      };
      for (const s of template ? [template, screen] : [screen]) {
        for (const item of s.items) {
          addPicture(item.picture);
          const list = item.pictureList ? d.graphicLists.get(item.pictureList) : undefined;
          if (list && !graphicLists[list.name]) {
            graphicLists[list.name] = list;
            for (const e of list.entries) addPicture(e.picture);
          }
          for (const ref of item.tags) {
            const t = d.tags.get(ref.tag);
            if (!t || tags[t.name]) continue;
            tags[t.name] = pickTag(t);
            if (t.plcKey) keys.add(t.plcKey);
          }
        }
      }
      const view: HmiScreenView = {
        device: { name: d.device.name, deviceType: d.device.deviceType, width: d.device.width, height: d.device.height },
        screen,
        tags,
        liveKeys: [...keys].sort(),
      };
      if (Object.keys(pictures).length) view.pictures = pictures;
      if (Object.keys(graphicLists).length) view.graphicLists = graphicLists;
      if (template) view.template = template;
      return view;
    });

    // v0.8: picture bytes. Immutable per version; served so that an SVG can never run script (sandboxing CSP).
    app.get<{ Params: { vid: string; device: string; name: string } }>('/api/versions/:vid/hmi/:device/graphics/:name', async (req, reply) => {
      const d = derive(await versions.get(req.params.vid)).devices.get(req.params.device);
      const g = d?.graphics.get(req.params.name);
      if (!d || !g) throw notFound('HMI picture');
      const etag = `"${g.sha256}"`;
      reply
        .header('Cache-Control', 'private, max-age=31536000, immutable')
        .header('ETag', etag)
        .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox")
        .header('Content-Disposition', 'inline');
      if (req.headers['if-none-match'] === etag) return reply.status(304).send();
      const { rows } = await db.query<{ data: unknown }>('SELECT data FROM hmi_graphics WHERE version_id = $1 AND device = $2 AND name = $3', [req.params.vid, d.device.name, g.name]);
      if (!rows.length) throw notFound('HMI picture');
      return reply.type(g.mime).send(toBuffer(rows[0]!.data));
    });
  };
