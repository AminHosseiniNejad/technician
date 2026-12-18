import { createHash } from 'node:crypto';
import { emptyModel, type ProgramModel, type SourceTool } from '@technician/program-model';
import { decodeText } from './decode.js';
import { detectKind } from './detect.js';
import type { DecodedFile, InputFile, ParseContext } from './types.js';
import { parseStlSource } from './classic/awl.js';
import { parseSclSource } from './classic/scl.js';
import { parseSymbolTable } from './classic/sdf.js';
import { parseHardwareConfig } from './classic/cfg.js';
import { parseMessageTexts } from './classic/messages.js';
import { parseSimaticMl } from './tia/simaticml.js';
import { parseTagTable } from './tia/tagtable.js';
import { parseAml } from './tia/aml.js';
import { detectHmiFile, parseHmiFiles, type HmiInputFile } from './tia/hmi.js';
import { collectHmiGraphics, isHmiGraphicsFile, pickHmiGraphics } from './tia/hmiGraphics.js';
import { finalizeModel } from './finalize.js';

export type { InputFile, DecodedFile, ParseContext } from './types.js';
export { decodeText } from './decode.js';
export { detectKind } from './detect.js';
export { classifyOperand, unquotePath } from './operand.js';
export { analyzeStl } from './text/stl.js';
export { analyzeScl } from './text/scl.js';
export { detectHmiFile, resolvePlcKey, hmiColor, HMI_TEMPLATE_FOLDER, type HmiFileInfo, type HmiFileKind } from './tia/hmi.js';
export { sniffImage, DISPLAYABLE as DISPLAYABLE_IMAGE_TYPES, MAX_GRAPHIC_BYTES } from './tia/hmiGraphics.js';

const CLASSIC_KINDS = new Set(['classic-stl-source', 'classic-scl-source', 'classic-symbols', 'classic-hardware', 'classic-message-texts']);

/** Files that hold settings, not program data; skipped silently. */
const IGNORED = /(^|\/)(\.|__MACOSX\/)|\.(md|pdf|png|jpe?g|bak|log)$/i;

/**
 * Parse one customer export (all files of it) into a ProgramModel.
 * Never throws for bad input: problems become diagnostics.
 * Order matters: symbols and hardware first, so code parsers can resolve names.
 */
export function parseExport(files: InputFile[]): ProgramModel {
  const decoded: (DecodedFile & { sha256: string; bytes: number })[] = [];
  // HMI pictures (v0.8): <HMI>/Graphics/ never goes to the program parsers.
  const graphics = collectHmiGraphics(files);
  const graphicFiles: { path: string; sha256: string; bytes: number }[] = [];
  for (const f of files) {
    if (isHmiGraphicsFile(f.path)) {
      if (!/(^|\/)\./.test(f.path)) graphicFiles.push({ path: f.path.replace(/\\/g, '/'), sha256: createHash('sha256').update(f.data).digest('hex'), bytes: f.data.length });
      continue;
    }
    if (IGNORED.test(f.path)) continue;
    const text = decodeText(f.data);
    decoded.push({
      path: f.path.replace(/\\/g, '/'),
      kind: detectKind(f.path, text),
      text,
      sha256: createHash('sha256').update(f.data).digest('hex'),
      bytes: f.data.length,
    });
  }

  const classic = decoded.filter((f) => CLASSIC_KINDS.has(f.kind)).length;
  const tia = decoded.filter((f) => !CLASSIC_KINDS.has(f.kind) && f.kind !== 'unknown').length;
  const tool: SourceTool = classic > tia ? 'step7-classic' : 'tia-portal';

  const model = emptyModel(tool);
  const ctx: ParseContext = { model, diag: (d) => model.diagnostics.push(d), blockSymbols: new Map() };

  const order = [
    'classic-symbols',
    'tia-tag-table',
    'classic-hardware',
    'aml-hardware',
    'simaticml-type',
    'classic-stl-source',
    'classic-scl-source',
    'simaticml-block',
    'classic-message-texts',
    'tia-alarm-texts',
    'unknown',
  ];
  decoded.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.path.localeCompare(b.path));

  // HMI files (v0.7) have no SourceFileKind of their own: they are listed as 'unknown' and parsed last, once the
  // PLC tags and DBs are known, so HMI tags can be resolved to PLC operands.
  const hmiFiles: HmiInputFile[] = [];
  for (const f of decoded) {
    model.source.files.push({ path: f.path, kind: f.kind, sha256: f.sha256, bytes: f.bytes });
    if (f.kind === 'unknown') {
      const hmi = detectHmiFile(f.path, f.text);
      if (hmi) {
        hmiFiles.push({ path: f.path, kind: f.kind, text: f.text, hmi });
        continue;
      }
    }
    try {
      switch (f.kind) {
        case 'classic-symbols': parseSymbolTable(ctx, f); break;
        case 'classic-hardware': parseHardwareConfig(ctx, f); break;
        case 'classic-stl-source': parseStlSource(ctx, f); break;
        case 'classic-scl-source': parseSclSource(ctx, f); break;
        case 'classic-message-texts': parseMessageTexts(ctx, f); break;
        case 'tia-tag-table': parseTagTable(ctx, f); break;
        case 'aml-hardware': parseAml(ctx, f); break;
        case 'simaticml-block':
        case 'simaticml-type': parseSimaticMl(ctx, f); break;
        case 'tia-alarm-texts':
        case 'unknown':
          ctx.diag({ severity: 'info', code: 'unsupported-file', message: 'File type not recognised; skipped', file: f.path });
          break;
      }
    } catch (err) {
      ctx.diag({ severity: 'error', code: 'parser-crash', message: `Parser failed: ${(err as Error).message}`, file: f.path });
    }
  }

  for (const g of graphicFiles.sort((a, b) => a.path.localeCompare(b.path))) model.source.files.push({ ...g, kind: 'unknown' });
  for (const p of graphics.problems) ctx.diag({ severity: 'info', code: 'hmi-graphic-skipped', message: p.message, file: p.path });
  try {
    parseHmiFiles(ctx, hmiFiles, pickHmiGraphics(graphics.candidates));
  } catch (err) {
    ctx.diag({ severity: 'error', code: 'parser-crash', message: `HMI parser failed: ${(err as Error).message}` });
  }

  finalizeModel(model);
  return model;
}

