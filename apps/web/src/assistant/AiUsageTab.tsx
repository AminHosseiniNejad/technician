/**
 * v0.15 admin: AI usage and credit. This server's AI calls (tokens as the API reported them, cost at list price), the
 * credit left (balance copied from the Console's Billing page minus what was spent since) and, with an Admin API key
 * on the server, the Console's own figures for the same period.
 */
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AiFeature, AiTokenUsage, AiUsageReport } from '@technician/api-contract';
import { api } from '../api/client';
import { useI18n, type MessageKey } from '../i18n';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { fmtTokens, fmtUsd } from './UsageLine';

type Period = 'thisMonth' | 'lastMonth' | 'last30';

function periodRange(p: Period, now = new Date()): { from: string; to?: string } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  if (p === 'lastMonth') return { from: new Date(Date.UTC(y, m - 1, 1)).toISOString(), to: new Date(Date.UTC(y, m, 1)).toISOString() };
  if (p === 'last30') return { from: new Date(now.getTime() - 30 * 86_400_000).toISOString() };
  return { from: new Date(Date.UTC(y, m, 1)).toISOString() };
}

/** The Console's Billing page (from Anthropic's pricing docs). */
const BILLING_URL = 'https://platform.claude.com/spending/billing';

export function AiUsageTab() {
  const { t } = useI18n();
  const [period, setPeriod] = useState<Period>('thisMonth');
  const q = useQuery({ queryKey: ['ai-usage', period], queryFn: () => api.aiUsage(periodRange(period)) });
  return (
    <div className="ai-usage-admin">
      <p className="small">{t('usage.admin.intro')}</p>
      <div className="row wrap">
        {(['thisMonth', 'lastMonth', 'last30'] as const).map((p) => (
          <button key={p} type="button" className={`btn btn-small${period === p ? ' active' : ''}`} aria-pressed={period === p} onClick={() => setPeriod(p)}>
            {t(`usage.admin.${p}`)}
          </button>
        ))}
        <button type="button" className="btn btn-small" onClick={() => q.refetch()} disabled={q.isFetching}>
          <Icon name="sync" /> {t('usage.admin.refresh')}
        </button>
      </div>
      {q.isPending ? <Loading /> : q.isError ? <ErrorBox error={q.error} onRetry={() => q.refetch()} /> : <Report r={q.data} />}
    </div>
  );
}

function Report({ r }: { r: AiUsageReport }) {
  const { t } = useI18n();
  return (
    <>
      <CreditCard r={r} />
      <ul className="stat-tiles">
        <li className="stat-tile">
          <span className="stat-value">{r.totals.costUsd !== null ? fmtUsd(r.totals.costUsd) : '–'}</span>
          <span className="stat-label">{t('usage.admin.cost')}</span>
        </li>
        <li className="stat-tile" title={`${r.totals.total.toLocaleString()}`}>
          <span className="stat-value">{fmtTokens(r.totals.total)}</span>
          <span className="stat-label">{t('usage.admin.tokens')}</span>
        </li>
        <li className="stat-tile">
          <span className="stat-value">{r.totals.calls.toLocaleString()}</span>
          <span className="stat-label">{t('usage.admin.callsTitle')}</span>
        </li>
      </ul>
      <ConsoleCard r={r} />
      {r.totals.calls === 0 ? (
        <p className="muted">{t('usage.admin.empty')}</p>
      ) : (
        <>
          <UsageTable title={t('usage.admin.byFeature')} rows={r.byFeature.map((x) => ({ name: t(`usage.feature.${x.feature as AiFeature}` as MessageKey), u: x }))} />
          <UsageTable title={t('usage.admin.byModel')} rows={r.byModel.map((x) => ({ name: x.model, u: x }))} />
          <UsageTable title={t('usage.admin.byUser')} rows={r.byUser.map((x) => ({ name: x.userName, u: x }))} />
          <UsageTable title={t('usage.admin.byDay')} rows={r.byDay.map((x) => ({ name: x.day, u: x }))} />
        </>
      )}
    </>
  );
}

