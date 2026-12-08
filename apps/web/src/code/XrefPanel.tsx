import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { qk } from '../api/hooks';
import { useT } from '../i18n';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import type { XrefRequest } from './CodeContext';
import { useCode } from './CodeContext';
import { LocationList } from './LocationList';
import { useOpenEntryForm } from '../logbook/EntryForm';
import { xrefLink } from '../logbook/links';

/** Cross-reference side sheet (wide screens) / bottom sheet (tablet portrait). */
export function XrefPanel({ request, onClose }: { request: XrefRequest; onClose: () => void }) {
  const t = useT();
  const { machineId, versionId } = useCode();
  const openForm = useOpenEntryForm();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const raw = 'raw' in request ? request : null;

  const resolved = useQuery({
    queryKey: qk.resolve(versionId, raw?.raw ?? '', raw?.blockId),
    queryFn: () => api.resolveXref(versionId, raw!.raw, raw!.blockId),
    enabled: !!raw,
  });
  const key = 'key' in request ? request.key : resolved.data?.key;
  const xref = useQuery({ queryKey: qk.xref(versionId, key ?? ''), queryFn: () => api.xref(versionId, key!), enabled: !!key });

  useEffect(() => {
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

  return (
    <aside className="sheet" aria-labelledby="xref-heading" role="complementary">
      <div className="sheet-head">
        <h2 id="xref-heading" tabIndex={-1} ref={headingRef}>
          {t('xref.title')}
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
        ) : (
          <>
            <p className="xref-label mono">{target?.label ?? ('label' in request ? request.label : key)}</p>
            {key && (
              <button
                type="button"
                className="btn btn-small xref-log"
                onClick={() => openForm({ machineId, versionId, links: [xrefLink(key, target?.label ?? (('label' in request && request.label) || key), versionId)] })}
              >
                <Icon name="book" /> {t('log.addToLog')}
              </button>
            )}
            <dl className="xref-meta">
              {target?.datatype && (
                <>
                  <dt>{t('xref.datatype')}</dt>
                  <dd className="mono">{target.datatype}</dd>
                </>
              )}
              {target?.comment && (
                <>
                  <dt>{t('xref.comment')}</dt>
                  <dd>{target.comment}</dd>
                </>
              )}
            </dl>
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
