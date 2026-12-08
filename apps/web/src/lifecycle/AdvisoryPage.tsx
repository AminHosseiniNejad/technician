import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { AdvisoryReview, InstalledItem, AdvisoryHit } from '@technician/api-contract';
import { api } from '../api/client';
import { qk, useLifecycle } from '../api/hooks';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n } from '../i18n';
import { formatDate, formatDateTime } from '../util/format';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { matchKey, positionOf, reviewStateKey, StatusBadge } from './LifecycleUi';
import { cvssRating, groupAdvisories } from './lifecycleUtil';

const STATES: AdvisoryReview['state'][] = ['not-applicable', 'mitigated', 'accepted', 'fixed'];

/** One advisory: what it is, which machines and items it hits, and the per-machine review. */
export function AdvisoryPage() {
  const { t, locale } = useI18n();
  const { advisoryId = '' } = useParams();
  const [params] = useSearchParams();
  const focusMachine = params.get('machine');
  const base = useLifecycle();
  if (base.isPending) return <Loading />;
  if (base.isError) return <ErrorBox error={base.error} onRetry={() => base.refetch()} />;
  const g = groupAdvisories(base.data.items).find((x) => x.id === advisoryId);
  if (!g)
    return (
      <div className="page">
        <Link to="/lifecycle" className="back-link">
          {t('app.back')}
        </Link>
        <p className="notice notice-warn">{t('app.notFound')}</p>
      </div>
    );
  // Reviews are per machine and advisory: group the hits by machine.
  const byMachine = new Map<string, { item: InstalledItem; hit: AdvisoryHit }[]>();
  for (const h of g.hits) byMachine.set(h.item.machineId, [...(byMachine.get(h.item.machineId) ?? []), h]);
  const machines = [...byMachine.entries()].sort(([a], [b]) => (a === focusMachine ? -1 : b === focusMachine ? 1 : 0));
  const rating = cvssRating(g.cvss);
  const demo = /DEMO/i.test(g.id);

  return (
    <div className="page adv-page">
      <Link to="/lifecycle" className="back-link">
        ← {t('lc.title')}
      </Link>
      <h1>
        <span className="mono">{g.id}</span>
      </h1>
      {demo && (
        <p className="notice notice-warn">
          <Icon name="warn" /> {t('lc.demoAdvisory')}
        </p>
      )}
      <p className="adv-heading">{g.title}</p>
      <dl className="kv">
        {g.cvss !== undefined && (
          <>
            <dt>CVSS v3</dt>
            <dd>
              <span className={`badge cvss cvss-${rating}`}>
                {g.cvss.toFixed(1)} {rating && t(`lc.cvss.${rating}`)}
              </span>
            </dd>
          </>
        )}
        {g.published && (
          <>
            <dt>{t('lc.published')}</dt>
            <dd>{formatDate(g.published, locale)}</dd>
          </>
        )}
        {g.url && (
          <>
            <dt>{t('lc.source')}</dt>
            <dd>
              <a href={g.url} target="_blank" rel="noopener noreferrer">
                {g.url} <Icon name="external" />
              </a>
            </dd>
          </>
        )}
      </dl>

      {machines.map(([mid, hits]) => (
        <section key={mid} className="panel" aria-labelledby={`adv-m-${mid}`}>
          <h2 id={`adv-m-${mid}`}>
            <Link to={`/machines/${mid}/versions/${hits[0]!.item.versionId}/hardware`}>{hits[0]!.item.machineName}</Link>
          </h2>
          <ul className="adv-hits">
            {hits.map(({ item, hit }) => (
              <li key={item.hardwareId}>
                <p>
                  <strong>{item.name}</strong> <span className="mono small">{item.orderNumber}</span>{' '}
                  {item.firmware && <span className="mono small">{item.firmware}</span>} <span className="muted small">{positionOf(item)}</span>{' '}
                  <StatusBadge status={item.status} />
                </p>
                <p>
                  <span className={`badge adv-match adv-${hit.match}`}>
                    <Icon name={hit.match === 'affected' ? 'warn' : 'help'} /> {t(matchKey(hit.match))}
                  </span>{' '}
                  <span className="small">{hit.reason}</span>
                </p>
                {hit.fixedIn && (
                  <p className="small">
                    {t('lc.fixedIn')}: <span className="mono">{hit.fixedIn}</span>
                  </p>
                )}
              </li>
            ))}
          </ul>
          <ReviewBlock machineId={mid} advisoryId={g.id} review={hits.find((h) => h.hit.review)?.hit.review} />
        </section>
      ))}
    </div>
  );
}

function ReviewBlock({ machineId, advisoryId, review }: { machineId: string; advisoryId: string; review?: AdvisoryReview }) {
  const { t, locale } = useI18n();
  const admin = useIsAdmin();
  const qc = useQueryClient();
  const [state, setState] = useState<AdvisoryReview['state']>(review?.state ?? 'not-applicable');
  const [note, setNote] = useState('');
  const [history, setHistory] = useState<AdvisoryReview[]>(review ? [review] : []);
  const save = useMutation({
    mutationFn: () => api.reviewAdvisory(machineId, advisoryId, { state, note: note.trim() }),
    onSuccess: (r) => {
      setHistory((h) => [r, ...h.filter((x) => x.at !== r.at)]);
      setNote('');
      void qc.invalidateQueries({ queryKey: qk.lifecycle });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <div className="adv-review">
      <h3>{t('lc.reviewTitle')}</h3>
      {history.length === 0 ? (
        <p className="muted small">{t('lc.notReviewed')}</p>
      ) : (
        <ul className="rev-list">
          {history.map((r) => (
            <li key={r.at} className="rev">
              <div className="rev-head">
                <span className="badge">
                  <Icon name="check" /> {t(reviewStateKey(r.state))}
                </span>{' '}
                <span className="small">
                  {r.byName} · {formatDateTime(r.at, locale)}
                </span>
              </div>
              {r.note && <p className="rev-body">{r.note}</p>}
            </li>
          ))}
        </ul>
      )}
      {history.length > 0 && <p className="muted small">{t('lc.reviewHistoryHint')}</p>}
      {admin && (
        <form className="form" onSubmit={submit}>
          <fieldset className="field">
            <legend>{t('lc.reviewState')}</legend>
            <div className="seg" role="radiogroup">
              {STATES.map((s) => (
                <label key={s} className="seg-btn">
                  <input type="radio" name={`state-${machineId}`} className="visually-hidden" checked={state === s} onChange={() => setState(s)} />
                  {t(reviewStateKey(s))}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="field">
            <span>{t('lc.reviewNote')}</span>
            <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} required={state !== 'fixed'} />
          </label>
          {save.isError && <ErrorBox error={save.error} />}
          <div className="row">
            <button className="btn btn-primary" disabled={save.isPending}>
              {t('lc.reviewSave')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