function UsageTable({ title, rows }: { title: string; rows: { name: string; u: AiTokenUsage }[] }) {
  const { t } = useI18n();
  return (
    <section className="entry-section">
      <h3 className="h4">{title}</h3>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('usage.col.name')}</th>
              <th className="num">{t('usage.col.input')}</th>
              <th className="num">{t('usage.col.cacheRead')}</th>
              <th className="num">{t('usage.col.cacheWrite')}</th>
              <th className="num">{t('usage.col.output')}</th>
              <th className="num">{t('usage.col.total')}</th>
              <th className="num">{t('usage.col.calls')}</th>
              <th className="num">{t('usage.col.cost')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ name, u }) => (
              <tr key={name}>
                <td>{name}</td>
                <td className="num">{u.input.toLocaleString()}</td>
                <td className="num">{u.cacheRead.toLocaleString()}</td>
                <td className="num">{u.cacheWrite.toLocaleString()}</td>
                <td className="num">{u.output.toLocaleString()}</td>
                <td className="num">{u.total.toLocaleString()}</td>
                <td className="num">{u.calls.toLocaleString()}</td>
                <td className="num">{u.costUsd !== null ? fmtUsd(u.costUsd) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** A datetime-local value for a Date, in local time. */
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

function CreditCard({ r }: { r: AiUsageReport }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const c = r.credit;
  const [editing, setEditing] = useState(false);
  const [balance, setBalance] = useState('');
  const [asOf, setAsOf] = useState(localInput(new Date()));
  const save = useMutation({
    mutationFn: (balanceUsd: number | null) => api.setAiCredit({ balanceUsd, ...(balanceUsd !== null ? { asOf: new Date(asOf).toISOString() } : {}) }),
    onSuccess: () => {
      setEditing(false);
      setBalance('');
      qc.invalidateQueries({ queryKey: ['ai-usage'] });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(balance.replace(',', '.'));
    if (Number.isFinite(n) && n >= 0) save.mutate(n);
  };
  const date = (iso: string) => new Date(iso).toLocaleString(locale === 'sv' ? 'sv-SE' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const low = c && (c.leftUsd <= 0 || c.leftUsd < c.balanceUsd * 0.1);

  return (
    <section className="card ai-credit" aria-labelledby="ai-credit-title">
      <h3 id="ai-credit-title" className="h4">
        {t('usage.credit.title')}
      </h3>
      {c ? (
        <>
          <p className={`ai-credit-left${low ? ' warn-text' : ''}`}>
            <strong>{t('usage.credit.left', { usd: fmtUsd(c.leftUsd) })}</strong>
          </p>
          <p className="small">{t('usage.credit.detail', { balance: fmtUsd(c.balanceUsd), date: date(c.asOf), spent: fmtUsd(c.spentSinceUsd) })}</p>
          <p className="small muted">{c.basis === 'console' ? t('usage.credit.basisConsole', { until: date(c.consoleUntil!) }) : t('usage.credit.basisApp')}</p>
          {c.setBy && c.setAt && <p className="small muted">{t('usage.credit.setBy', { name: c.setBy, date: date(c.setAt) })}</p>}
          {low && (
            <p className="notice notice-warn small" role="status">
              <Icon name="warn" /> {t('usage.credit.low')}
            </p>
          )}
        </>
      ) : (
        <p className="small">{t('usage.credit.none')}</p>
      )}
      {editing || !c ? (
        <form className="row wrap ai-credit-form" onSubmit={submit}>
          <label className="field">
            <span>{c ? t('usage.credit.update') : t('usage.credit.balance')}</span>
            <input inputMode="decimal" required value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="25.00" />
          </label>
          <label className="field">
            <span>{t('usage.credit.asOf')}</span>
            <input type="datetime-local" required value={asOf} max={localInput(new Date())} onChange={(e) => setAsOf(e.target.value)} />
          </label>
          <button className="btn btn-primary" disabled={save.isPending}>
            {t('usage.credit.save')}
          </button>
          {c && (
            <button type="button" className="btn" onClick={() => setEditing(false)}>
              {t('usage.credit.cancel')}
            </button>
          )}
        </form>
      ) : (
        <div className="row wrap">
          <button type="button" className="btn btn-small" onClick={() => { setAsOf(localInput(new Date())); setEditing(true); }}>
            {t('usage.credit.update')}
          </button>
          <button type="button" className="btn btn-small" disabled={save.isPending} onClick={() => save.mutate(null)}>
            {t('usage.credit.remove')}
          </button>
        </div>
      )}
      <p className="small">
        <a href={BILLING_URL} target="_blank" rel="noreferrer noopener">
          {t('usage.credit.open')} ↗
        </a>
      </p>
      {save.isError && <ErrorBox error={save.error} />}
    </section>
  );
}

function ConsoleCard({ r }: { r: AiUsageReport }) {
  const { t, locale } = useI18n();
  const c = r.console;
  const date = (iso: string) => new Date(iso).toLocaleString(locale === 'sv' ? 'sv-SE' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <section className="card ai-console" aria-labelledby="ai-console-title">
      <h3 id="ai-console-title" className="h4">
        {t('usage.console.title')}
        {c.scope && <span className="chip small"> {t(`usage.console.scope.${c.scope}`)}</span>}
      </h3>
      {!c.configured ? (
        <p className="small muted">{t('usage.console.off')}</p>
      ) : c.error ? (
        <p className="notice notice-warn small">
          <Icon name="warn" /> {t('usage.console.error', { msg: c.error })}
        </p>
      ) : !c.usage || !c.until ? (
        <p className="small muted">{t('usage.console.noData')}</p>
      ) : (
        <>
          <p className="small muted">{t('usage.console.until', { date: date(c.until) })}</p>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th />
                  <th className="num">{t('usage.col.input')}</th>
                  <th className="num">{t('usage.col.cacheRead')}</th>
                  <th className="num">{t('usage.col.cacheWrite')}</th>
                  <th className="num">{t('usage.col.output')}</th>
                  <th className="num">{t('usage.col.calls')}</th>
                  <th className="num">{t('usage.col.cost')}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">{t('usage.console.colConsole')}</th>
                  <td className="num">{c.usage.input.toLocaleString()}</td>
                  <td className="num">{c.usage.cacheRead.toLocaleString()}</td>
                  <td className="num">{c.usage.cacheWrite.toLocaleString()}</td>
                  <td className="num">{c.usage.output.toLocaleString()}</td>
                  <td className="num">{c.usage.calls.toLocaleString()}</td>
                  <td className="num">{c.costUsd !== undefined ? fmtUsd(c.costUsd) : '–'}</td>
                </tr>
                {c.app && (
                  <tr>
                    <th scope="row">{t('usage.console.colApp')}</th>
                    <td className="num">{c.app.input.toLocaleString()}</td>
                    <td className="num">{c.app.cacheRead.toLocaleString()}</td>
                    <td className="num">{c.app.cacheWrite.toLocaleString()}</td>
                    <td className="num">{c.app.output.toLocaleString()}</td>
                    <td className="num">{c.app.calls.toLocaleString()}</td>
                    <td className="num">{c.app.costUsd !== null ? fmtUsd(c.app.costUsd) : '–'}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="small muted">{t('usage.console.note')}</p>
        </>
      )}
    </section>
  );
}
