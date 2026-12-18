/**
 * Online mode of the code viewer: which keys the open views show (registry) and their live values.
 * Display only: nothing here sends a value. Writing is only the separate "Write values" service (src/write/), with
 * a write right, password + passkey per action and a second person's approval.
 */
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import type { Operand } from '@technician/api-contract';
import { useT } from '../i18n';
import { Icon } from '../util/Status';
import type { KeyLookup } from '../code/onlineKeys';
import { cellAge, formatLive, isGood, isWaiting, type LiveCell, type LiveFormat } from './liveValues';
import { staleIn, type LiveState } from './useLive';

export interface LiveCtx {
  on: boolean;
  samplingMs: number;
  state: LiveState;
  /** XrefKey of an operand in a block (undefined: literal / indirect / tags not loaded yet). */
  keyOf: (op: Operand, blockId: string) => string | undefined;
  /** Tag / block lookup for key naming (undefined until tags and blocks are loaded). */
  lookup?: KeyLookup;
}

export const LiveContext = createContext<LiveCtx | null>(null);

/** The live context when online mode is on, else null. */
export function useLive(): LiveCtx | null {
  const c = useContext(LiveContext);
  return c?.on ? c : null;
}

/** The live context whether online mode is on or not (key lookup for registering keys). */
export function useLiveRaw(): LiveCtx | null {
  return useContext(LiveContext);
}

type Register = (id: string, keys: readonly string[] | null) => void;
export const LiveKeysContext = createContext<Register>(() => {});

/** A view says which keys it shows (registered while mounted). */
export function useRegisterLiveKeys(id: string, keys: readonly string[]): void {
  const reg = useContext(LiveKeysContext);
  const sig = keys.join('\n');
  useEffect(() => {
    reg(id, sig ? sig.split('\n') : []);
    return () => reg(id, null);
  }, [id, sig, reg]);
}

export function LiveKeysProvider({ register, children }: { register: Register; children: ReactNode }) {
  return <LiveKeysContext.Provider value={register}>{children}</LiveKeysContext.Provider>;
}

/** Current cell and staleness of a key (undefined when online mode is off). */
export function useLiveCell(key: string | undefined): { cell?: LiveCell; stale: boolean } | undefined {
  const live = useLive();
  if (!live || !key) return undefined;
  const cell = live.state.values.get(key);
  return { cell, stale: cell ? staleIn(live.state, cell, live.samplingMs) : false };
}

/** Inline value after an operand (text views, cone, xref sheet). Renders nothing when offline. */
export function LiveValueBadge({ k, format }: { k: string | undefined; format?: LiveFormat }) {
  const c = useLiveCell(k);
  const live = useLive();
  if (!c || !live) return null;
  return <LiveValueView cell={c.cell} stale={c.stale} format={format} now={live.state.now} />;
}

export function LiveValueView({ cell, stale, format, now }: { cell?: LiveCell; stale: boolean; format?: LiveFormat; now: number }) {
  const t = useT();
  if (!cell || isWaiting(cell.quality))
    return (
      <span className="live-val live-wait" title={t('online.waiting')}>
        …<span className="visually-hidden"> {t('online.waiting')}</span>
      </span>
    );
  if (!isGood(cell.quality))
    return (
      <span className="live-val live-bad" title={t('online.quality', { q: cell.quality })}>
        ?<span className="visually-hidden"> {t('online.quality', { q: cell.quality })}</span>
      </span>
    );
  const text = formatLive(cell.value, format);
  const isBool = typeof cell.value === 'boolean';
  const age = Math.round(cellAge(cell, now) / 1000);
  const cls = `live-val${isBool ? (cell.value ? ' live-true' : ' live-false') : ''}${stale ? ' is-stale' : ''}`;
  return (
    <span className={cls} title={stale ? t('online.staleTitle', { s: age }) : t('online.valueTitle', { v: text })}>
      {stale && <Icon name="clock" />}
      {text}
      {isBool && <span className="visually-hidden"> ({cell.value ? t('online.true') : t('online.false')})</span>}
      {stale && <span className="visually-hidden"> {t('online.staleTitle', { s: age })}</span>}
    </span>
  );
}
