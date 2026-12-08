import type { ProgramModel } from '@technician/program-model';
import { buildIndex, type XrefIndex } from '@technician/xref';
import type { Db } from './db.js';
import { notFound } from './errors.js';

export interface LoadedVersion {
  id: string;
  machineId: string;
  model: ProgramModel;
  index: XrefIndex;
}

/**
 * Program versions are immutable, so their parsed model and cross-reference
 * index can be cached by id. Small LRU: a plant has few machines open at once.
 */
export class VersionCache {
  private readonly entries = new Map<string, Promise<LoadedVersion>>();
  constructor(
    private readonly db: Db,
    private readonly max = 8,
  ) {}

  get(id: string): Promise<LoadedVersion> {
    let p = this.entries.get(id);
    if (p) {
      this.entries.delete(id);
      this.entries.set(id, p);
      return p;
    }
    p = this.load(id);
    this.entries.set(id, p);
    p.catch(() => this.entries.delete(id));
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
    return p;
  }

  forget(id: string): void {
    this.entries.delete(id);
  }

  private async load(id: string): Promise<LoadedVersion> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Version');
    const { rows } = await this.db.query<{ id: string; machine_id: string; model: ProgramModel | string }>(
      'SELECT id, machine_id, model FROM program_versions WHERE id = $1',
      [id],
    );
    const row = rows[0];
    if (!row) throw notFound('Version');
    const model = typeof row.model === 'string' ? (JSON.parse(row.model) as ProgramModel) : row.model;
    return { id: row.id, machineId: row.machine_id, model, index: buildIndex(model) };
  }
}
