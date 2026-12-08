import { describe, expect, it } from 'vitest';
import type { EntryInput, EntryPhoto, LogbookEntry, SaveEntryResponse } from '@technician/api-contract';
import { memoryStore } from './idbStore';
import {
  backoffMs,
  classifyError,
  discardEntry,
  enqueueEntry,
  mergeQueued,
  mergeWithQueued,
  pendingCount,
  queuedAsEntry,
  syncQueue,
  uuidv4,
  type QueuedEntry,
  type QueuedPhoto,
  type SyncApi,
} from './offlineQueue';

const input = (over: Partial<EntryInput> = {}): EntryInput => ({ machineId: 'm1', type: 'fault', title: 'Motor stops', ...over });
const queued = (id: string, over: Partial<QueuedEntry> = {}): QueuedEntry => ({
  id,
  userId: 'u1',
  userName: 'Tech A',
  input: input(),
  queuedAt: `2026-12-08T10:00:0${id.slice(-1)}Z`,
  attempts: 0,
  ...over,
});
const photo = (id: string, entryId: string, over: Partial<QueuedPhoto> = {}): QueuedPhoto => ({
  id,
  entryId,
  userId: 'u1',
  blob: new Blob(['x'], { type: 'image/jpeg' }),
  fileName: `${id}.jpg`,
  contentType: 'image/jpeg',
  queuedAt: '2026-12-08T10:00:00Z',
  attempts: 0,
  ...over,
});

function serverEntry(id: string, i: EntryInput, revision = 1): SaveEntryResponse {
  return {
    id,
    machineId: i.machineId,
    type: i.type,
    status: i.status ?? 'open',
    title: i.title,
    body: i.body ?? '',
    occurredAt: i.occurredAt ?? '2026-12-08T10:00:00Z',
    safety: !!i.safety,
    links: i.links ?? [],
    revision,
    authorName: 'Tech A',
    createdAt: '2026-12-08T10:00:00Z',
    updatedAt: '2026-12-08T10:00:00Z',
    updatedByName: 'Tech A',
    photos: [],
    acknowledgements: [],
    changedSince: [],
  };
}

/** Fake API recording calls; `fail` decides per call whether to throw. */
function fakeApi(fail: (kind: 'entry' | 'photo', id: string) => { status: number; message: string } | undefined = () => undefined) {
  const calls: string[] = [];
  const api: SyncApi = {
    async saveEntry(id, i) {
      calls.push(`save:${id}`);
      const err = fail('entry', id);
      if (err) throw err;
      return serverEntry(id, i);
    },
    async uploadPhoto(entryId, _blob, name) {
      calls.push(`photo:${entryId}:${name}`);
      const err = fail('photo', name);
      if (err) throw err;
      return { id: name, fileName: name, contentType: 'image/jpeg', bytes: 1, createdAt: '' } satisfies EntryPhoto;
    },
  };
  return { api, calls };
}

describe('classifyError / backoff', () => {
  it('sorts errors into offline, unauthorized, rejected and retry', () => {
    expect(classifyError({ status: 0 })).toBe('offline');
    expect(classifyError(new TypeError('Failed to fetch'))).toBe('offline');
    expect(classifyError({ status: 401 })).toBe('unauthorized');
    expect(classifyError({ status: 400 })).toBe('rejected');
    expect(classifyError({ status: 413 })).toBe('rejected');
    expect(classifyError({ status: 429 })).toBe('retry');
    expect(classifyError({ status: 503 })).toBe('retry');
  });
  it('backs off exponentially up to five minutes', () => {
    expect(backoffMs(1)).toBe(5_000);
    expect(backoffMs(2)).toBe(10_000);
    expect(backoffMs(3)).toBe(20_000);
    expect(backoffMs(20)).toBe(300_000);
  });
});

describe('enqueue', () => {
  it('a second offline edit keeps the first base revision and queue position', async () => {
    const store = memoryStore();
    await enqueueEntry(store, queued('e1', { input: input({ title: 'A', baseRevision: 3 }), queuedAt: '2026-12-08T09:00:00Z' }));
    await enqueueEntry(store, queued('e1', { input: input({ title: 'B', baseRevision: 4 }), queuedAt: '2026-12-08T09:30:00Z' }));
    const [e] = await store.listEntries();
    expect(e!.input.title).toBe('B');
    expect(e!.input.baseRevision).toBe(3);
    expect(e!.queuedAt).toBe('2026-12-08T09:00:00Z');
  });
  it('a re-queued item loses its error state', () => {
    const m = mergeQueued(queued('e1', { attempts: 4, rejected: true, lastError: 'bad' }), queued('e1'));
    expect(m.attempts).toBe(0);
    expect(m.rejected).toBe(false);
    expect(m.lastError).toBeUndefined();
  });
});

