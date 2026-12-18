/**
 * HMI pictures (v0.8): the project graphics collection as the export helper writes it.
 *
 *   <HMI>/Graphics/<name>.<ext>            one file per graphic (the helper's layout)
 *   <HMI>/Graphics/<name>_<culture>.<ext>  or <name>.<culture>.<ext>: language variants (en-US preferred)
 *   <HMI>/Graphics/graphics.json           the helper's index {"graphics":[{"name","file"}]}: graphic names that
 *                                          are not valid file names (the helper writes safe file names)
 *   <HMI>/Graphics/<name>.xml              Openness export description, when present: its <Name> and the image
 *                                          file names it mentions map those files to that graphic name
 *
 * The type comes from the bytes, never from the extension. EMF / WMF cannot be shown in a browser: the helper adds
 * a PNG rendering next to them, and a displayable file always wins over a metafile of the same graphic.
 */
import { createHash } from 'node:crypto';
import type { HmiGraphic } from '@technician/program-model';
import type { InputFile } from '../types.js';

export const MAX_GRAPHIC_BYTES = 8 * 1024 * 1024;
const IMAGE_EXT = /\.(png|jpe?g|gif|bmp|svg|ico|webp|emf|wmf)$/i;
const CULTURE = /[._ -]([a-z]{2,3}-[A-Z]{2})$/;
/** Shown with <img> in every current browser. */
export const DISPLAYABLE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/bmp', 'image/svg+xml', 'image/x-icon', 'image/webp']);

export interface ImageInfo {
  mime: string;
  width?: number;
  height?: number;
}

