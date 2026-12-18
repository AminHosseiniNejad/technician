/** Details of one HMI item (side sheet on wide screens, bottom sheet on tablets in portrait). Display only. */
import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import type { HmiItemTagRef, HmiScreenView } from '@technician/api-contract';
import { useT, type MessageKey } from '../i18n';
import { LiveValueView, useLive, useLiveCell } from '../online/LiveContext';
import { Icon } from '../util/Status';
import { itemKindLabel } from './HmiCanvas';
import { eventText, isOperable, plcText, xrefHref, type PlacedItem } from './hmiUtil';

export function HmiItemPanel({
  machineId,
  versionId,
  view,
  placed,
  screenExists,
  onClose,
  onOpenScreen,
}: {
  machineId: string;
  versionId: string;
  view: HmiScreenView;
  placed: PlacedItem;
  screenExists: (name: string) => boolean;
  onClose: () => void;
  onOpenScreen: (name: string) => void;
}) {
  const t = useT();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { item } = placed;
  useEffect(() => {
    headingRef.current?.focus();
  }, [placed]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const mode = item.mode ? t(`hmi.mode.${item.mode}` as MessageKey) : isOperable(item) ? t('hmi.operable') : undefined;

  return (
    <aside className="sheet hmi-sheet" aria-labelledby="hmi-item-heading" role="complementary">
      <div className="sheet-head">
        <h2 id="hmi-item-heading" tabIndex={-1} ref={headingRef}>
          {itemKindLabel(t, item)} {item.name}
        </h2>
        <button type="button" className="btn-icon" onClick={onClose} aria-label={t('app.close')}>
          <Icon name="close" />
        </button>
      </div>
      <div className="sheet-body">
        <dl className="xref-meta">
          <dt>{t('hmi.d.kind')}</dt>
          <dd>{itemKindLabel(t, item)}</dd>
          <dt>{t('hmi.d.name')}</dt>
          <dd className="mono">{item.name}</dd>
          {mode && (
            <>
              <dt>{t('hmi.d.mode')}</dt>
              <dd>
                {isOperable(item) && <Icon name="lock" />} {mode}
              </dd>
            </>
          )}
          {item.text && (
            <>
              <dt>{t('hmi.d.text')}</dt>
              <dd>{item.text}</dd>
            </>
          )}
          {item.format && (
            <>
              <dt>{t('hmi.d.format')}</dt>
              <dd className="mono">{item.format}</dd>
            </>
          )}
          {item.unit && (
            <>
              <dt>{t('hmi.d.unit')}</dt>
              <dd>{item.unit}</dd>
            </>
          )}
          <dt>{t('hmi.d.source')}</dt>
          <dd>{placed.source === 'template' ? t('hmi.source.template', { name: view.template?.name ?? '' }) : t('hmi.source.screen')}</dd>
          <dt>{t('hmi.d.place')}</dt>
          <dd className="small">{t('hmi.d.placeValue', { x: item.left, y: item.top, w: item.width, h: item.height })}</dd>
          <dt>{t('hmi.d.type')}</dt>
          <dd className="mono small">{item.type}</dd>
        </dl>
        {(item.kind === 'bar' || item.kind === 'gauge') && <p className="small muted">{t('hmi.noLimits')}</p>}

        {item.navigateTo && (
          <div className="hmi-nav">
            {screenExists(item.navigateTo) ? (
              <button type="button" className="btn btn-small" onClick={() => onOpenScreen(item.navigateTo!)}>
                <Icon name="chevron" /> {t('hmi.openScreen', { name: item.navigateTo })}
              </button>
            ) : (
              <p className="small muted">{t('hmi.screenMissing', { name: item.navigateTo })}</p>
            )}
            <p className="small muted">{t('hmi.navNote')}</p>
          </div>
        )}

        <h3 className="h3">{t('hmi.tags')}</h3>
        {item.tags.length === 0 ? (
          <p className="muted small">{t('hmi.noTags')}</p>
        ) : (
          <ul className="hmi-tag-list">
            {item.tags.map((ref, i) => (
              <TagRefRow key={i} machineId={machineId} versionId={versionId} view={view} r={ref} />
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

function TagRefRow({ machineId, versionId, view, r }: { machineId: string; versionId: string; view: HmiScreenView; r: HmiItemTagRef }) {
  const t = useT();
  const tag = view.tags[r.tag];
  const key = tag?.plcKey;
  const live = useLive();
  const c = useLiveCell(key);
  const plc = plcText(tag);
  return (
    <li className="hmi-tag-ref">
      <div className="row wrap">
        <span className="chip chip-small">{t(`hmi.role.${r.role}` as MessageKey)}</span>
        {r.role === 'event' && <strong>{eventText(t, r)}</strong>}
      </div>
      <dl className="xref-meta">
        <dt>{t('hmi.hmiTag')}</dt>
        <dd className="mono">
          {r.tag}
          {tag?.dataType && <span className="muted"> ({tag.dataType})</span>}
        </dd>
        <dt>{t('hmi.plcTag')}</dt>
        <dd>
          {!tag?.connection ? (
            <span className="muted">{t('hmi.internal')}</span>
          ) : key ? (
            <Link to={xrefHref(machineId, versionId, key)} className="mono">
              {plc || key}
            </Link>
          ) : (
            <>
              <span className="mono">{plc || '?'}</span>{' '}
              <span className="small muted">
                <Icon name="warn" /> {t('hmi.notResolved')}
              </span>
            </>
          )}
        </dd>
        {tag?.comment && (
          <>
            <dt>{t('xref.comment')}</dt>
            <dd>{tag.comment}</dd>
          </>
        )}
        {key && (
          <>
            <dt>{t('hmi.liveValue')}</dt>
            <dd>{live ? <LiveValueView cell={c?.cell} stale={!!c?.stale} now={live.state.now} /> : <span className="muted small">{t('hmi.offlineValue')}</span>}</dd>
          </>
        )}
      </dl>
      {key && (
        <Link className="small" to={xrefHref(machineId, versionId, key)}>
          <Icon name="link" /> {t('hmi.openTag')}
        </Link>
      )}
    </li>
  );
}
