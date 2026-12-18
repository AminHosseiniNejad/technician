/**
 * Parses an export off the request thread. The worker (parseWorker.ts) inherits the process's loader flags, so under
 * `tsx` (dev) it runs the TypeScript file directly; the Compose image runs the bundled parseWorker.js next to main.js
 * (apps/api/build.mjs). Where a worker cannot load it (the test
 * runner, which transforms TypeScript in-process), the parse runs inline and that is logged once.
 * TECHNICIAN_PARSE_WORKER=off forces inline parsing.
 */
import { Worker } from 'node:worker_threads';
import { exportHash, parseExport, type InputFile } from '@technician/parser';
import type { ProgramModel } from '@technician/program-model';
import { versionStats } from '@technician/xref';

export interface ParsedExport {
  model: ProgramModel;
  hash: string;
  stats: ReturnType<typeof versionStats>;
}

// The test runner transforms TypeScript in-process; a worker there cannot load the .ts sources.
let workerUnavailable = process.env.TECHNICIAN_PARSE_WORKER === 'off' || !!process.env.VITEST;

function parseInline(input: InputFile[]): ParsedExport {
  const model = parseExport(input);
  return { model, hash: exportHash(model), stats: versionStats(model) };
}

/** True when the error means "this runtime cannot start a TypeScript worker", not a parse problem. */
function isLoaderError(e: unknown): boolean {
  const code = (e as { code?: string })?.code ?? '';
  const msg = e instanceof Error ? e.message : String(e);
  return code === 'ERR_UNKNOWN_FILE_EXTENSION' || code === 'ERR_MODULE_NOT_FOUND' || /Unknown file extension|Cannot find (module|package)/.test(msg);
}

function runWorker(input: InputFile[]): Promise<ParsedExport> {
  return new Promise((resolve, reject) => {
    // From source (tsx) the worker is parseWorker.ts; in the bundled build (apps/api/build.mjs) it is parseWorker.js.
    const worker = import.meta.url.endsWith('.ts') ? './parseWorker.ts' : './parseWorker.js';
    const w = new Worker(new URL(worker, import.meta.url), { workerData: { input } });
    let settled = false;
    w.once('message', (m: ParsedExport | { error: string }) => {
      settled = true;
      void w.terminate();
      if ('error' in m) reject(new Error(m.error));
      else resolve(m);
    });
    w.once('error', (e) => {
      if (settled) return;
      settled = true;
      reject(e);
    });
    w.once('exit', (code) => {
      if (!settled) {
        settled = true;
        reject(new Error(`parse worker exited with code ${code}`));
      }
    });
  });
}

export async function parseInWorker(input: InputFile[]): Promise<ParsedExport> {
  if (workerUnavailable) return parseInline(input);
  try {
    return await runWorker(input);
  } catch (e) {
    if (!isLoaderError(e)) throw e;
    workerUnavailable = true;
    console.warn(`parse worker unavailable in this runtime (${e instanceof Error ? e.message : e}); parsing inline`);
    return parseInline(input);
  }
}
