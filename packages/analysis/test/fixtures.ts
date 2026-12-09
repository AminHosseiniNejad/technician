import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseExport } from '@technician/parser';
import type { ProgramModel } from '@technician/program-model';

const ROOT = fileURLToPath(new URL('../../../fixtures/', import.meta.url));

function loadFolder(dir: string): { path: string; data: Buffer }[] {
  const out: { path: string; data: Buffer }[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else out.push({ path: relative(dir, full).split('\\').join('/'), data: readFileSync(full) });
    }
  };
  walk(dir);
  return out;
}

export function tiaModel(): ProgramModel {
  return parseExport(loadFolder(join(ROOT, 'tia/conveyor-pump-line')));
}

export function classicModel(): ProgramModel {
  return parseExport(loadFolder(join(ROOT, 'classic/conveyor-demo')));
}
