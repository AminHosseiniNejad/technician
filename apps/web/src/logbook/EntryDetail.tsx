import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import type { EntryPhoto, LogbookRevision } from '@technician/api-contract';
import { api, isApiError } from '../api/client';
import { qk, useEntry, useProgramStatus, useRevisions, useVersions } from '../api/hooks';
import { programChangedOf } from '../sync/programSync';
import type { EntryInputSync, LogbookEntrySync } from '../sync/types';
import { useUser } from '../auth/AuthContext';
import { useI18n } from '../i18n';
import { formatDateTime } from '../util/format';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { useOnline } from '../util/useOnline';
import { useOpenEntryForm } from './EntryForm';
import { LinkChip, SafetyFlag, StatusBadge, TypeBadge, typeKey } from './entryUi';
import { isAckedBy } from './links';
import { isAssistantNote, LinkedText } from './LinkedText';
import { queuedAsEntry } from './offlineQueue';
import { useLogbookBase } from './paths';
import { logbookSync, useSyncState } from './syncManager';

export function EntryDetail({ entryId }: { entryId: string }) {
  const { t, locale } = useI18n();
  const { machineId = '' } = useParams();
  const base = useLogbookBase();
  const server = useEntry(entryId);
  const versions = useVersions(machineId);
  const sync = useSyncState();
  const user = useUser();
  const online = useOnline();
  const openForm = useOpenEntryForm();
  const qc = useQueryClient();
  const queued = sync.entries.find((q) => q.id === entryId);
  const queuedPhotos = sync.photos.filter((p) => p.entryId === entryId);
  const notOnServer = server.isError && isApiError(server.error, 404);
  const entry: (LogbookEntrySync & { unsynced?: boolean }) | undefined = queued
    ? { ...queuedAsEntry(queued, server.data), unsynced: true }
    : server.data;
  const [showHistory, setShowHistory] = useState(false);
  const revisions = useRevisions(entryId, showHistory && !!server.data);
  const programStatus = useProgramStatus(entry?.machineId ?? machineId, !!entry && entry.type === 'change');

  const ack = useMutation({
    mutationFn: () => api.acknowledgeEntry(entryId),
    onSuccess: (e) => {
      qc.setQueryData(qk.entry(entryId), e);
      void qc.invalidateQueries({ queryKey: qk.logbook });
    },
  });

  if (!entry) {
    if (server.isPending) return <Loading />;
    return (
      <div className="page-section">
        <Link to={base} className="btn btn-ghost">
          ← {t('log.backToList')}
        </Link>
        <ErrorBox error={server.error} onRetry={() => server.refetch()} />
      </div>
    );
  }

  const latestId = versions.data?.[0]?.id;
  const seqOf = (vid?: string) => versions.data?.find((v) => v.id === vid)?.seq;
  const me = { id: user?.id ?? '', name: user?.displayName ?? '' };
  const acked = isAckedBy(entry, me);
  const hasConflict = server.data && revisions.data?.some((r) => r.conflict);

  const autoDetected = entry.detectedBy === 'checksum' || (!!entry.id && programStatus.data?.drift?.logbookEntryId === entry.id);
  const setStatus = (status: 'open' | 'closed') => {
    const input: EntryInputSync = {
      machineId: entry.machineId,
      type: entry.type,
      status,
      title: entry.title,
      body: entry.body,
      occurredAt: entry.occurredAt,
      downtimeMinutes: entry.downtimeMinutes,
      safety: entry.safety,
      links: entry.links,
      versionId: entry.versionId,
      baseRevision: entry.revision > 0 ? entry.revision : undefined,
      programChanged: entry.programChanged,
    };
    void logbookSync.enqueue(entry.id, input);
  };

  return (
    <article className="page-section entry-detail" aria-labelledby="entry-title">
      <Link to={base} className="btn btn-ghost back-link">
        ← {t('log.backToList')}
      </Link>
      <header className={`entry-detail-head type-${entry.type}`}>
        <div className="entry-card-top">
          <TypeBadge type={entry.type} />
          <StatusBadge status={entry.status} />
          {entry.unsynced && (
            <span className="badge badge-unsynced">
              <Icon name="sync" /> {t('log.unsynced')}
            </span>
          )}
        </div>
        <h2 id="entry-title">{entry.title}</h2>
        {autoDetected && (
          <p className="notice notice-info small">
            <Icon name="sync" /> <strong>{t('log.autoDetected')}</strong>
          </p>
        )}
        {entry.type === 'change' && (
          <p className={`program-flag${programChangedOf(entry) ? ' is-on' : ''}`}>
            <Icon name={programChangedOf(entry) ? 'check' : 'minus'} /> {t(programChangedOf(entry) ? 'log.programChanged' : 'log.programNotChanged')}
          </p>
        )}
        {entry.safety && (
          <p className="notice notice-safety">
            <SafetyFlag /> <span>{t('log.safetyHint')}</span>
          </p>
        )}
        {notOnServer && queued && <p className="notice notice-info small">{t('log.notOnServer')}</p>}
        {hasConflict && (
          <p className="notice notice-warn" role="note">
            <Icon name="warn" /> {t('log.conflict')}
          </p>
        )}
        <dl className="kv">
          <dt>{t('log.occurred')}</dt>
          <dd>
            {formatDateTime(entry.occurredAt, locale)} · {t('log.author', { name: entry.authorName })}
          </dd>
          {entry.revision > 1 && (
            <>
              <dt>{t('log.revisionN', { n: entry.revision })}</dt>
              <dd>{t('log.edited', { date: formatDateTime(entry.updatedAt, locale), name: entry.updatedByName })}</dd>
            </>
          )}
          {entry.downtimeMinutes !== undefined && entry.downtimeMinutes > 0 && (
            <>
              <dt>{t('log.downtime')}</dt>
              <dd>
                <strong>{t('log.downtimeMin', { n: entry.downtimeMinutes })}</strong>
              </dd>
            </>
          )}
          {entry.versionId && seqOf(entry.versionId) !== undefined && (
            <>
              <dt>{t('log.versionAt')}</dt>
              <dd>{t('log.versionN', { n: seqOf(entry.versionId)! })}</dd>
            </>
          )}
        </dl>
      </header>

      {isAssistantNote(entry) && (
        <p>
          <a className="btn btn-small" href={api.logbookConversationUrl(entry.id)} target="_blank" rel="noreferrer noopener">
            <Icon name="book" /> {t('log.openConversation')} ↗
          </a>
        </p>
      )}
      {entry.body && (
        <p className="entry-body">
          <LinkedText text={entry.body} />
        </p>
      )}

      {entry.links.length > 0 && (
        <section className="entry-section" aria-labelledby="entry-links">
          <h3 id="entry-links">{t('log.links')}</h3>
          <ul className="chip-list">
            {entry.links.map((l) => (
              <li key={`${l.kind}:${l.ref}`}>
                <LinkChip link={l} entry={entry} latestVersionId={latestId} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="entry-section" aria-labelledby="entry-photos">
        <h3 id="entry-photos">{t('log.photos')}</h3>
        <PhotoGrid photos={entry.photos} queued={queuedPhotos.map((p) => ({ id: p.id, blob: p.blob }))} />
        <label className="btn photo-add">
          <Icon name="camera" /> {t('log.addPhoto')}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            multiple
            className="visually-hidden"
            onChange={(ev) => {
              const files = [...(ev.target.files ?? [])].filter((f) => /^image\/(jpeg|png|webp)$/.test(f.type) && f.size <= 15 * 1024 * 1024);
              ev.target.value = '';
              void logbookSync.enqueuePhotos(entry.id, files);
            }}
          />
        </label>
      </section>

      {entry.type === 'handover' && (
        <section className="entry-section" aria-labelledby="entry-acks">
          <h3 id="entry-acks">{t('log.acks')}</h3>
          {entry.acknowledgements.length === 0 ? (
            <p className="muted">{t('log.noAcks')}</p>
          ) : (
            <ul className="ack-list">
              {entry.acknowledgements.map((a) => (
                <li key={a.userName + a.at}>
                  <Icon name="check" /> {a.userName} · {formatDateTime(a.at, locale)}
                </li>
              ))}
            </ul>
          )}
          {acked ? (
            <p className="notice notice-ok small">
              <Icon name="check" /> {t('log.acked')}
            </p>
          ) : (
            !entry.unsynced && (
              <button type="button" className="btn btn-primary btn-big" disabled={ack.isPending || !online} onClick={() => ack.mutate()}>
                <Icon name="check" /> {t('log.ack')}
              </button>
            )
          )}
          {!online && !acked && <p className="muted small">{t('log.ackNeedsOnline')}</p>}
          {ack.isError && <ErrorBox error={ack.error} />}
        </section>
      )}

      <div className="entry-actions row wrap">
        <button type="button" className="btn" onClick={() => openForm({ machineId: entry.machineId, entry })}>
          {t('app.edit')}
        </button>
        {entry.status === 'open' ? (
          <button type="button" className="btn" onClick={() => setStatus('closed')}>
            <Icon name="check" /> {t('log.close')}
          </button>
        ) : (
          <button type="button" className="btn" onClick={() => setStatus('open')}>
            {t('log.reopen')}
          </button>
        )}
      </div>

      {server.data && (
        <details className="panel entry-history" onToggle={(e) => setShowHistory((e.target as HTMLDetailsElement).open)}>
          <summary>
            <Icon name="chevron" /> {t('log.revisions', { n: server.data.revision })}
          </summary>
          {revisions.isPending ? <Loading /> : revisions.isError ? <ErrorBox error={revisions.error} /> : <RevisionList revisions={revisions.data} />}
        </details>
      )}
    </article>
  );
}

function RevisionList({ revisions }: { revisions: LogbookRevision[] }) {
  const { t, locale } = useI18n();
  return (
    <ol className="rev-list" reversed>
      {[...revisions].reverse().map((r) => (
        <li key={r.revision} className={r.conflict ? 'rev is-conflict' : 'rev'}>
          <p className="rev-head">
            <strong>{t('log.revisionN', { n: r.revision })}</strong> · {formatDateTime(r.createdAt, locale)} · {r.authorName}
          </p>
          {r.conflict && (
            <p className="badge badge-conflict">
              <Icon name="warn" /> {t('log.conflictRev')}
            </p>
          )}
          <p className="small">
            {t(typeKey(r.type))} · {t(r.status === 'open' ? 'log.status.open' : 'log.status.closed')}
            {r.safety ? ` · ${t('log.safety')}` : ''}
            {r.downtimeMinutes ? ` · ${t('log.downtimeMin', { n: r.downtimeMinutes })}` : ''}
          </p>
          <p className="rev-title">{r.title}</p>
          {r.body && <p className="rev-body small">{r.body}</p>}
        </li>
      ))}
    </ol>
  );
}

/** Thumbnails; tap to see the photo full size. Queued photos show from the device. */
function PhotoGrid({ photos, queued }: { photos: EntryPhoto[]; queued: { id: string; blob: Blob }[] }) {
  const { t } = useI18n();
  const queuedUrls = useMemo(() => queued.map((q) => ({ id: q.id, url: URL.createObjectURL(q.blob) })), [queued.map((q) => q.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => queuedUrls.forEach((q) => URL.revokeObjectURL(q.url)), [queuedUrls]);
  const all = [...photos.map((p) => ({ id: p.id, url: api.logbookPhotoUrl(p.id), waiting: false })), ...queuedUrls.map((q) => ({ ...q, waiting: true }))];
  const [open, setOpen] = useState<number | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialogRef.current;
    if (open !== null && d && !d.open) d.showModal();
  }, [open]);
  if (all.length === 0) return null;
  const current = open !== null ? all[open] : undefined;
  return (
    <>
      <ul className="photo-grid">
        {all.map((p, i) => (
          <li key={p.id}>
            <button type="button" className="photo-thumb" onClick={() => setOpen(i)} aria-label={t('log.photoN', { n: i + 1, total: all.length })}>
              <img src={p.url} alt="" loading="lazy" />
              {p.waiting && (
                <span className="photo-waiting">
                  <Icon name="sync" /> {t('log.photoWaiting')}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {current && (
        <dialog ref={dialogRef} className="lightbox" onClose={() => setOpen(null)} onClick={(e) => e.target === e.currentTarget && dialogRef.current?.close()}>
          <img src={current.url} alt={t('log.photoN', { n: (open ?? 0) + 1, total: all.length })} />
          <div className="lightbox-bar">
            <button type="button" className="btn" disabled={open === 0} onClick={() => setOpen((open ?? 0) - 1)} aria-label={t('log.prevPhoto')}>
              ←
            </button>
            <span>
              {(open ?? 0) + 1} / {all.length}
            </span>
            <button type="button" className="btn" disabled={open === all.length - 1} onClick={() => setOpen((open ?? 0) + 1)} aria-label={t('log.nextPhoto')}>
              →
            </button>
            <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
              <Icon name="close" /> {t('app.close')}
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}