describe('syncQueue', () => {
  it('saves entries oldest first and removes them from the store', async () => {
    const store = memoryStore();
    await store.putEntry(queued('e2'));
    await store.putEntry(queued('e1'));
    const { api, calls } = fakeApi();
    const r = await syncQueue(store, api, { userId: 'u1', now: 0 });
    expect(calls).toEqual(['save:e1', 'save:e2']);
    expect(r.saved.map((s) => s.id)).toEqual(['e1', 'e2']);
    expect(await store.listEntries()).toEqual([]);
  });

  it('stops when offline and keeps everything', async () => {
    const store = memoryStore();
    await store.putEntry(queued('e1'));
    await store.putEntry(queued('e2'));
    await store.putPhoto(photo('p1', 'e1'));
    const { api, calls } = fakeApi(() => ({ status: 0, message: 'Network error' }));
    const r = await syncQueue(store, api, { userId: 'u1', now: 0 });
    expect(r.offline).toBe(true);
    expect(calls).toEqual(['save:e1']);
    expect((await store.listEntries()).map((e) => e.attempts)).toEqual([0, 0]);
    expect(await store.listPhotos()).toHaveLength(1);
  });

  it('stops on 401 and keeps the queue for after the next login', async () => {
    const store = memoryStore();
    await store.putEntry(queued('e1'));
    const { api } = fakeApi(() => ({ status: 401, message: 'Login required' }));
    const r = await syncQueue(store, api, { userId: 'u1', now: 0 });
    expect(r.unauthorized).toBe(true);
    expect(await store.listEntries()).toHaveLength(1);
  });

  it('a server error schedules a retry with backoff and the rest continues', async () => {
    const store = memoryStore();
    await store.putEntry(queued('e1'));
    await store.putEntry(queued('e2'));
    const { api } = fakeApi((_k, id) => (id === 'e1' ? { status: 500, message: 'boom' } : undefined));
    const r = await syncQueue(store, api, { userId: 'u1', now: 1000 });
    expect(r.saved.map((s) => s.id)).toEqual(['e2']);
    const [left] = await store.listEntries();
    expect(left).toMatchObject({ id: 'e1', attempts: 1, lastError: 'boom', rejected: false, nextAttemptAt: 1000 + 5_000 });

    // Not due yet: skipped. Due: retried.
    const second = fakeApi();
    await syncQueue(store, second.api, { userId: 'u1', now: 2000 });
    expect(second.calls).toEqual([]);
    await syncQueue(store, second.api, { userId: 'u1', now: 7000 });
    expect(second.calls).toEqual(['save:e1']);
    expect(await store.listEntries()).toEqual([]);
  });

  it('a 4xx refusal is kept as rejected and only retried when forced', async () => {
    const store = memoryStore();
    await store.putEntry(queued('e1'));
    const { api } = fakeApi(() => ({ status: 400, message: 'title is required' }));
    const r = await syncQueue(store, api, { userId: 'u1', now: 0 });
    expect(r.rejected).toEqual(['e1']);
    expect((await store.listEntries())[0]!.rejected).toBe(true);

    const later = fakeApi();
    await syncQueue(store, later.api, { userId: 'u1', now: 10 ** 9 });
    expect(later.calls).toEqual([]);
    await syncQueue(store, later.api, { userId: 'u1', now: 0, force: true });
    expect(later.calls).toEqual(['save:e1']);
  });

  it('reports conflicts', async () => {
    const store = memoryStore();
    await store.putEntry(queued('e1', { input: input({ baseRevision: 1 }) }));
    const api: SyncApi = {
      saveEntry: async (id, i) => ({ ...serverEntry(id, i, 3), conflict: true }),
      uploadPhoto: async () => {
        throw new Error('unused');
      },
    };
    const r = await syncQueue(store, api, { userId: 'u1', now: 0 });
    expect(r.conflicts.map((c) => c.id)).toEqual(['e1']);
    expect(await store.listEntries()).toEqual([]);
  });

  it('uploads photos only after their entry is on the server', async () => {
    const store = memoryStore();
    await store.putEntry(queued('e1'));
    await store.putPhoto(photo('p1', 'e1'));
    await store.putPhoto(photo('p2', 'old-entry'));
    const { api, calls } = fakeApi((k, id) => (k === 'entry' && id === 'e1' ? { status: 503, message: 'busy' } : undefined));
    const r = await syncQueue(store, api, { userId: 'u1', now: 0 });
    expect(calls).toEqual(['save:e1', 'photo:old-entry:p2.jpg']);
    expect(r.photosUploaded).toBe(1);
    expect((await store.listPhotos()).map((p) => p.id)).toEqual(['p1']);

    const next = fakeApi();
    await syncQueue(store, next.api, { userId: 'u1', now: 10 ** 9 });
    expect(next.calls).toEqual(['save:e1', 'photo:e1:p1.jpg']);
    expect(await store.listPhotos()).toEqual([]);
  });

  it('never syncs another user’s queued items', async () => {
    const store = memoryStore();
    await store.putEntry(queued('e1', { userId: 'u2' }));
    await store.putPhoto(photo('p1', 'x', { userId: 'u2' }));
    const { api, calls } = fakeApi();
    await syncQueue(store, api, { userId: 'u1', now: 0 });
    expect(calls).toEqual([]);
    expect(await store.listEntries()).toHaveLength(1);
  });
});