/** Program version id: SHA-256 over the sorted (path, file hash) pairs of the export. */
/**
 * Identity of a program version: SHA-256 over the parsed program content, not over the files.
 * A fresh TIA Portal export writes new <Created> timestamps into every file, and the export helper adds a
 * manifest.json with the export time; neither changes the program. So the hash covers the CPU info, blocks,
 * tags, hardware (without TIA's generated element ids), alarm texts and HMI devices, in a canonical order, and ignores
 * source file names, bytes and parse diagnostics. Re-exporting an unchanged project gives the same hash.
 */
export function exportHash(model: ProgramModel): string {
  const by = <T>(key: (x: T) => string) => (a: T, b: T) => key(a).localeCompare(key(b));
  const content = {
    modelVersion: model.modelVersion,
    plc: model.plc,
    // memoryLayout (v0.8, S7comm address map) is hashed: a re-upload of an unchanged project then stores a new
    // version that has it, instead of being refused as a duplicate. Exports without it hash as before.
    blocks: [...model.blocks].sort(by((b) => b.id)),
    tags: [...model.tags].sort(by((t) => `${t.table ?? ''}\0${t.name}`)),
    hardware: model.hardware
      .map(({ id: _id, parentId: _parent, ...rest }) => rest)
      .sort(by((h) => `${h.station ?? ''}\0${h.rack ?? ''}\0${h.slot ?? ''}\0${h.subslot ?? ''}\0${h.name}`)),
    alarms: [...model.alarms].sort(by((a) => a.id)),
    // HMI screens and tags are part of the version (v0.7); absent for exports without HMI, so older hashes hold.
    // Pictures (v0.8) count by content, not by where the file sat in the export.
    hmi: model.hmi?.length
      ? [...model.hmi].sort(by((d) => d.name)).map((d) => (d.graphics ? { ...d, graphics: d.graphics.map(({ path: _p, ...g }) => g) } : d))
      : undefined,
  };
  return createHash('sha256').update(canonicalJson(content)).digest('hex');
}

/** JSON with object keys sorted, so the same content always serialises the same way. */
function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(',')}}`;
}

/**
 * The bytes of every picture the model lists (v0.8), for storing next to the version.
 * `files` must be the same upload the model was parsed from.
 */
export function hmiGraphicData(files: InputFile[], model: ProgramModel): { device: string; name: string; mime: string; sha256: string; data: Uint8Array }[] {
  const byPath = new Map(files.map((f) => [f.path.replace(/\\/g, '/'), f.data]));
  const out: { device: string; name: string; mime: string; sha256: string; data: Uint8Array }[] = [];
  for (const d of model.hmi ?? []) {
    for (const g of d.graphics ?? []) {
      const data = byPath.get(g.path);
      if (data) out.push({ device: d.name, name: g.name, mime: g.mime, sha256: g.sha256, data });
    }
  }
  return out;
}