/** Image type and size from the first bytes; undefined if it is no image we know. */
export function sniffImage(d: Uint8Array): ImageInfo | undefined {
  const b = Buffer.from(d.buffer, d.byteOffset, d.byteLength);
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) {
    return { mime: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    // walk the markers to the first start-of-frame for the size
    let i = 2;
    while (i + 9 < b.length && b[i] === 0xff) {
      const m = b[i + 1]!;
      const len = b.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { mime: 'image/jpeg', height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      i += 2 + len;
    }
    return { mime: 'image/jpeg' };
  }
  if (b.length >= 10 && b.toString('latin1', 0, 4) === 'GIF8') return { mime: 'image/gif', width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d) return { mime: 'image/bmp', width: b.readInt32LE(18), height: Math.abs(b.readInt32LE(22)) };
  if (b.length >= 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return { mime: 'image/webp' };
  if (b.length >= 6 && b.readUInt32BE(0) === 0x00000100 && b.readUInt16LE(4) > 0) return { mime: 'image/x-icon', width: b[6] || 256, height: b[7] || 256 };
  if (b.length >= 44 && b.readUInt32LE(0) === 1 && b.toString('latin1', 40, 44) === ' EMF') {
    const w = b.readInt32LE(16) - b.readInt32LE(8);
    const h = b.readInt32LE(20) - b.readInt32LE(12);
    return { mime: 'image/emf', ...(w > 0 && h > 0 ? { width: w + 1, height: h + 1 } : {}) };
  }
  if (b.length >= 4 && b.readUInt32LE(0) === 0x9ac6cdd7) return { mime: 'image/wmf' };
  // SVG: text whose first element (after prolog, comments, doctype) is <svg
  const head = b.toString('utf8', 0, Math.min(b.length, 4096)).replace(/^﻿/, '');
  const svg = /^\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i.test(head);
  if (svg) {
    const w = /<svg[^>]*\swidth="([\d.]+)(px)?"/i.exec(head);
    const h = /<svg[^>]*\sheight="([\d.]+)(px)?"/i.exec(head);
    return { mime: 'image/svg+xml', ...(w && h ? { width: Math.round(Number(w[1])), height: Math.round(Number(h[1])) } : {}) };
  }
  return undefined;
}

export interface GraphicCandidate {
  device: string;
  name: string;
  culture?: string;
  path: string;
  data: Uint8Array;
  info: ImageInfo;
}

const norm = (p: string) => p.replace(/\\/g, '/');

/** Device folder and file name of a file inside "<device>/Graphics/" (any depth above the device). */
function graphicsPlace(path: string): { device: string; file: string } | undefined {
  const segs = norm(path).split('/').filter(Boolean);
  const i = segs.findIndex((s) => s.toLowerCase() === 'graphics');
  if (i < 1 || i !== segs.length - 2) return undefined;
  return { device: segs[i - 1]!, file: segs[i + 1]! };
}

/** Is this an image or description file of an HMI graphics folder? (Kept out of the program parsers.) */
export const isHmiGraphicsFile = (path: string): boolean => !!graphicsPlace(path) && (IMAGE_EXT.test(path) || /\.(xml|json)$/i.test(path));

const decodeXml = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&');

/**
 * Every image of every device's Graphics folder, with the graphic name it stands for.
 * Problems (too large, not an image) are returned as messages; nothing throws.
 */
export function collectHmiGraphics(files: InputFile[]): { candidates: GraphicCandidate[]; problems: { path: string; message: string }[] } {
  const problems: { path: string; message: string }[] = [];
  // names from Openness description files: image file name (lower case) -> graphic name, per device
  const named = new Map<string, string>();
  // the helper's index wins over everything else
  for (const f of files) {
    const at = graphicsPlace(f.path);
    if (!at || at.file.toLowerCase() !== 'graphics.json') continue;
    try {
      const idx = JSON.parse(Buffer.from(f.data).toString('utf8').replace(/^\uFEFF/, '')) as { graphics?: { name?: unknown; file?: unknown }[] };
      for (const g of idx.graphics ?? []) {
        if (typeof g.name === 'string' && typeof g.file === 'string' && g.name.trim()) named.set(`${at.device}\0${g.file.toLowerCase()}`, g.name.trim());
      }
    } catch {
      problems.push({ path: norm(f.path), message: 'graphics.json is not valid JSON; file names used as picture names' });
    }
  }
  for (const f of files) {
    const at = graphicsPlace(f.path);
    if (!at || !/\.xml$/i.test(at.file)) continue;
    const text = Buffer.from(f.data).toString('utf8');
    const name = /<Name>([^<]+)<\/Name>/.exec(text)?.[1];
    if (!name) continue;
    for (const m of text.matchAll(/[>"]([^<>"/\\]+\.(?:png|jpe?g|gif|bmp|svg|ico|webp|emf|wmf))[<"]/gi)) {
      if (named.has(`${at.device}\0${m[1]!.toLowerCase()}`)) continue;
      named.set(`${at.device}\0${m[1]!.toLowerCase()}`, decodeXml(name.trim()));
    }
  }
  const candidates: GraphicCandidate[] = [];
  for (const f of files) {
    const at = graphicsPlace(f.path);
    if (!at || !IMAGE_EXT.test(at.file)) continue;
    if (f.data.length > MAX_GRAPHIC_BYTES) {
      problems.push({ path: norm(f.path), message: `picture larger than ${MAX_GRAPHIC_BYTES / 1024 / 1024} MB; not stored` });
      continue;
    }
    const info = sniffImage(f.data);
    if (!info) {
      problems.push({ path: norm(f.path), message: 'not a picture format Technician knows; skipped' });
      continue;
    }
    let base = at.file.replace(IMAGE_EXT, '');
    const culture = CULTURE.exec(base)?.[1];
    if (culture) base = base.slice(0, -culture.length - 1);
    const name = named.get(`${at.device}\0${at.file.toLowerCase()}`) ?? base;
    candidates.push({ device: at.device, name, ...(culture ? { culture } : {}), path: norm(f.path), data: f.data, info });
  }
  return { candidates, problems };
}

/** Rank of a candidate: displayable first, then en-US, then no culture, then any; ties by path. */
function rank(c: GraphicCandidate): number {
  return (DISPLAYABLE.has(c.info.mime) ? 0 : 10) + (c.culture === 'en-US' ? 0 : c.culture === undefined ? 1 : 2);
}

/** One picture per (device, graphic name): the best candidate, as model metadata. */
export function pickHmiGraphics(candidates: GraphicCandidate[]): Map<string, HmiGraphic[]> {
  const best = new Map<string, GraphicCandidate>();
  for (const c of [...candidates].sort((x, y) => rank(x) - rank(y) || x.path.localeCompare(y.path))) {
    const k = `${c.device}\0${c.name}`;
    if (!best.has(k)) best.set(k, c);
  }
  const out = new Map<string, HmiGraphic[]>();
  for (const c of best.values()) {
    const g: HmiGraphic = { name: c.name, mime: c.info.mime, sha256: createHash('sha256').update(c.data).digest('hex'), bytes: c.data.length, path: c.path };
    if (c.info.width && c.info.height) {
      g.width = c.info.width;
      g.height = c.info.height;
    }
    let list = out.get(c.device);
    if (!list) out.set(c.device, (list = []));
    list.push(g);
  }
  for (const list of out.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}
