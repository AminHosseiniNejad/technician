import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyModel } from '@technician/program-model';
import type { DecodedFile, InputFile, ParseContext } from '../../src/types.js';
import { decodeText } from '../../src/decode.js';
import { detectKind } from '../../src/detect.js';

export const FIXTURE = fileURLToPath(new URL('../../../../fixtures/tia/conveyor-pump-line/', import.meta.url));

export function newCtx(): ParseContext {
  const model = emptyModel('tia-portal');
  return { model, diag: (d) => model.diagnostics.push(d), blockSymbols: new Map() };
}

/** A file from the fixture project, decoded and kind-detected like parseExport does. */
export function fixtureFile(rel: string): DecodedFile {
  const text = decodeText(readFileSync(join(FIXTURE, rel)));
  return { path: rel, kind: detectKind(rel, text), text };
}

export function inlineFile(path: string, text: string): DecodedFile {
  return { path, kind: detectKind(path, text), text };
}

/** All files under the fixture folder as parseExport input. */
export function loadFixtureFolder(dir = FIXTURE): InputFile[] {
  const out: InputFile[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...loadFixtureFolder(full));
    else out.push({ path: relative(FIXTURE, full).replace(/\\/g, '/'), data: readFileSync(full) });
  }
  return out;
}

/** Minimal SimaticML document around one block element body. */
export function blockXml(inner: string, engineering = 'V17'): string {
  return `<?xml version="1.0" encoding="utf-8"?>\n<Document>\n  <Engineering version="${engineering}" />\n${inner}\n</Document>`;
}