describe('helpers', () => {
  it('discardEntry removes the entry and its photos', async () => {
    const store = memoryStore();
    await store.putEntry(queued('e1'));
    await store.putPhoto(photo('p1', 'e1'));
    await store.putPhoto(photo('p2', 'e2'));
    await discardEntry(store, 'e1');
    expect(await store.listEntries()).toEqual([]);
    expect((await store.listPhotos()).map((p) => p.id)).toEqual(['p2']);
  });

  it('pendingCount counts entries plus photos of synced entries, per user', () => {
    const entries = [queued('e1'), queued('e2'), queued('e3', { userId: 'u2' })];
    const photos = [photo('p1', 'e1'), photo('p2', 'done'), photo('p3', 'done', { userId: 'u2' })];
    expect(pendingCount(entries, photos, 'u1')).toBe(3);
    expect(pendingCount(entries, photos, 'u2')).toBe(2);
  });

  it('queuedAsEntry shows a new entry with revision 0 and default status', () => {
    const e = queuedAsEntry(queued('e1', { input: input({ type: 'fix' }) }));
    expect(e).toMatchObject({ id: 'e1', revision: 0, status: 'closed', authorName: 'Tech A', photos: [] });
    expect(queuedAsEntry(queued('e2', { input: input({ type: 'handover' }) })).status).toBe('open');
  });

  it('queuedAsEntry keeps server facts of an edited entry', () => {
    const server = { ...serverEntry('e1', input(), 4), authorName: 'Tech B', acknowledgements: [{ userName: 'X', at: 't' }] } as LogbookEntry;
    const e = queuedAsEntry(queued('e1', { input: input({ title: 'New title' }) }), server);
    expect(e).toMatchObject({ title: 'New title', revision: 4, authorName: 'Tech B', updatedByName: 'Tech A' });
    expect(e.acknowledgements).toHaveLength(1);
  });

  it('mergeWithQueued overlays queued entries of the machine, newest first', () => {
    const s1 = serverEntry('e1', input({ title: 'old', occurredAt: '2026-12-01T00:00:00Z' }));
    const s2 = serverEntry('e2', input({ title: 'other', occurredAt: '2026-12-02T00:00:00Z' }));
    const list = mergeWithQueued(
      [s2, s1],
      [
        queued('e1', { input: input({ title: 'edited', occurredAt: '2026-12-01T00:00:00Z' }) }),
        queued('e3', { input: input({ title: 'new', occurredAt: '2026-12-03T00:00:00Z' }) }),
        queued('e4', { input: input({ machineId: 'm2' }) }),
      ],
      'm1',
    );
    expect(list.map((e) => [e.id, e.title, !!e.unsynced])).toEqual([
      ['e3', 'new', true],
      ['e2', 'other', false],
      ['e1', 'edited', true],
    ]);
  });

  it('uuidv4 sets version and variant bits', () => {
    const id = uuidv4((b) => b.fill(0xff));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuidv4()).not.toBe(uuidv4());
  });
});
