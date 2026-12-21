/**
 * v0.18 licence (admin): the installed licence, what it allows, this installation's id, installing a licence file
 * and choosing the machines it covers. Without a licence the product runs as the free tier (one machine, core).
 */
import { useEffect, useState, type ChangeEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LICENCE_FEATURES, type LicenceStatus, type LicenceWarning } from '@tagzon/api-contract';
import { api } from '../api/client';
import { useMachines } from '../api/hooks';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n, type MessageKey } from '../i18n';
import { formatDate, formatDateTime } from '../util/format';
import { ErrorBox, Loading } from '../util/Status';

export const licenceKey = ['licence'] as const;
export const useLicence = () => useQuery({ queryKey: licenceKey, queryFn: () => api.licence(), staleTime: 60_000, refetchInterval: 15 * 60_000 });

export function LicencePage() {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const q = useLicence();
  const machines = useMachines('');
  const [text, setText] = useState('');
  const [seats, setSeats] = useState<string[] | null>(null);
  const done = (s: LicenceStatus) => {
    qc.setQueryData(licenceKey, s);
    void qc.invalidateQueries();
  };
  const install = useMutation({ mutationFn: () => api.installLicence(text), onSuccess: (s) => (setText(''), done(s)) });
  const remove = useMutation({ mutationFn: () => api.removeLicence(), onSuccess: done });
  const saveSeats = useMutation({ mutationFn: (ids: string[]) => api.setLicenceSeats(ids), onSuccess: (s) => (setSeats(null), done(s)) });
  useEffect(() => {
    setSeats(null);
  }, [q.data?.machines.covered.join(',')]);

  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const s = q.data;
  const l = s.licence;
  const active = (machines.data ?? []).filter((m) => !m.retired);
  const chosen = seats ?? s.machines.covered;
  const limit = s.machines.limit;
  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) setText(await f.text());
    e.target.value = '';
  };
  const toggle = (id: string) => setSeats(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);

  return (
    <div className="page licence-page">
      <h1>{t('licence.title')}</h1>
      <LicenceNotices status={s} />

      <section className="panel">
        <h2>{t('licence.now')}</h2>
        <dl className="licence-facts">
          <dt>{t('licence.state')}</dt>
          <dd>
            <span className={`badge licence-state licence-state-${s.state}`}>{t(`licence.state.${s.state}` as MessageKey)}</span>
          </dd>
          {l && (
            <>
              <dt>{t('licence.customer')}</dt>
              <dd>
                {l.customer}
                {l.site ? ` · ${l.site}` : ''}
              </dd>
              <dt>{t('licence.type')}</dt>
              <dd>
                {t(`licence.type.${l.type}` as MessageKey)} <span className="muted small mono">({l.id})</span>
              </dd>
              <dt>{t('licence.valid')}</dt>
              <dd>
                {l.expiresAt ? t('licence.until', { date: formatDate(l.expiresAt, locale) }) : t('licence.noEnd')}
                {l.validFrom ? ` · ${t('licence.from', { date: formatDate(l.validFrom, locale) })}` : ''}
                {s.daysLeft !== undefined && s.daysLeft >= 0 ? ` · ${t('licence.daysLeft', { n: s.daysLeft })}` : ''}
              </dd>
            </>
          )}
          <dt>{t('licence.machines')}</dt>
          <dd>{limit === null ? t('licence.machinesAll', { n: s.machines.active }) : t('licence.machinesOf', { used: s.machines.covered.length, limit, active: s.machines.active })}</dd>
          <dt>{t('licence.features')}</dt>
          <dd>
            <ul className="licence-features">
              <li className="on">{t('licence.feature.core')}</li>
              {LICENCE_FEATURES.map((f) => (
                <li key={f} className={s.features.includes(f) ? 'on' : 'off'}>
                  {t(`licence.feature.${f}` as MessageKey)}
                </li>
              ))}
            </ul>
          </dd>
          {s.installedAt && (
            <>
              <dt>{t('licence.installed')}</dt>
              <dd>
                {formatDateTime(s.installedAt, locale)}
                {s.installedByName ? ` · ${s.installedByName}` : ''}
              </dd>
            </>
          )}
          <dt>{t('licence.installation')}</dt>
          <dd>
            <code className="mono">{s.installationId}</code>{' '}
            <button type="button" className="btn btn-small" onClick={() => void navigator.clipboard?.writeText(s.installationId)}>
              {t('licence.copy')}
            </button>
            <div className="small muted">{t('licence.installationHelp')}</div>
          </dd>
        </dl>
        {s.state === 'free' && <p className="small muted">{t('licence.freeHelp')}</p>}
      </section>

      <section className="panel">
        <h2>{t('licence.installTitle')}</h2>
        <p className="small muted">{t('licence.installHelp')}</p>
        <div className="row wrap" style={{ gap: '0.5rem' }}>
          <label className="btn">
            {t('licence.chooseFile')}
            <input type="file" accept=".lic,.json,application/json,text/plain" onChange={(e) => void onFile(e)} hidden />
          </label>
        </div>
        <label className="field">
          <span>{t('licence.paste')}</span>
          <textarea rows={5} className="mono small" value={text} onChange={(e) => setText(e.target.value)} placeholder='{ "format": "tagzon-licence/1", ... }' />
        </label>
        <div className="row wrap" style={{ gap: '0.5rem' }}>
          <button type="button" className="btn btn-primary" disabled={!text.trim() || install.isPending} onClick={() => install.mutate()}>
            {t('licence.install')}
          </button>
          {l && (
            <button type="button" className="btn" disabled={remove.isPending} onClick={() => window.confirm(t('licence.removeConfirm')) && remove.mutate()}>
              {t('licence.remove')}
            </button>
          )}
        </div>
        {(install.error || remove.error) && <ErrorBox error={install.error ?? remove.error} />}
      </section>

      {limit !== null && (
        <section className="panel">
          <h2>{t('licence.coveredTitle')}</h2>
          <p className="small muted">{t('licence.coveredHelp', { limit })}</p>
          {machines.isPending ? (
            <Loading />
          ) : (
            <ul className="licence-seats">
              {active.map((m) => (
                <li key={m.id}>
                  <label>
                    <input type="checkbox" checked={chosen.includes(m.id)} disabled={!chosen.includes(m.id) && chosen.length >= limit} onChange={() => toggle(m.id)} /> {m.name}
                  </label>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="btn btn-primary" disabled={!seats || saveSeats.isPending} onClick={() => saveSeats.mutate(chosen)}>
            {t('licence.saveCovered')}
          </button>
          {saveSeats.error && <ErrorBox error={saveSeats.error} />}
        </section>
      )}
    </div>
  );
}

const NOTICE: Record<LicenceWarning, MessageKey> = {
  expiring: 'licence.warn.expiring',
  grace: 'licence.warn.grace',
  expired: 'licence.warn.expired',
  pending: 'licence.warn.pending',
  uncovered: 'licence.warn.uncovered',
};

function LicenceNotices({ status }: { status: LicenceStatus }) {
  const { t, locale } = useI18n();
  if (!status.warnings.length) return null;
  const date = status.licence?.expiresAt ? formatDate(status.licence.expiresAt, locale) : '';
  return (
    <>
      {status.warnings.map((w) => (
        <p key={w} className={`notice ${w === 'expired' ? 'notice-error' : 'notice-warn'}`} role="status">
          {t(NOTICE[w], { date, n: Math.abs(status.daysLeft ?? 0), uncovered: status.machines.active - status.machines.covered.length })}
        </p>
      ))}
    </>
  );
}

/** Top-of-page banner for everyone when the licence needs attention; admins get a link to the licence page. */
export function LicenceBanner() {
  const { t, locale } = useI18n();
  const admin = useIsAdmin();
  const q = useLicence();
  const s = q.data;
  const w = s?.warnings.find((x) => x !== 'uncovered') ?? (s?.warnings.includes('uncovered') ? 'uncovered' : undefined);
  if (!s || !w) return null;
  const date = s.licence?.expiresAt ? formatDate(s.licence.expiresAt, locale) : '';
  return (
    <div className={`licence-banner licence-banner-${w === 'expired' ? 'error' : 'warn'}`} role="status">
      {t(NOTICE[w], { date, n: Math.abs(s.daysLeft ?? 0), uncovered: s.machines.active - s.machines.covered.length })}
      {admin && (
        <>
          {' '}
          <Link to="/admin/licence">{t('licence.open')}</Link>
        </>
      )}
    </div>
  );
}
