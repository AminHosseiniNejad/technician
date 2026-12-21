/**
 * Tiny IndexedDB wrapper implementing QueueStore. Two object stores, keyed by id:
 * "entries" (QueuedEntry) and "photos" (QueuedPhoto, with the image as a Blob).
 * When IndexedDB is unavailable (private mode on old Safari), falls back to memory so
 * saving still works for the session.
 */
import type { QueueStore, QueuedEntry, QueuedPhoto } from './offlineQueue';

// Kept from before the rename to Tagzon (v0.21): it holds logbook entries saved offline and not yet sent.
// A new name would hide them. Users never see it.
const DB_NAME = 'technician-offline';
const DB_VERSION = 1;
type StoreName = 'entries' | 'photos';

function promisify<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('entries')) db.createObjectStore('entries', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      // Another tab upgraded the schema: drop this connection, reopen next time.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

async function run<T>(name: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  const tx = db.transaction(name, mode);
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  const [result] = await Promise.all([promisify(fn(tx.objectStore(name))), done]);
  return result;
}

export const idbStore: QueueStore = {
  listEntries: () => run<QueuedEntry[]>('entries', 'readonly', (s) => s.getAll() as IDBRequest<QueuedEntry[]>),
  putEntry: async (e) => void (await run('entries', 'readwrite', (s) => s.put(e))),
  deleteEntry: async (id) => void (await run('entries', 'readwrite', (s) => s.delete(id))),
  listPhotos: () => run<QueuedPhoto[]>('photos', 'readonly', (s) => s.getAll() as IDBRequest<QueuedPhoto[]>),
  putPhoto: async (p) => void (await run('photos', 'readwrite', (s) => s.put(p))),
  deletePhoto: async (id) => void (await run('photos', 'readwrite', (s) => s.delete(id))),
};

/** In-memory QueueStore (tests, and fallback when IndexedDB cannot be opened). */
export function memoryStore(): QueueStore {
  const entries = new Map<string, QueuedEntry>();
  const photos = new Map<string, QueuedPhoto>();
  return {
    listEntries: async () => [...entries.values()],
    putEntry: async (e) => void entries.set(e.id, e),
    deleteEntry: async (id) => void entries.delete(id),
    listPhotos: async () => [...photos.values()],
    putPhoto: async (p) => void photos.set(p.id, p),
    deletePhoto: async (id) => void photos.delete(id),
  };
}

/** IndexedDB when it opens, otherwise memory (decided once, on first use). */
export function createStore(): QueueStore {
  let chosen: Promise<QueueStore> | null = null;
  const pick = () =>
    (chosen ??= (typeof indexedDB === 'undefined' ? Promise.reject(new Error('no indexedDB')) : openDb()).then(
      () => idbStore,
      () => memoryStore(),
    ));
  return {
    listEntries: async () => (await pick()).listEntries(),
    putEntry: async (e) => (await pick()).putEntry(e),
    deleteEntry: async (id) => (await pick()).deleteEntry(id),
    listPhotos: async () => (await pick()).listPhotos(),
    putPhoto: async (p) => (await pick()).putPhoto(p),
    deletePhoto: async (id) => (await pick()).deletePhoto(id),
  };
}
