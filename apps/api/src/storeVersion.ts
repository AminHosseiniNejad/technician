import { randomUUID } from 'node:crypto';
import { exportHash, parseExport, type InputFile } from '@technician/parser';
import { versionStats } from '@technician/xref';
import type { Db } from './db.js';
import { HttpError } from './errors.js';

/** Parse a customer export and store it as the machine's next program version. Returns the version id. */
export async function storeVersion(db: Db, machineId: string, input: InputFile[], label: string | null, userId: string | null): Promise<string> {
  const model = parseExport(input);
  if (!model.blocks.length && !model.tags.length && !model.hardware.length) {
    throw new HttpError(422, 'nothing-recognised', 'No PLC program, symbols or hardware recognised in the upload. Check the export recipe for your tool version.');
  }
  const hash = exportHash(model);
  const stats = versionStats(model);
  const id = randomUUID();
  await db.transaction(async (tx) => {
    const dup = await tx.query<{ seq: number }>('SELECT seq FROM program_versions WHERE machine_id = $1 AND export_hash = $2', [machineId, hash]);
    if (dup.rows.length) throw new HttpError(409, 'conflict', `This export is already stored as version ${dup.rows[0]!.seq}`);
    const { rows } = await tx.query<{ next: number }>('SELECT coalesce(max(seq), 0) + 1 AS next FROM program_versions WHERE machine_id = $1', [machineId]);
    await tx.query(
      `INSERT INTO program_versions (id, machine_id, seq, export_hash, label, tool, tool_version, plc, stats, model, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11)`,
      [id, machineId, rows[0]!.next, hash, label, model.source.tool, model.source.toolVersion ?? null, JSON.stringify(model.plc), JSON.stringify(stats), JSON.stringify(model), userId],
    );
  });
  return id;
}
