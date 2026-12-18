import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router-dom';
import { qk } from '../api/hooks';
import { loginPath, useUser } from '../auth/AuthContext';
import { useT } from '../i18n';
import { Icon } from '../util/Status';
import { logbookSync, useSyncState } from './syncManager';

/** Connects the sync engine to the signed-in user and to React Query. Render once. */
export function SyncBridge() {
  const user = useUser();
  const qc = useQueryClient();
  useEffect(() => {
    return logbookSync.start(); // the stop function is the cleanup
  }, []);
  useEffect(() => {
    logbookSync.setUser(user);
  }, [user]);
  useEffect(
    () =>
      logbookSync.onSynced(() => {
        void qc.invalidateQueries({ queryKey: qk.logbook });
        // A synced 'program changed' entry can change the machine's program status badge.
        void qc.invalidateQueries({ queryKey: ['machines'] });
      }),
    [qc],
  );
  return null;
}

/** "N osynkade inlägg" plus conflicts and refused items. Hidden when there is nothing to say. */
export function SyncBanner() {
  const t = useT();
  const s = useSyncState();
  const loc = useLocation();
  if (s.pending === 0 && s.conflicts.length === 0) return null;
  const problems = s.entries.filter((e) => e.lastError);
  const loosePhotos = s.photos.filter((p) => p.lastError && !s.entries.some((e) => e.id === p.entryId));

  return (
    <div className="sync-banner" role="status">
      {s.pending > 0 && (
        <div className="sync-row">
          <Icon name="sync" />
          <strong>{s.pending === 1 ? t('sync.pendingOne') : t('sync.pending', { n: s.pending })}</strong>
          <span className="small">
            {s.syncing ? t('sync.syncing') : s.needsLogin ? t('sync.needsLogin') : s.offline ? t('sync.offline') : ''}
          </span>
          <span className="sync-actions">
            {s.needsLogin ? (
              <Link className="btn btn-small" to={loginPath(loc.pathname + loc.search)}>
                {t('sync.login')}
              </Link>
            ) : (
              <button type="button" className="btn btn-small" disabled={s.syncing} onClick={() => void logbookSync.sync(true)}>
                {t('sync.now')}
              </button>
            )}
          </span>
        </div>
      )}
      {(problems.length > 0 || loosePhotos.length > 0) && (
        <details className="sync-details">
          <summary>{t('sync.details')}</summary>
          <ul>
            {problems.map((e) => (
              <li key={e.id}>
                <strong>{e.input.title}</strong>{' '}
                <span className="small">{e.rejected ? t('sync.rejected', { error: e.lastError ?? '' }) : t('sync.waiting', { error: e.lastError ?? '' })}</span>
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => window.confirm(t('sync.discardConfirm', { title: e.input.title })) && void logbookSync.discard(e.id)}
                >
                  {t('sync.discard')}
                </button>
              </li>
            ))}
            {loosePhotos.map((p) => (
              <li key={p.id}>
                <strong>{t('sync.photoFor', { name: p.fileName })}</strong>{' '}
                <span className="small">{p.rejected ? t('sync.rejected', { error: p.lastError ?? '' }) : t('sync.waiting', { error: p.lastError ?? '' })}</span>
                <button type="button" className="btn btn-small" onClick={() => window.confirm(t('sync.discardPhotoConfirm')) && void logbookSync.discardPhoto(p.id)}>
                  {t('sync.discard')}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {s.conflicts.map((c) => (
        <div key={c.id} className="sync-row sync-conflict">
          <Icon name="warn" />
          <span>
            <strong>{t('log.conflictTitle', { title: c.title })}</strong> <span className="small">{t('log.conflict')}</span>
          </span>
          <span className="sync-actions">
            <Link className="btn btn-small" to={`/machines/${encodeURIComponent(c.machineId)}/logbook/${encodeURIComponent(c.id)}`} onClick={() => logbookSync.dismissConflict(c.id)}>
              {t('sync.open')}
            </Link>
            <button type="button" className="btn btn-small btn-ghost" onClick={() => logbookSync.dismissConflict(c.id)}>
              {t('sync.dismiss')}
            </button>
          </span>
        </div>
      ))}
    </div>
  );
}
