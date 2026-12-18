import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { MalwareScanner } from './malwareScan.js';

/**
 * Content-addressed file store: files/<aa>/<sha256>. Identical uploads are stored once. Every file is checked by the
 * malware scanner first (malwareScan.ts; a no-op unless TECHNICIAN_CLAMD is set).
 */
export class FileStore {
  constructor(
    private readonly root: string,
    private readonly scanner?: MalwareScanner,
  ) {}

  async put(data: Buffer): Promise<string> {
    if (this.scanner) await this.scanner.check(data);
    const sha256 = createHash('sha256').update(data).digest('hex');
    const file = this.pathFor(sha256);
    await fs.mkdir(path.dirname(file), { recursive: true });
    try {
      await fs.access(file);
    } catch {
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, data);
      await fs.rename(tmp, file);
    }
    return sha256;
  }

  async get(sha256: string): Promise<Buffer> {
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('bad hash');
    return fs.readFile(this.pathFor(sha256));
  }

  /** v0.17: delete a stored file (callers check first that no record refers to it any more). Missing files are fine. */
  async remove(sha256: string): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('bad hash');
    await fs.rm(this.pathFor(sha256), { force: true });
  }

  private pathFor(sha256: string): string {
    return path.join(this.root, sha256.slice(0, 2), sha256);
  }
}
