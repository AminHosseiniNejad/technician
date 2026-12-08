import { Link } from 'react-router-dom';
import type { AdvisoryHit, AdvisoryMatch, InstalledItem, LifecycleStatus } from '@technician/api-contract';
import { useI18n, type MessageKey, type TFunction } from '../i18n';
import { formatDate } from '../util/format';
import { Icon, type IconName } from '../util/Status';
import { cvssRating, isObsolete, isOpenHit, MIGRATION_CTA_MAILTO, STATUS_ORDER } from './lifecycleUtil';

const STATUS_ICON: Record<LifecycleStatus, IconName> = {
  active: 'check',
  'phase-out': 'clock',
  discontinued: 'warn',
  'end-of-support': 'stop',
  unknown: 'help',
};

export const statusKey = (s: LifecycleStatus) => `lc.status.${s}` as MessageKey;
export const matchKey = (m: AdvisoryMatch) => `lc.match.${m}` as MessageKey;
export const reviewStateKey = (s: string) => `lc.review.${s}` as MessageKey;

/** Status as icon + text, never colour alone. */
export function StatusBadge({ status }: { status: LifecycleStatus }) {
  const t = useI18n().t;
  return (
    <span className={`badge lc-status lc-${status}`}>
      <Icon name={STATUS_ICON[status]} />
      {t(statusKey(status))}
    </span>
  );
}

export function Unconfirmed({ item }: { item: Pick<InstalledItem, 'record'> }) {
  const t = useI18n().t;
  if (!item.record || item.record.confirmed) return null;
  return (
    <span className="lc-unconfirmed small" title={item.record.source}>
      <Icon name="help" /> {t('lc.unconfirmed')}
    </span>
  );
}

export function AdvisoryChip({ hit, machineId }: { hit: AdvisoryHit; machineId?: string }) {
  const t = useI18n().t;
  const rating = cvssRating(hit.cvss);
  const open = isOpenHit(hit);
  return (
    <Link
      to={`/lifecycle/advisories/${encodeURIComponent(hit.id)}${machineId ? `?machine=${encodeURIComponent(machineId)}` : ''}`}
      className={`chip adv-chip adv-${hit.match}${open ? ' adv-open' : ''}`}
      title={hit.reason}
    >
      <Icon name={hit.match === 'affected' ? 'warn' : hit.match === 'possibly-affected' ? 'help' : 'search'} />
      <span className="mono">{hit.id}</span>
      <span className="small">{t(matchKey(hit.match))}</span>
      {hit.cvss !== undefined && (
        <span className={`badge cvss cvss-${rating}`}>
          CVSS {hit.cvss.toFixed(1)}
        </span>
      )}
      {hit.review ? (
        <span className="badge">
          <Icon name="check" /> {t(reviewStateKey(hit.review.state))}
        </span>
      ) : open ? (
        <span className="badge badge-warn">{t('lc.notReviewed')}</span>
      ) : null}
    </Link>
  );
}

export function MigrationCta({ compact }: { compact?: boolean }) {
  const t = useI18n().t;
  return (
    <a className={`btn ${compact ? 'btn-small' : 'btn-primary'} lc-cta no-print`} href={MIGRATION_CTA_MAILTO}>
      <Icon name="external" /> {t('lc.cta')}
    </a>
  );
}

export function StatTiles({ counts, openAdvisories, onPick, picked }: { counts: Record<LifecycleStatus, number>; openAdvisories: number; onPick?: (s: LifecycleStatus | '') => void; picked?: string }) {
  const t = useI18n().t;
  return (
    <ul className="stat-tiles" aria-label={t('lc.counts')}>
      {STATUS_ORDER.map((s) => {
        const body = (
          <>
            <span className="stat-value">{counts[s]}</span>
            <span className="stat-label">
              <Icon name={STATUS_ICON[s]} /> {t(statusKey(s))}
            </span>
          </>
        );
        return (
          <li key={s}>
            {onPick ? (
              <button type="button" className={`stat-tile lc-${s}`} aria-pressed={picked === s} onClick={() => onPick(picked === s ? '' : s)}>
                {body}
              </button>
            ) : (
              <div className={`stat-tile lc-${s}`}>{body}</div>
            )}
          </li>
        );
      })}
      <li>
        <div className={`stat-tile${openAdvisories > 0 ? ' stat-alert' : ''}`}>
          <span className="stat-value">{openAdvisories}</span>
          <span className="stat-label">
            <Icon name="shield" /> {t('lc.openAdvisories')}
          </span>
        </div>
      </li>
    </ul>
  );
}

