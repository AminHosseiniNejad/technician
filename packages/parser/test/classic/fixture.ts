import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DecodedFile, InputFile, ParseContext } from '../../src/types.js';
import { decodeText } from '../../src/decode.js';
import { emptyModel } from '@technician/program-model';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURE = path.resolve(here, '../../../../fixtures/classic/conveyor-demo');

/** All files of the fixture export as parseExport input. */
export function loadFixture(root = FIXTURE): InputFile[] {
  const walk = (d: string): string[] =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  return walk(root).map((f) => ({ path: path.relative(root, f).split(path.sep).join('/'), data: new Uint8Array(fs.readFileSync(f)) }));
}

/** One fixture file decoded like parseExport does. */
export function fixtureFile(rel: string, kind: DecodedFile['kind']): DecodedFile {
  return { path: rel, kind, text: decodeText(new Uint8Array(fs.readFileSync(path.join(FIXTURE, rel)))) };
}

export function newContext(): ParseContext {
  const model = emptyModel('step7-classic');
  return { model, diag: (d) => model.diagnostics.push(d), blockSymbols: new Map() };
}

export function textFile(path: string, kind: DecodedFile['kind'], text: string): DecodedFile {
  return { path, kind, text };
}
