import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { LifecycleStatus } from '@technician/api-contract';
import { useLifecycle } from '../api/hooks';
import { api, isMock } from '../api/client';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n } from '../i18n';
import { formatDate, formatDateTime } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { AdvisoryChip, LifecycleTable, MigrationCta, StatTiles, statusKey } from './LifecycleUi';
import { filterItems, groupAdvisories, isObsolete, machinesOf, sortItems, STATUS_ORDER, type LifecycleFilter } from './lifecycleUtil';

const TYPES = ['cpu', 'io', 'cp', 'ps', 'im', 'fm', 'drive', 'hmi', 'other'];

/** "Livscykel": installed base across all machines (latest program version each). */
export function LifecyclePage() {
  const { t, locale } = useI18n();
  const base = useLifecycle();
  const admin = useIsAdmin();
  const [f, setF] = useState<LifecycleFilter>({ status: '', machineId: '', type: '', q: '' });
  const items = useMemo(() => (base.data ? sortItems(filterItems(base.data.items, f)) : []), [base.data, f]);
  const advisories = useMemo(() => (base.data ? groupAdvisories(base.data.items) : []), [base.data]);

  if (base.isPending) return <Loading />;
  if (base.isError) return <ErrorBox error={base.error} onRetry={() => base.refetch()} />;
  const b = base.data;
  const machines = machinesOf(b.items);
  const anyObsolete = b.items.some((i) => isObsolete(i.status));

  return (
    <div className="page lc-page">
      <div className="page-head">
        <h1>{t('lc.title')}</h1>
        <div className="row">
          <Link to="/lifecycle/report" target="_blank" rel="noopener" className="btn">
            <Icon name="print" /> {t('lc.report')}
          </Link>
          {!isMock && (
            <a href={api.lifecycleDigestUrl(7)} target="_blank" rel="noopener" className="btn">
              <Icon name="clock" /> {t('lc.digest')}
            </a>
          )}
          {admin && (
            <Link to="/admin/lifecycle" className="btn">
              {t('nav.lifecycleData')}
            </Link>
          )}
        </div>
      </div>
      <p className="muted">{t('lc.intro')}</p>
      <p className="small muted">
        {t('lc.feedLine', { n: b.feed.builtInRecords })}{' '}
        {b.feed.bundle ? t('lc.feedBundle', { version: b.feed.bundle.version, date: formatDateTime(b.feed.bundle.uploadedAt, locale) }) : t('lc.feedNone')}
      </p>

      <StatTiles counts={b.counts} openAdvisories={b.openAdvisories} picked={f.status} onPick={(s) => setF({ ...f, status: s })} />

      {anyObsolete && (
        <div className="notice notice-info lc-cta-box">
          <span>{t('lc.ctaText')}</span>
          <MigrationCta />
        </div>
      )}

      {advisories.length > 0 && (
        <section className="page-section" aria-labelledby="lc-adv">
          <h2 id="lc-adv">{t('lc.advisories')}</h2>
          <ul className="adv-list">
            {advisories.map((g) => (
              <li key={g.id} className="panel adv-summary">
                <div>
                  <Link to={`/lifecycle/advisories/${encodeURIComponent(g.id)}`} className="adv-title">
                    <span className="mono">{g.id}</span> {g.title}
                  </Link>
                  <p className="small muted">
                    {g.published && `${t('lc.published')} ${formatDate(g.published, locale)} · `}
                    {t('lc.hits', { n: g.hits.length })}
                  </p>
                </div>
                <ul className="chip-list">
                  {g.hits.map(({ item, hit }) => (
                    <li key={`${item.machineId}/${item.hardwareId}`} className="adv-hit">
                      <span className="small">
                        {item.machineName}: {item.name}
                      </span>
                      <AdvisoryChip hit={hit} machineId={item.machineId} />
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="page-section" aria-labelledby="lc-items">
        <h2 id="lc-items">{t('lc.installedBase')}</h2>
        <div className="filters">
          <label className="field field-inline">
            <span>{t('lc.filter.status')}</span>
            <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as LifecycleStatus | 'obsolete' | '' })}>
              <option value="">{t('lc.filter.all')}</option>
              <option value="obsolete">{t('lc.filter.obsolete')}</option>
              {STATUS_ORDER.map((s) => (
                <option key={s} value={s}>
                  {t(statusKey(s))}
                </option>
              ))}
            </select>
          </label>
          <label className="field field-inline">
            <span>{t('lc.filter.machine')}</span>
            <select value={f.machineId} onChange={(e) => setF({ ...f, machineId: e.target.value })}>
              <option value="">{t('lc.filter.all')}</option>
              {machines.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field field-inline">
            <span>{t('lc.filter.type')}</span>
            <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
              <option value="">{t('lc.filter.all')}</option>
              {TYPES.map((x) => (
                <option key={x} value={x}>
                  {x.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={!!f.advisoriesOnly} onChange={(e) => setF({ ...f, advisoriesOnly: e.target.checked })} />
            {t('lc.filter.advisories')}
          </label>
          <div className="search-field">
            <Icon name="search" />
            <input type="search" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder={t('lc.filter.search')} aria-label={t('lc.filter.search')} />
          </div>
        </div>
        <p className="small muted" role="status">
          {t('lc.shown', { n: items.length, total: b.items.length })}
        </p>
        {items.length === 0 ? <Empty>{t('lc.empty')}</Empty> : <LifecycleTable items={items} showMachine />}
      </section>
    </div>
  );
}
