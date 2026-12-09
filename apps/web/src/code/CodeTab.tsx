import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useBlocks } from '../api/hooks';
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
    </CodeContext.Provider>
  );
}