export function datesText(t: TFunction, item: InstalledItem, locale: string): string[] {
  const r = item.record;
  if (!r) return [];
  const out: string[] = [];
  if (r.phaseOutDate) out.push(`${t('lc.date.phaseOut')} ${formatDate(r.phaseOutDate, locale)}`);
  if (r.discontinuedDate) out.push(`${t('lc.date.discontinued')} ${formatDate(r.discontinuedDate, locale)}`);
  if (r.endOfSupportDate) out.push(`${t('lc.date.endOfSupport')} ${formatDate(r.endOfSupportDate, locale)}`);
  return out;
}

export function positionOf(i: Pick<InstalledItem, 'station' | 'rack' | 'slot'>): string {
  const rs = [i.rack, i.slot].filter((x) => x !== undefined).join('.');
  return [i.station, rs].filter(Boolean).join(' / ');
}

/** The installed-base table; used on the lifecycle page, the report and per machine. */
export function LifecycleTable({ items, showMachine, showCta = true }: { items: InstalledItem[]; showMachine: boolean; showCta?: boolean }) {
  const { t, locale } = useI18n();
  return (
    <div className="table-wrap">
      <table className="table table-cards lc-table">
        <thead>
          <tr>
            {showMachine && <th scope="col">{t('lc.col.machine')}</th>}
            <th scope="col">{t('lc.col.item')}</th>
            <th scope="col">{t('lc.col.order')}</th>
            <th scope="col">{t('lc.col.status')}</th>
            <th scope="col">{t('lc.col.dates')}</th>
            <th scope="col">{t('lc.col.successor')}</th>
            <th scope="col">{t('lc.col.advisories')}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={`${i.machineId}/${i.hardwareId}`} className={isObsolete(i.status) ? 'lc-row-obsolete' : undefined}>
              {showMachine && (
                <td data-label={t('lc.col.machine')}>
                  <Link to={`/machines/${i.machineId}/versions/${i.versionId}/hardware`}>{i.machineName}</Link>
                </td>
              )}
              <td data-label={t('lc.col.item')}>
                <strong>{i.name}</strong>
                <div className="muted small">
                  <span className="badge">{i.type.toUpperCase()}</span> <span className="mono">{positionOf(i)}</span>
                  {i.firmware && <span className="mono"> · {i.firmware}</span>}
                </div>
              </td>
              <td data-label={t('lc.col.order')} className="mono">
                {i.orderNumber ?? ''}
                {i.record?.family && <div className="muted small">{i.record.family}</div>}
              </td>
              <td data-label={t('lc.col.status')}>
                <StatusBadge status={i.status} />
                <Unconfirmed item={i} />
              </td>
              <td data-label={t('lc.col.dates')} className="small">
                {datesText(t, i, locale).map((x) => (
                  <div key={x}>{x}</div>
                ))}
              </td>
              <td data-label={t('lc.col.successor')}>
                {i.record?.successor ?? ''}
                {showCta && isObsolete(i.status) && (
                  <div>
                    <MigrationCta compact />
                  </div>
                )}
              </td>
              <td data-label={t('lc.col.advisories')}>
                {i.advisories.length > 0 && (
                  <ul className="chip-list">
                    {i.advisories.map((h) => (
                      <li key={h.id}>
                        <AdvisoryChip hit={h} machineId={i.machineId} />
                      </li>
                    ))}
                  </ul>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
