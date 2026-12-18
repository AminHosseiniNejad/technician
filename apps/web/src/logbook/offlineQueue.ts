/**
 * Offline-first queue for logbook entries and their photos. Pure logic: the storage
 * (IndexedDB in the app, a Map in tests) and the API are injected.
 *
 * The queue holds only the signed-in user's own unsynced entries and photos; nothing
 * read from the API is ever stored here.
 */
import type { EntryInput, EntryPhoto, LogbookEntry, SaveEntryResponse } from '@technician/api-contract';

export interface QueuedEntry {
  /** Entry id (UUID created on the device). */
  id: string;
  /** Owner: only this user's session syncs it. */
  userId: string;
  userName: string;
  input: EntryInput;
  queuedAt: string;
  attempts: number;
  lastError?: string;
  /** Epoch ms; no automatic attempt before this. */
  nextAttemptAt?: number;
  /** The server refused it (4xx): no automatic retry, the user retries or discards. */
  rejected?: boolean;
}

export interface QueuedPhoto {
  id: string;
  entryId: string;
  userId: string;
  blob: Blob;
  fileName: string;
  contentType: string;
  queuedAt: string;
  attempts: number;
  lastError?: string;
  nextAttemptAt?: number;
  rejected?: boolean;
}

export interface QueueStore {
  listEntries(): Promise<QueuedEntry[]>;
  putEntry(e: QueuedEntry): Promise<void>;
  deleteEntry(id: string): Promise<void>;
  listPhotos(): Promise<QueuedPhoto[]>;
  putPhoto(p: QueuedPhoto): Promise<void>;
  deletePhoto(id: string): Promise<void>;
}

export interface SyncApi {
  saveEntry(id: string, input: EntryInput): Promise<SaveEntryResponse>;
  uploadPhoto(entryId: string, blob: Blob, fileName: string): Promise<EntryPhoto>;
}

/** Errors as the API client throws them: `status` 0 = no answer (offline). */
export interface ErrorLike {
  status?: number;
  message?: string;
}

export type ErrorClass = 'offline' | 'unauthorized' | 'rejected' | 'retry';

export function classifyError(e: unknown): ErrorClass {
  const status = (e as ErrorLike | null)?.status;
  if (status === undefined || status === 0) return 'offline';
  if (status === 401) return 'unauthorized';
  if (status === 408 || status === 429) return 'retry';
  if (status >= 400 && status < 500) return 'rejected';
  return 'retry';
}

/** Retry delay after `attempts` failed tries: 5 s, 10 s, 20 s ... capped at 5 min. */
export function backoffMs(attempts: number): number {
  return Math.min(5 * 60_000, 5_000 * 2 ** Math.max(0, attempts - 1));
}

/**
 * Put an edit in the queue. A second offline edit of the same entry replaces the queued
 * body but keeps the first edit's baseRevision (that is what the server saw last) and
 * its place in the queue.
 */
export function mergeQueued(existing: QueuedEntry | undefined, next: QueuedEntry): QueuedEntry {
  if (!existing) return next;
  const baseRevision = existing.input.baseRevision;
  return {
    ...next,
    queuedAt: existing.queuedAt,
    attempts: 0,
    lastError: undefined,
    nextAttemptAt: undefined,
    rejected: false,
    input: { ...next.input, baseRevision },
  };
}

export async function enqueueEntry(store: QueueStore, entry: QueuedEntry): Promise<QueuedEntry> {
  const existing = (await store.listEntries()).find((e) => e.id === entry.id);
  const merged = mergeQueued(existing, entry);
  await store.putEntry(merged);
  return merged;
}

export interface SyncResult {
  saved: SaveEntryResponse[];
  /** Saved, but somebody else saved a newer revision in between. */
  conflicts: SaveEntryResponse[];
  photosUploaded: number;
  /** Stopped early: no connection. */
  offline: boolean;
  /** Stopped early: session expired; queue kept until the user logs in again. */
  unauthorized: boolean;
  /** Items newly refused by the server in this run. */
  rejected: string[];
}

/**
 * Push the user's queued entries (oldest first), then the photos of entries that are on
 * the server. Stops at the first sign of being offline or logged out; everything not
 * confirmed by the server stays in the store.
 */
