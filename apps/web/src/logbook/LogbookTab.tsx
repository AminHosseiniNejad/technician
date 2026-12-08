import { useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { EntryStatus, EntryType } from '@technician/api-contract';
import { useLogbook, useVersions } from '../api/hooks';
import { useT } from '../i18n';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { useDebounced } from '../util/useDebounced';
import { EntryCard } from './EntryCard';
import { EntryDetail } from './EntryDetail';
import { useOpenEntryForm } from './EntryForm';
import { ENTRY_TYPES, TypeIcon, typeKey } from './entryUi';
import { matchesFilter } from './links';
import { mergeWithQueued } from './offlineQueue';
import { useSyncState } from './syncManager';
import { useLogbookBase } from './paths';

const PAGE = 50;

export function LogbookTab() {
  const { entryId } = useParams();
  return entryId ? <EntryDetail key={entryId} entryId={entryId} /> : <EntryList />;
}

function EntryList() {
  const t = useT();
  const { machineId = '', versionId } = useParams();
  const [params, setParams] = useSearchParams();
  const versions = useVersions(machineId);
  const latestId = versions.data?.[0]?.id;
  const openForm = useOpenEntryForm();
  const base = useLogbookBase();

  const type = (params.get('type') as EntryType | null) ?? undefined;
  const status = (params.get('status') as EntryStatus | null) ?? undefined;
  const linked = params.get('linked') ?? undefined;
  const linkedLabel = params.get('label') ?? linked;
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 300);
  const [limit, setLimit] = useState(PAGE);

  const query = { type, status, q: dq || undefined, linked, limit };
  const list = useLogbook(machineId, query);
  const sync = useSyncState();
  const entries = useMemo(
    () => mergeWithQueued(list.data ?? [], sync.entries, machineId).filter((e) => !e.unsynced || matchesFilter(e, { type, status, q: dq, linked })),
    [list.data, sync.entries, machineId, type, status, dq, linked],
  );

  const setParam = (k: string, v: string | undefined) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    if (k === 'linked' && !v) next.delete('label');
    setParams(next, { replace: true });
    setLimit(PAGE);
  };

  return (
    <div className="page-section logbook">
      <div className="page-head">
        <h2>{t('log.title')}</h2>
        <button type="button" className="btn btn-primary btn-big" onClick={() => openForm({ machineId, versionId: versionId ?? latestId })}>
          <Icon name="plus" /> {t('log.new')}
        </button>
      </div>

      <div className="log-filters" role="search" aria-label={t('log.filters')}>
        <div className="search-field">
          <Icon name="search" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('log.filter.search')} aria-label={t('log.filter.search')} />
        </div>
        <div className="row wrap">
          <div className="seg" role="group" aria-label={t('log.filter.type')}>
            <button type="button" className="seg-btn" aria-pressed={!type} onClick={() => setParam('type', undefined)}>
              {t('log.filter.all')}
            </button>
            {ENTRY_TYPES.map((ty) => (
              <button key={ty} type="button" className="seg-btn" aria-pressed={type === ty} onClick={() => setParam('type', type === ty ? undefined : ty)}>
                <TypeIcon type={ty} size={16} /> {t(typeKey(ty))}
              </button>
            ))}
          </div>
          <div className="seg" role="group" aria-label={t('log.filter.status')}>
            <button type="button" className="seg-btn" aria-pressed={!status} onClick={() => setParam('status', undefined)}>
              {t('log.filter.all')}
            </button>
            {(['open', 'closed'] as const).map((s) => (
              <button key={s} type="button" className="seg-btn" aria-pressed={status === s} onClick={() => setParam('status', status === s ? undefined : s)}>
                {t(s === 'open' ? 'log.status.open' : 'log.status.closed')}
              </button>
            ))}
          </div>
        </div>
        {linked && (
          <p className="notice notice-info small">
            <Icon name="link" /> {t('log.filter.linked', { label: linkedLabel ?? '' })}
            <button type="button" className="btn btn-small" onClick={() => setParam('linked', undefined)}>
              {t('log.filter.clear')}
            </button>
          </p>
        )}
      </div>

      {list.isPending && entries.length === 0 ? (
        <Loading />
      ) : list.isError && entries.length === 0 ? (
        <ErrorBox error={list.error} onRetry={() => list.refetch()} />
      ) : entries.length === 0 ? (
        <Empty>{type || status || dq || linked ? t('log.noMatch') : t('log.empty')}</Empty>
      ) : (
        <>
          {list.isError && <ErrorBox error={list.error} onRetry={() => list.refetch()} />}
          <ul className="entry-list">
            {entries.map((e) => (
              <li key={e.id}>
                <EntryCard entry={e} href={`${base}/${encodeURIComponent(e.id)}`} latestVersionId={latestId} />
              </li>
            ))}
          </ul>
          {(list.data?.length ?? 0) >= limit && (
            <button type="button" className="btn btn-block" onClick={() => setLimit(limit + PAGE)} disabled={list.isFetching}>
              {list.isFetching ? t('app.loading') : t('log.loadMore')}
            </button>
          )}
        </>
      )}
    </div>
  );
}
