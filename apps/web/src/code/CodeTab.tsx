import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { Operand } from '@technician/api-contract';
import { useBlocks, useOnlineConfig, useTags } from '../api/hooks';
import { LiveContext, LiveKeysProvider, type LiveCtx } from '../online/LiveContext';
import { onlineReady, useLiveValues } from '../online/useLive';
import { buildKeyLookup, operandKey } from './onlineKeys';
import { useT, type MessageKey } from '../i18n';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { useDebounced } from '../util/useDebounced';
import { BlockTree } from './BlockTree';
import { BlockView } from './BlockView';
import { CallTree } from './CallTree';
import { CodeContext, targetHash, type CodeCtx, type XrefRequest } from './CodeContext';
import { SearchResults } from './SearchResults';
import { UnresolvedList } from './UnresolvedList';
import { XrefPanel } from './XrefPanel';

type View = 'blocks' | 'calltree' | 'unresolved';
const VIEWS: { id: View; label: MessageKey }[] = [
  { id: 'blocks', label: 'code.blocks' },
  { id: 'calltree', label: 'code.calltree' },
  { id: 'unresolved', label: 'code.unresolved' },
];

export function CodeTab() {
  const t = useT();
  const { machineId = '', versionId = '', blockId } = useParams();
  const [params, setParams] = useSearchParams();
  const view = (params.get('view') as View) || 'blocks';
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 250);
  const [xref, setXref] = useState<XrefRequest | null>(null);
  const [showTree, setShowTree] = useState(false);
  const blocks = useBlocks(versionId);

  // Online mode (R3, read-only): off by default; possible only with an enabled connection, an
  // approved certificate and a connected gateway. Subscribes only to keys the open views show.
  const config = useOnlineConfig(machineId);
  const ready = onlineReady(config.data);
  const [onlineOn, setOnlineOn] = useState(false);
  const on = ready && onlineOn;
  const tags = useTags(ready ? versionId : '');
  const lookup = useMemo(() => (tags.data && blocks.data ? buildKeyLookup(tags.data, blocks.data) : undefined), [tags.data, blocks.data]);
  const [registered, setRegistered] = useState<Record<string, readonly string[]>>({});
  const register = useCallback((id: string, keys: readonly string[] | null) => {
    setRegistered((prev) => {
      if (keys === null) {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      }
      if (prev[id]?.join('\n') === keys.join('\n')) return prev;
      return { ...prev, [id]: keys };
    });
  }, []);
  const liveKeys = useMemo(() => [...new Set(Object.values(registered).flat())].sort(), [registered]);
  const liveState = useLiveValues(machineId, liveKeys, on);
  const samplingMs = config.data?.samplingMs ?? 1000;
  const liveCtx = useMemo<LiveCtx>(
    () => ({ on, samplingMs, state: liveState, lookup, keyOf: (op: Operand, bid: string) => (lookup ? operandKey(op, bid, lookup) : undefined) }),
    [on, samplingMs, liveState, lookup],
  );
  const liveLost = on && !!liveState.status && liveState.status.state !== 'connected';

  // Deep link into the xref sheet (?xref=<key>), e.g. from a logbook link to a tag.
  const xrefParam = params.get('xref');
  useEffect(() => {
    if (!xrefParam) return;
    setXref({ key: xrefParam });
    const next = new URLSearchParams(params);
    next.delete('xref');
    setParams(next, { replace: true });
  }, [xrefParam]); // eslint-disable-line react-hooks/exhaustive-deps

  const blockHref = useCallback<CodeCtx['blockHref']>(
    (bid, target) => `/machines/${machineId}/versions/${versionId}/blocks/${encodeURIComponent(bid)}${view !== 'blocks' ? `?view=${view}` : ''}${targetHash(target)}`,
    [machineId, versionId, view],
  );
  const ctx = useMemo<CodeCtx>(
    () => ({
      machineId,
      versionId,
      openOperand: (raw, bid) => setXref({ raw, blockId: bid }),
      openKey: (key, label) => setXref({ key, label }),
      openCone: (key, label) => setXref({ key, label, mode: 'cone' }),
      blockHref,
    }),
    [machineId, versionId, blockHref],
  );
  const closeXref = useCallback(() => setXref(null), []);

  const setView = (v: View) => {
    const next = new URLSearchParams(params);
    if (v === 'blocks') next.delete('view');
    else next.set('view', v);
    setParams(next, { replace: true });
  };

  return (
    <CodeContext.Provider value={ctx}>
      <LiveKeysProvider register={register}>
      <LiveContext.Provider value={liveCtx}>
      <div className={`code-layout${blockId ? ' has-block' : ''}${showTree ? ' show-tree' : ''}${xref ? ' has-sheet' : ''}`}>
        <aside className="code-side" aria-label={t('code.blocks')}>
          <div className="search-field">
            <Icon name="search" />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('code.search')} aria-label={t('code.search')} />
          </div>
          {dq.length >= 2 ? (
            <div onClick={() => setShowTree(false)}>
              <SearchResults q={dq} />
            </div>
          ) : (
            <>
              <div className="seg" role="group" aria-label={t('code.views')}>
                {VIEWS.map((v) => (
                  <button key={v.id} type="button" className="seg-btn" aria-pressed={view === v.id} onClick={() => setView(v.id)}>
                    {t(v.label)}
                  </button>
                ))}
              </div>
              <div onClick={(e) => (e.target as HTMLElement).closest('a') && setShowTree(false)}>
                {view === 'calltree' ? (
                  <CallTree />
                ) : view === 'unresolved' ? (
                  <UnresolvedList />
                ) : blocks.isPending ? (
                  <Loading />
                ) : blocks.isError ? (
                  <ErrorBox error={blocks.error} onRetry={() => blocks.refetch()} />
                ) : (
                  <BlockTree blocks={blocks.data} activeId={blockId} />
                )}
              </div>
            </>
          )}
        </aside>
        <section className="code-main">
          {ready && (
            <div className="online-bar">
              <button type="button" className={`btn btn-small btn-online${on ? ' is-on' : ''}`} aria-pressed={on} onClick={() => setOnlineOn(!onlineOn)}>
                <span className="status-dot" aria-hidden="true" /> {t('online.toggle')}: {on ? t('online.toggleOn') : t('online.toggleOff')}
              </button>
              {on && <span className="small muted">{t('online.subscribed', { n: liveKeys.length })}</span>}
            </div>
          )}
          {on && (
            <div className="notice notice-info online-banner" role="note">
              <Icon name="lock" />
              <div>
                <strong>{t('online.readOnly')}</strong>
                <div className="small">
                  {t('online.samplingNote')} {t('online.samplingIs', { ms: samplingMs })}
                </div>
              </div>
            </div>
          )}
          {liveLost && (
            <p className="notice notice-warn small" role="status">
              <Icon name="warn" /> {t('online.lost')}
            </p>
          )}
          {blockId && (
            <button type="button" className="btn btn-small tree-toggle" onClick={() => setShowTree(!showTree)} aria-expanded={showTree}>
              {t('code.showTree')}
            </button>
          )}
          {blockId ? (
            <BlockView key={blockId} blockId={blockId} />
          ) : (
            <div className="placeholder">
              <p className="muted">{t('code.selectBlock')}</p>
              {blocks.data?.find((b) => b.kind === 'OB') && (
                <Link className="btn" to={blockHref(blocks.data.find((b) => b.kind === 'OB')!.id)}>
                  {blocks.data.find((b) => b.kind === 'OB')!.id} {blocks.data.find((b) => b.kind === 'OB')!.name}
                </Link>
              )}
            </div>
          )}
        </section>
        {xref && <XrefPanel request={xref} onClose={closeXref} />}
      </div>
      </LiveContext.Provider>
      </LiveKeysProvider>
    </CodeContext.Provider>
  );
}
