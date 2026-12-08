import type { EntryLink } from '@technician/api-contract';
import { diffVersions } from '@technician/xref';
import type { VersionCache } from './versionCache.js';

/**
 * "Changed since": which linked blocks differ between the version a logbook entry
 * was written against and the machine's latest version. Block-level diffs are
 * cached per (old, latest) version pair; versions are immutable, so entries never go stale.
 */
export class ChangedSince {
  private readonly pairs = new Map<string, Promise<Set<string>>>();
  constructor(
    private readonly versions: VersionCache,
    private readonly max = 64,
  ) {}

  /** Block ids changed or removed between `fromVersion` and `latestVersion` (same machine only). */
  changedBlocks(fromVersion: string, latestVersion: string): Promise<Set<string>> {
    if (fromVersion === latestVersion) return Promise.resolve(new Set());
    const key = `${fromVersion}|${latestVersion}`;
    let p = this.pairs.get(key);
    if (p) {
      this.pairs.delete(key);
      this.pairs.set(key, p);
      return p;
    }
    p = this.compute(fromVersion, latestVersion);
    this.pairs.set(key, p);
    p.catch(() => this.pairs.delete(key));
    while (this.pairs.size > this.max) this.pairs.delete(this.pairs.keys().next().value!);
    return p;
  }

  private async compute(fromVersion: string, latestVersion: string): Promise<Set<string>> {
    const [before, after] = await Promise.all([this.versions.get(fromVersion), this.versions.get(latestVersion)]);
    if (before.machineId !== after.machineId) return new Set();
    return new Set(
      diffVersions(after.model, before.model)
        .filter((d) => d.status === 'changed' || d.status === 'removed')
        .map((d) => d.blockId),
    );
  }

  /**
   * For one entry: linked block ids (block and network links) whose code changed.
   * A link without its own versionId falls back to the entry's versionId.
   */
  async forLinks(links: EntryLink[], entryVersionId: string | undefined, latestVersionId: string | undefined): Promise<string[]> {
    if (!latestVersionId) return [];
    const out = new Set<string>();
    for (const l of links) {
      if (l.kind !== 'block' && l.kind !== 'network') continue;
      const from = l.versionId ?? entryVersionId;
      if (!from || from === latestVersionId) continue;
      const blockId = linkBlockId(l);
      try {
        if ((await this.changedBlocks(from, latestVersionId)).has(blockId)) out.add(blockId);
      } catch {
        // Unknown or unreadable version: nothing to report.
      }
    }
    return [...out];
  }
}

/** block link: ref is the blockId; network link: `${blockId}#${index}`. */
export const linkBlockId = (l: EntryLink) => (l.kind === 'network' ? l.ref.replace(/#[^#]*$/, '') : l.ref);
