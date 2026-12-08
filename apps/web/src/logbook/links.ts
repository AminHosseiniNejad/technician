/** Pure helpers for logbook links, filters and the shift view. */
import type { BlockSummary, EntryLink, EntryStatus, EntryType, LogbookEntry } from '@technician/api-contract';

/** Block a link points into (block or network link), else undefined. */
export function linkBlockId(l: EntryLink): string | undefined {
  if (l.kind === 'block') return l.ref;
  if (l.kind === 'network') return l.ref.split('#')[0];
  return undefined;
}

export function networkIndex(l: EntryLink): number | undefined {
  if (l.kind !== 'network') return undefined;
  const n = Number(l.ref.split('#')[1]);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/**
 * In-app path a link opens (code tab, xref sheet, hardware tab). Documents are opened as
 * files by the caller; alarms have no page yet (undefined).
 */
export function linkPath(l: EntryLink, machineId: string, versionId: string | undefined): string | undefined {
  const m = `/machines/${encodeURIComponent(machineId)}`;
  if (l.kind === 'document') return undefined;
  if (!versionId) return undefined;
  const v = `${m}/versions/${encodeURIComponent(versionId)}`;
  switch (l.kind) {
    case 'block':
      return `${v}/blocks/${encodeURIComponent(l.ref)}`;
    case 'network': {
      const bid = linkBlockId(l)!;
      const n = networkIndex(l);
      return `${v}/blocks/${encodeURIComponent(bid)}${n ? `#n${n}` : ''}`;
    }
    case 'tag':
      return `${v}/blocks?xref=${encodeURIComponent(l.ref)}`;
    case 'hardware':
      return `${v}/hardware`;
    default:
      return undefined;
  }
}

type BlockLike = Pick<BlockSummary, 'id' | 'kind' | 'name'> & { number?: number };

export const blockCode = (b: BlockLike) => (b.number !== undefined ? `${b.kind}${b.number}` : b.kind);

export function blockLink(b: BlockLike, versionId: string): EntryLink {
  return { kind: 'block', ref: b.id, label: `${blockCode(b)} ${b.name}`, versionId };
}

export function networkLink(b: BlockLike, index: number, versionId: string, title?: string): EntryLink {
  return { kind: 'network', ref: `${b.id}#${index}`, label: `${blockCode(b)} ${b.name} · NW ${index}${title ? ` ${title}` : ''}`, versionId };
}

/** Link for an xref key. Block keys become block links; every operand key is a "tag" link. */
export function xrefLink(key: string, label: string, versionId: string): EntryLink {
  if (key.startsWith('block:')) return { kind: 'block', ref: key.slice('block:'.length), label, versionId };
  return { kind: 'tag', ref: key, label, versionId };
}

/** Count of entries per network index of one block (from entries linked to the block). */
export function networkCounts(entries: Pick<LogbookEntry, 'links'>[], blockId: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const e of entries) {
    const seen = new Set<number>();
    for (const l of e.links) {
      if (l.kind !== 'network' || linkBlockId(l) !== blockId) continue;
      const n = networkIndex(l);
      if (n && !seen.has(n)) {
        seen.add(n);
        out.set(n, (out.get(n) ?? 0) + 1);
      }
    }
  }
  return out;
}

export interface LogFilter {
  type?: EntryType;
  status?: EntryStatus;
  q?: string;
  linked?: string;
}

/** Same filter the server applies, for entries that exist only on the device. */
export function matchesFilter(e: LogbookEntry, f: LogFilter): boolean {
  const s = f.q?.trim().toLowerCase();
  return (
    (!f.type || e.type === f.type) &&
    (!f.status || e.status === f.status) &&
    (!f.linked || e.links.some((l) => l.ref === f.linked || l.ref.startsWith(`${f.linked}#`))) &&
    (!s || [e.title, e.body, ...e.links.map((l) => l.label)].some((x) => x.toLowerCase().includes(s)))
  );
}

/** The signed-in user. Ids decide when present; names only for data without ids. */
export interface Me {
  id: string;
  name: string;
}
export const isAckedBy = (e: LogbookEntry, me: Me) => e.acknowledgements.some((a) => (a.userId ? a.userId === me.id : a.userName === me.name));

/** Handover the given user still has to acknowledge (not their own). */
export const needsAck = (e: LogbookEntry, me: Me) =>
  e.type === 'handover' && (e.authorId ? e.authorId !== me.id : e.authorName !== me.name) && !isAckedBy(e, me);

export interface ShiftGroup {
  machineId: string;
  entries: LogbookEntry[];
  toAck: number;
}

/**
 * Shift view: open entries grouped by machine. Inside a group: handovers I still have
 * to acknowledge first, then safety-relevant, then newest first. Groups with handovers
 * to acknowledge come first, then by their newest entry.
 */
export function groupShift(entries: LogbookEntry[], me: Me): ShiftGroup[] {
  const rank = (e: LogbookEntry) => (needsAck(e, me) ? 0 : e.safety ? 1 : 2);
  const groups = new Map<string, LogbookEntry[]>();
  for (const e of entries) {
    if (e.status !== 'open') continue;
    const list = groups.get(e.machineId) ?? [];
    list.push(e);
    groups.set(e.machineId, list);
  }
  const out = [...groups.entries()].map(([machineId, list]) => ({
    machineId,
    entries: list.sort((a, b) => rank(a) - rank(b) || b.occurredAt.localeCompare(a.occurredAt)),
    toAck: list.filter((e) => needsAck(e, me)).length,
  }));
  const newest = (g: ShiftGroup) => g.entries.reduce((m, e) => (e.occurredAt > m ? e.occurredAt : m), '');
  return out.sort((a, b) => Number(b.toAck > 0) - Number(a.toAck > 0) || newest(b).localeCompare(newest(a)));
}

/** ISO -> value for <input type="datetime-local"> in local time. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
