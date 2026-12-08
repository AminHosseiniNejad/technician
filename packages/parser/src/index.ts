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
import { finalizeModel } from './finalize.js';

export type { InputFile, DecodedFile, ParseContext } from './types.js';
export { decodeText } from './decode.js';
export { detectKind } from './detect.js';
export { classifyOperand, unquotePath } from './operand.js';
export { analyzeStl } from './text/stl.js';
export { analyzeScl } from './text/scl.js';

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
  for (const f of files) {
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

  for (const f of decoded) {
    model.source.files.push({ path: f.path, kind: f.kind, sha256: f.sha256, bytes: f.bytes });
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

  finalizeModel(model);
  return model;
}

/** Program version id: SHA-256 over the sorted (path, file hash) pairs of the export. */
export function exportHash(model: ProgramModel): string {
  const h = createHash('sha256');
  for (const f of [...model.source.files].sort((a, b) => a.path.localeCompare(b.path))) {
    h.update(`${f.path}\0${f.sha256}\n`);
  }
  return h.digest('hex');
}
