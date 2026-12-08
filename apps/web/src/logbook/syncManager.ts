/**
 * The app's single logbook sync engine: owns the queue store, runs syncQueue and tells
 * React about it. iPad Safari has no Background Sync, so sync runs on app start, on the
 * `online` event, when the page becomes visible and every 30 s while it is visible.
 */
import { useSyncExternalStore } from 'react';
import type { EntryInput, SaveEntryResponse, User } from '@technician/api-contract';
import { api } from '../api/client';
import { createStore } from './idbStore';
import { discardEntry, enqueueEntry, newId, pendingCount, syncQueue, type QueuedEntry, type QueuedPhoto, type QueueStore } from './offlineQueue';

export interface SyncState {
  userId: string | null;
  entries: QueuedEntry[];
  photos: QueuedPhoto[];
  pending: number;
  syncing: boolean;
  offline: boolean;
  needsLogin: boolean;
  /** Saves the server stored on top of a newer revision (shown until dismissed). */
  conflicts: SaveEntryResponse[];
  lastSyncAt?: number;
}

const INTERVAL_MS = 30_000;

class SyncManager {
  private store: QueueStore = createStore();
  private user: User | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private listeners = new Set<() => void>();
  private syncedListeners = new Set<(r: { changedIds: string[] }) => void>();
  state: SyncState = { userId: null, entries: [], photos: [], pending: 0, syncing: false, offline: false, needsLogin: false, conflicts: [] };

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  getState = () => this.state;
  onSynced(fn: (r: { changedIds: string[] }) => void) {
    this.syncedListeners.add(fn);
    return () => void this.syncedListeners.delete(fn);
  }

  private set(patch: Partial<SyncState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  private async refresh() {
    const uid = this.user?.id ?? null;
    const [entries, photos] = await Promise.all([this.store.listEntries(), this.store.listPhotos()]);
    const mine = entries.filter((e) => e.userId === uid);
    const myPhotos = photos.filter((p) => p.userId === uid);
    this.set({ userId: uid, entries: mine, photos: myPhotos, pending: uid ? pendingCount(entries, photos, uid) : 0 });
  }

  setUser(user: User | null) {
    if (user?.id === this.user?.id) {
      // Same user logged in again after the session expired: resume.
      if (user && this.state.needsLogin) {
        this.set({ needsLogin: false });
        void this.sync();
      }
      return;
    }
    this.user = user;
    this.set({ needsLogin: false, conflicts: [] });
    void this.refresh().then(() => this.sync());
  }

  /** Save to the device first, then try the server. Returns the entry id. */
  async enqueue(id: string, input: EntryInput, photos: File[] = []): Promise<string> {
    const u = this.user;
    if (!u) throw new Error('not logged in');
    const now = new Date().toISOString();
    await enqueueEntry(this.store, { id, userId: u.id, userName: u.displayName, input, queuedAt: now, attempts: 0 });
    for (const f of photos) {
      await this.store.putPhoto({
        id: newId(),
        entryId: id,
        userId: u.id,
        blob: f,
        fileName: f.name || 'photo.jpg',
        contentType: f.type || 'image/jpeg',
        queuedAt: now,
        attempts: 0,
      });
    }
    await this.refresh();
    void this.sync();
    return id;
  }

  /** Queue photos for an entry that is already on the server. */
  async enqueuePhotos(entryId: string, photos: File[]) {
    const u = this.user;
    if (!u || photos.length === 0) return;
    const now = new Date().toISOString();
    for (const f of photos)
      await this.store.putPhoto({ id: newId(), entryId, userId: u.id, blob: f, fileName: f.name || 'photo.jpg', contentType: f.type || 'image/jpeg', queuedAt: now, attempts: 0 });
    await this.refresh();
    void this.sync();
  }

  async discard(entryId: string) {
    await discardEntry(this.store, entryId);
    await this.refresh();
  }

  async discardPhoto(photoId: string) {
    await this.store.deletePhoto(photoId);
    await this.refresh();
  }

  dismissConflict(id: string) {
    this.set({ conflicts: this.state.conflicts.filter((c) => c.id !== id) });
  }

  /** Run a sync now; concurrent calls coalesce into one follow-up run. */
  sync(force = false): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const u = this.user;
    if (!u) return Promise.resolve();
    this.running = (async () => {
      do {
        this.again = false;
        this.set({ syncing: true });
        try {
          const r = await syncQueue(
            this.store,
            {
              saveEntry: (id, input) => api.saveEntry(id, input),
              uploadPhoto: (entryId, blob, name) => api.uploadEntryPhoto(entryId, blob, name),
            },
            { userId: u.id, force },
          );
          const conflicts = [...this.state.conflicts.filter((c) => !r.conflicts.some((x) => x.id === c.id)), ...r.conflicts];
          this.set({ offline: r.offline, needsLogin: r.unauthorized, conflicts, lastSyncAt: Date.now() });
          if (r.saved.length || r.photosUploaded) {
            const changedIds = r.saved.map((s) => s.id);
            for (const l of this.syncedListeners) l({ changedIds });
          }
        } catch {
          // Storage failure: keep state, try again on the next trigger.
        } finally {
          await this.refresh().catch(() => {});
          this.set({ syncing: false });
        }
        force = false;
      } while (this.again);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Install the sync triggers. Returns the cleanup. */
  start(): () => void {
    const onOnline = () => void this.sync();
    const onVisible = () => document.visibilityState === 'visible' && void this.sync();
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && this.state.pending > 0) void this.sync();
    }, INTERVAL_MS);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
  }
}

export const logbookSync = new SyncManager();

export function useSyncState(): SyncState {
  return useSyncExternalStore(logbookSync.subscribe, logbookSync.getState, logbookSync.getState);
}
