/**
 * Worker thread that parses one customer export (parser + version hash + stats), so a large upload does not block the
 * API's event loop. Started by parseInWorker() in parseExportJob.ts; receives the InputFile[] and posts back
 * { model, hash, stats } or { error }.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { exportHash, parseExport, type InputFile } from '@tagzon/parser';
import { versionStats } from '@tagzon/xref';

const input = (workerData as { input: InputFile[] }).input;
try {
  const model = parseExport(input);
  parentPort!.postMessage({ model, hash: exportHash(model), stats: versionStats(model) });
} catch (e) {
  parentPort!.postMessage({ error: e instanceof Error ? e.message : String(e) });
}