export async function syncQueue(
  store: QueueStore,
  api: SyncApi,
  opts: { userId: string; now?: number; force?: boolean },
): Promise<SyncResult> {
  const now = opts.now ?? Date.now();
  const result: SyncResult = { saved: [], conflicts: [], photosUploaded: 0, offline: false, unauthorized: false, rejected: [] };
  const due = (x: { userId: string; rejected?: boolean; nextAttemptAt?: number }) =>
    x.userId === opts.userId && (opts.force || (!x.rejected && (x.nextAttemptAt ?? 0) <= now));

  const entries = (await store.listEntries()).filter((e) => e.userId === opts.userId).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
  const stillQueued = new Set(entries.map((e) => e.id));

  const fail = <T extends QueuedEntry | QueuedPhoto>(x: T, e: unknown, cls: ErrorClass): T => {
    const attempts = x.attempts + 1;
    return {
      ...x,
      attempts,
      lastError: (e as ErrorLike)?.message ?? String(e),
      rejected: cls === 'rejected',
      nextAttemptAt: now + backoffMs(attempts),
    };
  };

  for (const entry of entries) {
    if (!due(entry)) continue;
    try {
      const res = await api.saveEntry(entry.id, entry.input);
      await store.deleteEntry(entry.id);
      stillQueued.delete(entry.id);
      result.saved.push(res);
      if (res.conflict) result.conflicts.push(res);
    } catch (e) {
      const cls = classifyError(e);
      if (cls === 'offline') return { ...result, offline: true };
      if (cls === 'unauthorized') return { ...result, unauthorized: true };
      await store.putEntry(fail(entry, e, cls));
      if (cls === 'rejected') result.rejected.push(entry.id);
    }
  }

  const photos = (await store.listPhotos()).filter((p) => p.userId === opts.userId).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
  for (const photo of photos) {
    // A photo is uploaded only once its entry exists on the server.
    if (stillQueued.has(photo.entryId) || !due(photo)) continue;
    try {
      await api.uploadPhoto(photo.entryId, photo.blob, photo.fileName);
      await store.deletePhoto(photo.id);
      result.photosUploaded++;
    } catch (e) {
      const cls = classifyError(e);
      if (cls === 'offline') return { ...result, offline: true };
      if (cls === 'unauthorized') return { ...result, unauthorized: true };
      await store.putPhoto(fail(photo, e, cls));
      if (cls === 'rejected') result.rejected.push(photo.id);
    }
  }
  return result;
}

/** Remove a queued entry and its photos (user chose to discard it). */
export async function discardEntry(store: QueueStore, entryId: string): Promise<void> {
  await store.deleteEntry(entryId);
  for (const p of await store.listPhotos()) if (p.entryId === entryId) await store.deletePhoto(p.id);
}

/** Number of unsynced items of a user: entries plus photos (photos of a queued entry count with it). */
export function pendingCount(entries: QueuedEntry[], photos: QueuedPhoto[], userId: string): number {
  const ids = new Set(entries.filter((e) => e.userId === userId).map((e) => e.id));
  const loosePhotos = photos.filter((p) => p.userId === userId && !ids.has(p.entryId)).length;
  return ids.size + loosePhotos;
}

/**
 * A queued entry shown in the logbook list before the server has it. Revision 0 marks
 * "not on the server yet"; for an edit of a known entry, the server copy is merged in.
 */
export function queuedAsEntry(q: QueuedEntry, server?: LogbookEntry): LogbookEntry {
  const i = q.input;
  return {
    id: q.id,
    machineId: i.machineId,
    type: i.type,
    status: i.status ?? server?.status ?? defaultStatus(i.type),
    title: i.title,
    body: i.body ?? '',
    occurredAt: i.occurredAt ?? server?.occurredAt ?? q.queuedAt,
    downtimeMinutes: i.downtimeMinutes,
    safety: i.safety ?? false,
    links: i.links ?? [],
    versionId: i.versionId ?? server?.versionId,
    revision: server?.revision ?? 0,
    authorName: server?.authorName ?? q.userName,
    createdAt: server?.createdAt ?? q.queuedAt,
    updatedAt: q.queuedAt,
    updatedByName: q.userName,
    photos: server?.photos ?? [],
    acknowledgements: server?.acknowledgements ?? [],
    changedSince: server?.changedSince ?? [],
    // v0.6: keep the 'program changed' flag of the queued input (not in the base type yet).
    ...((i as { programChanged?: boolean }).programChanged !== undefined ? { programChanged: (i as { programChanged?: boolean }).programChanged } : {}),
  } as LogbookEntry;
}

/** Faults and handovers start open; everything else is a record of something done. */
export function defaultStatus(type: EntryInput['type']): 'open' | 'closed' {
  return type === 'fault' || type === 'handover' ? 'open' : 'closed';
}

/** Server list + this machine's queued entries (queued copy wins), newest first. */
export function mergeWithQueued(server: LogbookEntry[], queued: QueuedEntry[], machineId: string): (LogbookEntry & { unsynced?: boolean })[] {
  const byId = new Map(server.map((e) => [e.id, e as LogbookEntry & { unsynced?: boolean }]));
  for (const q of queued) {
    if (q.input.machineId !== machineId) continue;
    byId.set(q.id, { ...queuedAsEntry(q, byId.get(q.id)), unsynced: true });
  }
  return [...byId.values()].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}

/** RFC 4122 v4 UUID. Uses crypto.randomUUID when available (secure contexts only; not plain-http LAN). */
export function uuidv4(rand: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  const b = rand(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function newId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  return typeof c?.randomUUID === 'function' ? c.randomUUID() : uuidv4();
}
