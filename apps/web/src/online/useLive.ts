import { useEffect, useMemo, useState } from 'react';
import type { GatewayStatus, LiveValue, OnlineConfig } from '@technician/api-contract';
import { api } from '../api/client';
import { isStale, keepKeys, mergeValues, type LiveCell } from './liveValues';

export interface LiveState {
  values: Map<string, LiveCell>;
  status?: GatewayStatus;
  /** Client time of the last event (values or status). */
  lastMessageAt?: number;
  /** When the last status saying 'connected' arrived (confirms unchanged values are still current). */
  connectedAt?: number;
  /** The stream reported an error (EventSource reconnects by itself). */
  error: boolean;
  /** Ticks every second while active, so staleness is re-evaluated. */
  now: number;
  /** Subscribed (stream open, tab visible). */
  active: boolean;
}

/** Page visibility: live streams pause while the tab is hidden. */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible;
}

/**
 * Subscribes to the live values of exactly these keys while `enabled` and the page is visible.
 * Re-subscribes when the key set changes (block change) and closes the stream on unmount, toggle
 * off or hidden tab. Read-only: the stream only receives.
 */
export function useLiveValues(machineId: string, keys: readonly string[], enabled: boolean): LiveState {
  const visible = usePageVisible();
  const sig = useMemo(() => [...new Set(keys)].sort().join('\n'), [keys]);
  const active = enabled && visible && !!machineId && sig.length > 0;
  const [values, setValues] = useState<Map<string, LiveCell>>(() => new Map());
  const [status, setStatus] = useState<GatewayStatus>();
  const [lastMessageAt, setLast] = useState<number>();
  const [connectedAt, setConnectedAt] = useState<number>();
  const [error, setError] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const wanted = new Set(sig ? sig.split('\n') : []);
    setValues((prev) => keepKeys(prev, wanted));
    if (!active) return;
    const src = api.openLive(machineId, [...wanted]);
    const onValues = (e: MessageEvent<string>) => {
      try {
        const list = JSON.parse(e.data) as LiveValue[];
        const at = Date.now();
        setValues((prev) => mergeValues(prev, Array.isArray(list) ? list : [], at));
        setLast(at);
        setError(false);
      } catch {
        /* ignore a malformed event */
      }
    };
    const onStatus = (e: MessageEvent<string>) => {
      try {
        const st = JSON.parse(e.data) as GatewayStatus;
        const at = Date.now();
        setStatus(st);
        setLast(at);
        if (st.state === 'connected') setConnectedAt(at);
      } catch {
        /* ignore */
      }
    };
    const onError = () => setError(true);
    src.addEventListener('values', onValues);
    src.addEventListener('status', onStatus);
    src.addEventListener('error', onError);
    return () => {
      src.removeEventListener('values', onValues);
      src.removeEventListener('status', onStatus);
      src.removeEventListener('error', onError);
      src.close();
    };
  }, [machineId, sig, active]);

  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);

  return { values, status, lastMessageAt, connectedAt, error, now, active };
}

/** Online views are possible: enabled, certificate approved and the gateway connected. */
export function onlineReady(c: OnlineConfig | null | undefined): boolean {
  return !!c && c.enabled && !!c.status.serverCertificate?.approved && c.status.state === 'connected';
}

/** Staleness of one cell with the stream state folded in. */
export function staleIn(state: LiveState, cell: LiveCell, samplingMs: number): boolean {
  return isStale(cell, state.now, samplingMs, { lastMessageAt: state.lastMessageAt, connectedAt: state.connectedAt, connected: state.status ? state.status.state === 'connected' : undefined });
}
