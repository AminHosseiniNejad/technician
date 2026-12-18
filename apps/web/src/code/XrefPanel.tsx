import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TagCard } from '@technician/api-contract';
import { api } from '../api/client';
import { qk, useOnlineConfig, useTagCard } from '../api/hooks';
import { LiveValueBadge, useLive, useRegisterLiveKeys } from '../online/LiveContext';
import { isLiveKey } from './onlineKeys';
import { TrendError } from '../online/WatchTablesView';
import { useT } from '../i18n';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import type { XrefRequest } from './CodeContext';
import { useCode } from './CodeContext';
import { ConePanel } from './ConePanel';
import { LocationList } from './LocationList';
import { AssignmentRow } from './NetworkTextView';
import { useOpenEntryForm } from '../logbook/EntryForm';
import { xrefLink } from '../logbook/links';
import { HmiUsageSection } from '../hmi/HmiUsageSection';
import { hmiWrites } from '../hmi/hmiUtil';
import { useHmiUsage } from '../api/hooks';

/** Cross-reference side sheet (wide screens) / bottom sheet (tablet portrait), with tag card and cone. */
export function XrefPanel({ request, onClose }: { request: XrefRequest; onClose: () => void }) {
  const t = useT();
  const { machineId, versionId } = useCode();
  const openForm = useOpenEntryForm();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const raw = 'raw' in request ? request : null;
  const [mode, setMode] = useState<'xref' | 'cone'>(request.mode ?? 'xref');

  const resolved = useQuery({
    queryKey: qk.resolve(versionId, raw?.raw ?? '', raw?.blockId),
    queryFn: () => api.resolveXref(versionId, raw!.raw, raw!.blockId),
    enabled: !!raw,
  });
  const key = 'key' in request ? request.key : resolved.data?.key;
  const xref = useQuery({ queryKey: qk.xref(versionId, key ?? ''), queryFn: () => api.xref(versionId, key!), enabled: !!key && mode === 'xref' });
  const card = useTagCard(versionId, key);

  useEffect(() => {
    setMode(request.mode ?? 'xref');
    headingRef.current?.focus();
  }, [request]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const target = xref.data?.target ?? resolved.data ?? undefined;
  const locations = xref.data?.locations ?? [];
  const unresolvedCount = locations.filter((l) => l.unresolved).length;
  const label = target?.label ?? card.data?.label ?? ('label' in request ? request.label : undefined) ?? key ?? '';
  const written = (card.data?.writers.length ?? 0) > 0;

  // R3: live value of this key, "Trenda detta" and a watch table from the condition cone.
  const live = useLive();
  const online = useOnlineConfig(machineId);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const liveKey = isLiveKey(key) ? key : undefined;
  useRegisterLiveKeys('xref', liveKey && mode === 'xref' ? [liveKey] : []);
  const onlineHref = (q: string) => `/machines/${encodeURIComponent(machineId)}/versions/${encodeURIComponent(versionId)}/online?${q}`;
  const trend = useMutation({
    mutationFn: () => api.createTrend(machineId, { key: liveKey! }),
    onSuccess: (tr) => {
      void qc.invalidateQueries({ queryKey: qk.trends(machineId) });
      navigate(onlineHref(`view=trends&keys=${encodeURIComponent(tr.key)}`));
    },
  });
  const fromXref = useMutation({
    mutationFn: () => api.watchTableFromXref(machineId, t('online.watch.fromXrefName', { label }), liveKey!),
    onSuccess: (w) => {
      void qc.invalidateQueries({ queryKey: qk.watchTables(machineId) });
      navigate(onlineHref(`view=watch&table=${encodeURIComponent(w.id)}`));
    },
  });

  return (
    <aside className="sheet" aria-labelledby="xref-heading" role="complementary">
      <div className="sheet-head">
        {mode === 'cone' && (
          <button type="button" className="btn-icon" onClick={() => setMode('xref')} aria-label={t('cone.back')} title={t('cone.back')}>
            <span aria-hidden="true">←</span>
          </button>
        )}
        <h2 id="xref-heading" tabIndex={-1} ref={headingRef}>
          {mode === 'cone' ? t('cone.title') : t('xref.title')}
        </h2>
        <button type="button" className="btn-icon" onClick={onClose} aria-label={t('app.close')}>
          <Icon name="close" />
        </button>
      </div>
      <div className="sheet-body">
        {raw && resolved.isPending ? (
          <Loading />
        ) : raw && resolved.isError ? (
          <ErrorBox error={resolved.error} />
        ) : raw && !resolved.data ? (
          <>
            <p className="mono xref-label">{raw.raw}</p>
            <Empty>{t('xref.notFound')}</Empty>
          </>
        ) : mode === 'cone' && key ? (
          <ConePanel rootKey={key} rootLabel={label} />
        ) : (
          <>
            <p className="xref-label mono">
              {label} {live && <LiveValueBadge k={liveKey} />}
            </p>
            {key && (
              <div className="row wrap xref-actions">
                {written && (
                  <button type="button" className="btn btn-small btn-why" onClick={() => setMode('cone')}>
                    <Icon name="help" /> {t('cone.whyNot')}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-small xref-log"
                  onClick={() => openForm({ machineId, versionId, links: [xrefLink(key, label, versionId)] })}
                >
                  <Icon name="book" /> {t('log.addToLog')}
                </button>
                {online.data && liveKey && (
                  <>
                    <button type="button" className="btn btn-small" onClick={() => trend.mutate()} disabled={trend.isPending}>
                      <Icon name="sync" /> {t('online.trendThis')}
                    </button>
                    <button type="button" className="btn btn-small" onClick={() => fromXref.mutate()} disabled={fromXref.isPending} title={t('online.watch.fromXrefHint')}>
                      <Icon name="plus" /> {t('online.watch.fromXref')}
                    </button>
                  </>
                )}
              </div>
            )}
            {trend.isError && <TrendError error={trend.error} />}
            {fromXref.isError && <ErrorBox error={fromXref.error} />}
            <dl className="xref-meta">
              {(target?.datatype ?? card.data?.datatype) && (
                <>
                  <dt>{t('xref.datatype')}</dt>
                  <dd className="mono">{target?.datatype ?? card.data?.datatype}</dd>
                </>
              )}
              {card.data?.address && (
                <>
                  <dt>{t('card.address')}</dt>
                  <dd className="mono">{card.data.address}</dd>
                </>
              )}
              {card.data?.channel && (
                <>
                  <dt>{t('cone.channel')}</dt>
                  <dd className="mono">{card.data.channel}</dd>
                </>
              )}
              {(target?.comment ?? card.data?.comment) && (
                <>
                  <dt>{t('xref.comment')}</dt>
                  <dd>{target?.comment ?? card.data?.comment}</dd>
                </>
              )}
            </dl>
            {card.data && <TagCardView card={card.data} />}
            {card.isError && <p className="muted small">{t('card.unavailable')}</p>}
            <h3 className="h3">{t('xref.allLocations')}</h3>
            {xref.isPending ? (
              <Loading />
            ) : xref.isError ? (
              <ErrorBox error={xref.error} />
            ) : locations.length === 0 ? (
              <Empty>{t('xref.noLocations')}</Empty>
            ) : (
              <>
                <p className="muted small">{t('xref.locations', { n: locations.length })}</p>
                {unresolvedCount > 0 && (
                  <p className="notice notice-warn small">
                    <Icon name="warn" /> {t('code.unresolvedExplain')}
                  </p>
                )}
                <LocationList locations={locations} />
              </>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

/** Tag card: writers as text, readers, alarms, logbook count. */
function TagCardView({ card }: { card: TagCard }) {
  const t = useT();
  const { machineId, versionId, blockHref } = useCode();
  // Same query as the "På HMI" section below (shared cache): panel buttons that set or reset this operand.
  const fromHmi = hmiWrites(useHmiUsage(versionId, card.key).data).length;
  const logHref = `/machines/${encodeURIComponent(machineId)}/versions/${encodeURIComponent(versionId)}/logbook?linked=${encodeURIComponent(card.key)}&label=${encodeURIComponent(card.label)}`;
  return (
    <section className="tag-card" aria-label={t('card.title')}>
      <h3 className="h3">{t('card.writers', { n: card.writers.length })}</h3>
      {card.writers.length === 0 ? (
        <p className="muted small">{fromHmi > 0 ? t('card.noWritersButHmi', { n: fromHmi }) : t('card.noWriters')}</p>
      ) : (
        <ul className="assign-list">
          {card.writers.map((a, i) => (
            <li key={i} className="tag-writer">
              <Link className="small" to={blockHref(a.blockId, { network: a.network })}>
                {a.blockId} · {t('code.network', { n: a.network })}
              </Link>
              <ul className="assign-list">
                <AssignmentRow a={a} showWhy={false} />
              </ul>
            </li>
          ))}
      {card.writers.length > 0 && fromHmi > 0 && <p className="small">{t('card.alsoFromHmi', { n: fromHmi })}</p>}
        </ul>
      )}
      <h3 className="h3">{t('card.readers', { n: card.readers.length })}</h3>
      {card.readers.length === 0 ? (
        <p className="muted small">{t('card.noReaders')}</p>
      ) : (
        <p className="chip-row">
          {card.readers.map((r, i) => (
            <Link key={i} className="chip" to={blockHref(r.blockId, { network: r.network })}>
              {r.blockId} · {t('code.network', { n: r.network })}
            </Link>
          ))}
        </p>
      )}
      {card.alarms.length > 0 && (
        <>
          <h3 className="h3">{t('card.alarms')}</h3>
          <ul className="small">
            {card.alarms.map((a) => (
              <li key={a.id}>
                <span className="mono">{a.id}</span> {a.text}
              </li>
            ))}
          </ul>
        </>
      )}
      <HmiUsageSection machineId={machineId} versionId={versionId} k={card.key} />
      <p className="small">
        <Icon name="book" />{' '}
        {card.logbookEntries > 0 ? <Link to={logHref}>{t('log.count', { n: card.logbookEntries })}</Link> : t('card.noLog')}
      </p>
    </section>
  );
}
