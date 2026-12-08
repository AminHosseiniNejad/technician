import { useEffect, useSyncExternalStore } from 'react';
import type { LoopCheck } from '@technician/api-contract';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { qk } from '../api/hooks';
import { useUser } from '../auth/AuthContext';
import { localPointStore, PointQueue } from './pointQueue';

/** One queue per tab, shared by every loop-check view. */
export const loopQueue = new PointQueue(localPointStore(), (checkId, key, input) => api.saveLoopPoint(checkId, key, input));

let version = 0;
loopQueue.subscribe(() => {
  version++;
});
const subscribe = (cb: () => void) => loopQueue.subscribe(cb);
const snapshot = () => version;

/**
 * Re-renders on queue changes and drives sending: every 1.5 s checks for due items,
 * and retries everything at once when the device comes back online.
 */
export function useLoopQueue(): PointQueue {
  useSyncExternalStore(subscribe, snapshot, snapshot);
  const user = useUser();
  const qc = useQueryClient();
  useEffect(() => {
    if (!user) return;
    let stopped = false;
    const tick = async () => {
      const due = loopQueue.nextDue(user.id);
      if (due === undefined || due > Date.now()) return;
      const r = await loopQueue.flush(user.id);
      if (stopped) return;
      for (const [id, check] of r.checks) {
        qc.setQueryData(qk.loopCheck(id), check);
        void qc.invalidateQueries({ queryKey: qk.loopChecks(check.machineId) });
      }
    };
    const timer = window.setInterval(() => void tick(), 1500);
    const online = () => {
      loopQueue.retryAll();
      void tick();
    };
    window.addEventListener('online', online);
    void tick();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('online', online);
    };
  }, [user, qc]);
  return loopQueue;
}

/** Kick an immediate send attempt (after recording a result). */
export function flushSoon(userId: string | undefined, onDone?: (checks: Map<string, LoopCheck>) => void): void {
  if (!userId) return;
  void loopQueue.flush(userId).then((r) => onDone?.(r.checks));
}

const NAMES_KEY = 'technician.loop.names';

/** The two names (at the device / at the PLC) are remembered for the browser session. */
export function loadNames(): { checkedByName: string; witnessName: string } {
  try {
    const raw = sessionStorage.getItem(NAMES_KEY);
    if (raw) return JSON.parse(raw) as { checkedByName: string; witnessName: string };
  } catch {
    /* ignore */
  }
  return { checkedByName: '', witnessName: '' };
}

export function saveNames(n: { checkedByName: string; witnessName: string }): void {
  try {
    sessionStorage.setItem(NAMES_KEY, JSON.stringify(n));
  } catch {
    /* ignore */
  }
}
