import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { AlarmDataset, CauseCandidate, StopCard } from '@technician/api-contract';
import { api } from '../api/client';
import { qk, useStops } from '../api/hooks';
import { useI18n, type MessageKey } from '../i18n';
import { formatDateTime } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { formatDuration, isNominal, pct } from './alarmUtil';
import { CategoryBadge } from './CategoryUi';

type Filter = 'unplanned' | 'planned' | 'all' | 'open';

/** "Varför stannade den?": stop cards, newest first. */
export function StopsView({ dataset }: { dataset: AlarmDataset }) {
  const { t } = useI18n();
  const stops = useStops(dataset.id);
  const [filter, setFilter] = useState<Filter>('unplanned');
  const shown = useMemo(
    () =>
      (stops.data ?? []).filter((c) =>
        filter === 'all' ? true : filter === 'planned' ? c.stop.planned : filter === 'open' ? !c.stop.planned && !c.label : !c.stop.planned,
      ),
    [stops.data, filter],
  );
  if (stops.isPending) return <Loading />;
  if (stops.isError) return <ErrorBox error={stops.error} onRetry={() => stops.refetch()} />;
  const count = (f: Filter) =>
    stops.data.filter((c) => (f === 'all' ? true : f === 'planned' ? c.stop.planned : f === 'open' ? !c.stop.planned && !c.label : !c.stop.planned)).length;

  return (
    <div className="stops-view">
      <div className="seg" role="group" aria-label={t('stop.filter')}>
        {(['unplanned', 'open', 'planned', 'all'] as Filter[]).map((f) => (
          <button key={f} type="button" className="seg-btn" aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {t(`stop.filter.${f}` as MessageKey)} ({count(f)})
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <Empty>{t('stop.none')}</Empty>
      ) : (
        <ol className="stop-list">
          {shown.map((c) => (
            <li key={c.stop.id}>
              <StopCardView card={c} dataset={dataset} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function StopCardView({ card, dataset }: { card: StopCard; dataset: AlarmDataset }) {
  const { t, locale } = useI18n();
  const [labelling, setLabelling] = useState(false);
  const s = card.stop;
  const m = encodeURIComponent(dataset.machineId);
  const codeHref = (blockId: string, network?: number) =>
    `/machines/${m}/versions/${encodeURIComponent(dataset.versionId)}/blocks/${encodeURIComponent(blockId)}${network ? `#n${network}` : ''}`;
  const alarmHref = (alarmId: string) => {
    const p = new URLSearchParams({ ds: dataset.id, view: 'timeline', alarm: alarmId, at: s.start });
    return `?${p.toString()}`;
  };
  const start = new Date(s.start).getTime();

  return (
    <article className={`stop-card panel${s.planned ? ' is-planned' : ''}`} aria-labelledby={`stop-${s.id}`}>
      <header className="stop-head">
        <h4 id={`stop-${s.id}`}>
          <Icon name="stop" /> {formatDateTime(s.start, locale)}
        </h4>
        <span className={`badge ${s.planned ? 'badge-planned' : 'badge-unplanned'}`}>{s.planned ? t('stop.planned') : t('stop.unplanned')}</span>
        <span className="badge">
          <Icon name="clock" /> {s.durationMs !== undefined ? formatDuration(s.durationMs) : t('stop.ongoing')}
        </span>
        <span className="small muted">{t(s.source === 'run-tag' ? 'stop.source.runTag' : 'stop.source.list')}</span>
      </header>

      {card.firstAlarm ? (
        <p className="stop-first">
          <span className="muted">{t('stop.firstAlarm')}:</span> <CategoryBadge category={card.firstAlarm.category} />{' '}
          <Link to={alarmHref(card.firstAlarm.alarmId)}>
            <strong>{card.firstAlarm.text}</strong>
          </Link>{' '}
          <span className="small muted">{t('stop.offset', { s: ((new Date(card.firstAlarm.raisedAt).getTime() - start) / 1000).toFixed(1) })}</span>
        </p>
      ) : (
        <p className="muted">{t('stop.noAlarm')}</p>
      )}

      {s.documentedCause && (
        <p className="stop-documented">
          <Icon name="doc" /> <span className="muted">{t('stop.documented')}:</span> {s.documentedCause}
        </p>
      )}

      {card.causes.length > 0 ? (
        <ol className="cause-list" aria-label={t('stop.causes')}>
          {card.causes.map((c, i) => (
            <li key={c.key} className="cause">
              <div className="cause-head">
                <span className="cause-rank">{i + 1}</span>
                <span className="cause-label">{c.label}</span>
                <ScoreBar score={c.score} />
              </div>
              <ul className="evidence">
                {c.evidence.map((e, j) => (
                  <li key={j}>
                    <span>{e.text}</span>{' '}
                    {e.blockId && (
                      <Link className="chip chip-small" to={codeHref(e.blockId, e.network)}>
                        {e.blockId}
                        {e.network ? ` · ${t('code.network', { n: e.network })}` : ''}
                      </Link>
                    )}
                    {e.alarmId && (
                      <Link className="chip chip-small" to={alarmHref(e.alarmId)}>
                        {t('stop.alarmN', { id: e.alarmId })}
                      </Link>
                    )}
                    {e.logbookEntryId && (
                      <Link className="chip chip-small" to={`/machines/${m}/logbook/${encodeURIComponent(e.logbookEntryId)}`}>
                        <Icon name="book" /> {t('stop.logEntry')}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted small">{t('stop.noCauses')}</p>
      )}

      {card.label && !labelling ? (
        <div className="notice notice-ok stop-label">
          <Icon name="check" />
          <div>
            <strong>{t('stop.confirmed')}:</strong> {card.label.cause}
            <div className="small muted">
              {card.label.byName} · {formatDateTime(card.label.at, locale)}
              {card.label.logbookEntryId && (
                <>
                  {' · '}
                  <Link to={`/machines/${m}/logbook/${encodeURIComponent(card.label.logbookEntryId)}`}>{t('stop.logEntry')}</Link>
                </>
              )}
            </div>
          </div>
          <button type="button" className="btn btn-small" onClick={() => setLabelling(true)}>
            {t('stop.change')}
          </button>
        </div>
      ) : labelling ? (
        <LabelForm card={card} dataset={dataset} onDone={() => setLabelling(false)} />
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setLabelling(true)}>
          <Icon name="check" /> {t('stop.confirm')}
        </button>
      )}

      {card.window.length > 0 && (
        <details className="stop-window">
          <summary>{t('stop.window', { n: card.window.length })}</summary>
          <ul>
            {card.window.map((o) => (
              <li key={o.id} className={isNominal(o.category) ? 'is-nominal' : ''}>
                <span className="mono small">{((new Date(o.raisedAt).getTime() - start) / 1000).toFixed(1)} s</span> <CategoryBadge category={o.category} /> {o.text}
                {isNominal(o.category) && <span className="small muted"> ({t('stop.nominal')})</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}

export function ScoreBar({ score }: { score: number }) {
  const w = Math.round(Math.max(0, Math.min(1, score)) * 100);
  return (
    <span className="score">
      <svg width="80" height="12" viewBox="0 0 80 12" aria-hidden="true" className="score-bar">
        <rect x="0" y="0" width="80" height="12" rx="3" className="score-bg" />
        <rect x="0" y="0" width={(w / 100) * 80} height="12" rx="3" className="score-fg" />
      </svg>
      <span className="score-text">{pct(score)}</span>
    </span>
  );
}

const OTHER = '\u0000other';

/** "Bekräfta orsak": one tap on a candidate (top one preselected), save. Free text when none fits. */
function LabelForm({ card, dataset, onDone }: { card: StopCard; dataset: AlarmDataset; onDone: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const initial = card.label?.cause;
  const known = card.causes.find((c) => c.label === initial);
  const [pick, setPick] = useState<string>(known ? known.key : initial ? OTHER : (card.causes[0]?.key ?? OTHER));
  const [other, setOther] = useState(initial && !known ? initial : '');
  const [toLogbook, setToLogbook] = useState(false);
  const cause = pick === OTHER ? other.trim() : (card.causes.find((c: CauseCandidate) => c.key === pick)?.label ?? '');
  const save = useMutation({
    mutationFn: () => api.labelStop(dataset.id, card.stop.id, { cause, toLogbook }),
    onSuccess: (updated) => {
      qc.setQueryData<StopCard[]>(qk.stops(dataset.id), (old) => old?.map((c) => (c.stop.id === updated.stop.id ? updated : c)));
      void qc.invalidateQueries({ queryKey: qk.alarmDataset(dataset.id) });
      if (toLogbook) void qc.invalidateQueries({ queryKey: qk.logbook });
      onDone();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (cause) save.mutate();
  };
  return (
    <form className="label-form" onSubmit={submit}>
      <fieldset className="field">
        <legend>{t('stop.whichCause')}</legend>
        <div className="label-options">
          {card.causes.map((c) => (
            <label key={c.key} className={`label-option${pick === c.key ? ' is-on' : ''}`}>
              <input type="radio" name={`cause-${card.stop.id}`} checked={pick === c.key} onChange={() => setPick(c.key)} />
              <span>{c.label}</span>
            </label>
          ))}
          <label className={`label-option${pick === OTHER ? ' is-on' : ''}`}>
            <input type="radio" name={`cause-${card.stop.id}`} checked={pick === OTHER} onChange={() => setPick(OTHER)} />
            <span>{t('stop.other')}</span>
          </label>
        </div>
        {pick === OTHER && (
          <input value={other} onChange={(e) => setOther(e.target.value)} placeholder={t('stop.otherPh')} aria-label={t('stop.other')} autoFocus />
        )}
      </fieldset>
      <label className="check">
        <input type="checkbox" checked={toLogbook} onChange={(e) => setToLogbook(e.target.checked)} />
        <span>{t('stop.toLogbook')}</span>
      </label>
      {save.isError && <ErrorBox error={save.error} />}
      <div className="row wrap">
        <button type="submit" className="btn btn-primary" disabled={!cause || save.isPending}>
          <Icon name="check" /> {t('app.save')}
        </button>
        <button type="button" className="btn" onClick={onDone}>
          {t('app.cancel')}
        </button>
      </div>
    </form>
  );
}
