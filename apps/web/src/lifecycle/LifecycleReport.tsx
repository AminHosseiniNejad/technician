import { Link } from 'react-router-dom';
import { useLifecycle } from '../api/hooks';
import { useI18n } from '../i18n';
import { formatDateTime } from '../util/format';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { LifecycleTable, StatTiles } from './LifecycleUi';
import { groupAdvisories, isObsolete, machinesOf, sortItems } from './lifecycleUtil';

/** Print-friendly installed-base report: one section per machine, obsolete items first. */
export function LifecycleReport() {
  const { t, locale } = useI18n();
  const base = useLifecycle();
  if (base.isPending) return <Loading />;
  if (base.isError) return <ErrorBox error={base.error} />;
  const b = base.data;
  const advisories = groupAdvisories(b.items);
  const now = new Date().toISOString();
  return (
    <main className="report-page" id="main">
      <div className="qr-toolbar no-print">
        <Link to="/lifecycle" className="btn">
          {t('app.back')}
        </Link>
        <button type="button" className="btn btn-primary" onClick={() => window.print()}>
          <Icon name="print" /> {t('qr.print')}
        </button>
      </div>
      <header className="report-head">
        <h1>{t('lc.reportTitle')}</h1>
        <p className="small">
          {t('lc.reportMeta', { date: formatDateTime(now, locale), n: b.items.length, machines: machinesOf(b.items).length })}
          {b.feed.bundle && ` · ${t('lc.feedBundle', { version: b.feed.bundle.version, date: formatDateTime(b.feed.bundle.uploadedAt, locale) })}`}
        </p>
        <p className="small">{t('lc.reportSourceNote')}</p>
      </header>
      <StatTiles counts={b.counts} openAdvisories={b.openAdvisories} />
      {advisories.length > 0 && (
        <section className="report-section">
          <h2>{t('lc.advisories')}</h2>
          <ul>
            {advisories.map((g) => (
              <li key={g.id}>
                <strong className="mono">{g.id}</strong> {g.title}
                {g.cvss !== undefined && ` (CVSS ${g.cvss.toFixed(1)})`}: {g.hits.map((h) => `${h.item.machineName} / ${h.item.name}`).join(', ')}
              </li>
            ))}
          </ul>
        </section>
      )}
      {machinesOf(b.items).map((m) => {
        const items = sortItems(b.items.filter((i) => i.machineId === m.id));
        return (
          <section key={m.id} className="report-section">
            <h2>
              {m.name}{' '}
              <span className="small muted">
                {t('lc.reportObsolete', { n: items.filter((i) => isObsolete(i.status)).length, total: items.length })}
              </span>
            </h2>
            <LifecycleTable items={items} showMachine={false} showCta={false} />
          </section>
        );
      })}
    </main>
  );
}
