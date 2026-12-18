import { randomUUID } from 'node:crypto';
import { hmiGraphicData, type InputFile } from '@technician/parser';
import { parseInWorker } from './parseExportJob.js';
import type { Db } from './db.js';
import { HttpError } from './errors.js';

/** v0.6: how the version arrived (upload token, export helper manifest). */
export interface VersionOrigin {
  /** e.g. "tia-export-helper" */
  source?: string | null;
  manifest?: unknown;
  /** Shown as "uploaded by" when there is no user (the upload token's name). */
  createdByLabel?: string | null;
  uploadTokenId?: string | null;
}

/** Parse a customer export and store it as the machine's next program version. Returns the version id. */
export async function storeVersion(db: Db, machineId: string, input: InputFile[], label: string | null, userId: string | null, origin: VersionOrigin = {}): Promise<string> {
  const { model, hash, stats } = await parseInWorker(input);
  if (!model.blocks.length && !model.tags.length && !model.hardware.length) {
    throw new HttpError(422, 'nothing-recognised', 'No PLC program, symbols or hardware recognised in the upload. Check the export recipe for your tool version.');
  }
  const id = randomUUID();
  await db.transaction(async (tx) => {
    const dup = await tx.query<{ id: string; seq: number }>('SELECT id, seq FROM program_versions WHERE machine_id = $1 AND export_hash = $2', [machineId, hash]);
    if (dup.rows.length) throw new HttpError(409, 'conflict', `This export is already stored as version ${dup.rows[0]!.seq}`, { versionId: dup.rows[0]!.id, seq: dup.rows[0]!.seq });
    const { rows } = await tx.query<{ next: number }>('SELECT coalesce(max(seq), 0) + 1 AS next FROM program_versions WHERE machine_id = $1', [machineId]);
    await tx.query(
      `INSERT INTO program_versions (id, machine_id, seq, export_hash, label, tool, tool_version, plc, stats, model, created_by, source, manifest, created_by_label, upload_token_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12,$13::jsonb,$14,$15)`,
      [id, machineId, rows[0]!.next, hash, label, model.source.tool, model.source.toolVersion ?? null, JSON.stringify(model.plc), JSON.stringify(stats), JSON.stringify(model), userId, origin.source ?? null, origin.manifest === undefined || origin.manifest === null ? null : JSON.stringify(origin.manifest), origin.createdByLabel ?? null, origin.uploadTokenId ?? null],
    );
    // v0.8: HMI pictures, stored with the version (the model holds their names, types and hashes).
    for (const g of hmiGraphicData(input, model)) {
      await tx.query('INSERT INTO hmi_graphics (version_id, device, name, mime, sha256, data) VALUES ($1,$2,$3,$4,$5,$6)', [id, g.device, g.name, g.mime, g.sha256, Buffer.from(g.data)]);
    }
  });
  return id;
}
