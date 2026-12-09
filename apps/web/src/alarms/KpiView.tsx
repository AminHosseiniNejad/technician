import type { AlarmDataset, AlarmKpis, BacktestResult } from '@technician/api-contract';
import { useAlarmKpis, useBacktest } from '../api/hooks';
import { useI18n } from '../i18n';
import { formatDateTime } from '../util/format';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { CATEGORIES, pct } from './alarmUtil';
import { CategoryBadge, catName } from './CategoryUi';

/** "Nyckeltal": alarm-system health (ISA-18.2 / EEMUA 191 as reference), data quality, back-test. */
export function KpiView({ dataset }: { dataset: AlarmDataset }) {
  const { t, locale } = useI18n();
  const kpis = useAlarmKpis(dataset.id);
  const bt = useBacktest(dataset.id);
  if (kpis.isPending) return <Loading />;
  if (kpis.isError) return <ErrorBox error={kpis.error} onRetry={() => kpis.refetch()} />;
  const k = kpis.data;
  const fileName = (id: string) => dataset.files.find((f) => f.id === id)?.fileName ?? id;

  return (
    <div className="kpi-view">
      <p className="small muted">
        {t('kpi.period', { from: formatDateTime(k.from, locale), to: formatDateTime(k.to, locale) })} · {t('kpi.reference')}
      </p>
      <ul className="stat-tiles">
        <Tile value={k.avgPer10Min.toLocaleString(locale)} label={t('kpi.avg')} alert={k.avgPer10Min > 1} hint={t('kpi.avgHint')} />
        <Tile value={k.peakPer10Min.toLocaleString(locale)} label={t('kpi.peak')} alert={k.peakPer10Min > 10} hint={t('kpi.peakHint')} />
        <Tile value={`${(k.percentTimeInFlood).toLocaleString(locale)} %`} label={t('kpi.flood')} alert={k.percentTimeInFlood > 1} hint={t('kpi.floodHint')} />
        <Tile value={String(k.floods)} label={t('kpi.floods')} />
        <Tile value={String(k.standing)} label={t('kpi.standing')} alert={k.standing > 0} hint={t('kpi.standingHint')} />
        <Tile value={pct(k.hiddenShare)} label={t('kpi.hidden')} hint={t('kpi.hiddenHint')} />
      </ul>

      <div className="kpi-grid">
        <section className="panel">
          <h3>{t('kpi.badActors')}</h3>
          {k.badActors.length === 0 ? (
            <p className="muted">–</p>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>{t('kpi.alarm')}</th>
                    <th className="num">{t('kpi.count')}</th>
                    <th>{t('occ.category')}</th>
                  </tr>
                </thead>
                <tbody>
                  {k.badActors.map((b, i) => (
                    <tr key={b.alarmId}>
                      <td>{i + 1}</td>
                      <td>
                        <span className="mono small">{b.alarmId}</span> {b.text}
                      </td>
                      <td className="num">{b.count}</td>
                      <td>
                        <CategoryBadge category={b.category} withName />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="panel">
          <h3>{t('kpi.chattering')}</h3>
          <p className="small muted">{t('kpi.chatteringHint')}</p>
          {k.chattering.length === 0 ? (
            <p className="muted">{t('kpi.noChattering')}</p>
          ) : (
            <ul>
              {k.chattering.map((c) => (
                <li key={c.alarmId}>
                  <span className="mono small">{c.alarmId}</span> {c.text}: <strong>{t('kpi.raises', { n: c.count })}</strong>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel">
          <h3>{t('kpi.byCategory')}</h3>
          <CategoryBars k={k} />
        </section>

        <section className="panel">
          <h3>{t('kpi.weekly')}</h3>
          <WeeklyBars k={k} />
        </section>
      </div>

      <section className="panel">
        <h3>{t('kpi.dataQuality')}</h3>
        <ul className="dq-list">
          {k.dataQuality.map((q) => (
            <li key={q.fileId} className="dq">
              <div className="row wrap">
                <span className="mono">{fileName(q.fileId)}</span>
                <span className={`badge ${q.score >= 80 ? 'dq-good' : q.score >= 50 ? 'dq-mid' : 'dq-bad'}`}>
                  {t('kpi.score', { n: q.score })} · {t(q.score >= 80 ? 'kpi.dq.good' : q.score >= 50 ? 'kpi.dq.mid' : 'kpi.dq.bad')}
                </span>
              </div>
              {q.issues.length > 0 ? (
                <ul className="small">
                  {q.issues.map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
              ) : (
                <p className="small muted">{t('kpi.noIssues')}</p>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h3>{t('bt.title')}</h3>
        <p className="small muted">{t('bt.intro')}</p>
        {bt.isPending ? <Loading /> : bt.isError ? <ErrorBox error={bt.error} /> : <Backtest r={bt.data} />}
      </section>
    </div>
  );
}

function Tile({ value, label, alert, hint }: { value: string; label: string; alert?: boolean; hint?: string }) {
  const { t } = useI18n();
  return (
    <li className={`stat-tile${alert ? ' stat-alert' : ''}`} title={hint}>
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
      {alert && (
        <span className="small">
          <Icon name="warn" /> {t('kpi.overRef')}
        </span>
      )}
    </li>
  );
}

/** Horizontal bars, one per category, each with its count as text. */
function CategoryBars({ k }: { k: AlarmKpis }) {
  const { t } = useI18n();
  const max = Math.max(1, ...CATEGORIES.map((c) => k.byCategory[c] ?? 0));
  const rowH = 26;
  const labelW = 170;
  const W = 460;
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${CATEGORIES.length * rowH + 4}`} role="img" aria-label={t('kpi.byCategory')}>
      {CATEGORIES.map((c, i) => {
        const n = k.byCategory[c] ?? 0;
        const w = ((W - labelW - 50) * n) / max;
        return (
          <g key={c} transform={`translate(0 ${i * rowH})`} className={`cat-${c}`}>
            <text x={0} y={17} className="chart-label">
              {c} {t(catName(c))}
            </text>
            <rect x={labelW} y={5} width={Math.max(n ? 2 : 0, w)} height={16} rx={2} className="chart-bar" />
            <text x={labelW + w + 6} y={17} className="chart-value">
              {n}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** Weekly alarm counts as bars, with stops and X1 as text under each week. */
function WeeklyBars({ k }: { k: AlarmKpis }) {
  const { t } = useI18n();
  if (!k.weekly.length) return <p className="muted">–</p>;
  const max = Math.max(1, ...k.weekly.map((w) => w.count));
  const colW = 92;
  const H = 120;
  const W = Math.max(300, k.weekly.length * colW);
  return (
    <div className="table-wrap">
      <svg className="chart" width={W} viewBox={`0 0 ${W} ${H + 64}`} role="img" aria-label={t('kpi.weekly')}>
        {k.weekly.map((w, i) => {
          const h = (H * w.count) / max;
          const x = i * colW + 16;
          return (
            <g key={w.week}>
              <rect x={x} y={14 + H - h} width={colW - 36} height={h} rx={2} className="chart-bar" />
              <text x={x} y={10 + H - h} className="chart-value">
                {t('kpi.alarmsN', { n: w.count })}
              </text>
              <text x={x} y={H + 30} className="chart-label">
                {w.week}
              </text>
              <text x={x} y={H + 46} className="chart-sub">
                {t('kpi.stopsN', { n: w.stops })}
              </text>
              <text x={x} y={H + 60} className="chart-sub">
                X1: {w.x1}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function Backtest({ r }: { r: BacktestResult }) {
  const { t } = useI18n();
  if (r.stopsWithCause === 0) return <p className="muted">{t('bt.none')}</p>;
  const ok = r.top3Share >= 0.6;
  return (
    <>
      <ul className="stat-tiles">
        <li className="stat-tile">
          <span className="stat-value">{r.stopsWithCause}</span>
          <span className="stat-label">{t('bt.stops')}</span>
        </li>
        <li className="stat-tile">
          <span className="stat-value">{r.top1}</span>
          <span className="stat-label">{t('bt.top1')}</span>
        </li>
        <li className="stat-tile">
          <span className="stat-value">{r.top3}</span>
          <span className="stat-label">{t('bt.top3')}</span>
        </li>
        <li className={`stat-tile${ok ? '' : ' stat-alert'}`}>
          <span className="stat-value">{pct(r.top3Share)}</span>
          <span className="stat-label">{t('bt.share')}</span>
          <span className="small">
            <Icon name={ok ? 'check' : 'warn'} /> {ok ? t('bt.targetMet') : t('bt.targetMissed')}
          </span>
        </li>
      </ul>
      {r.misses.length > 0 && (
        <details>
          <summary>{t('bt.misses', { n: r.misses.length })}</summary>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('bt.documented')}</th>
                  <th>{t('bt.candidates')}</th>
                </tr>
              </thead>
              <tbody>
                {r.misses.map((m) => (
                  <tr key={m.stopId}>
                    <td>{m.documentedCause}</td>
                    <td>{m.candidates.join(' · ') || '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </>
  );
}
