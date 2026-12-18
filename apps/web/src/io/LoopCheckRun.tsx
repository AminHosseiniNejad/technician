import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import type { IoPoint, LoopCheck, LoopPointResult, LoopResult } from '@technician/api-contract';
import { api, isMock } from '../api/client';
import { qk, useIoList, useLoopCheck, useLoopPointHistory } from '../api/hooks';
import { useUser } from '../auth/AuthContext';
import { DocLink } from '../documents/DocLink';
import { useI18n, type TFunction } from '../i18n';
import { downloadUrl } from '../util/download';
import { formatDateTime } from '../util/format';
import { ErrorBox, Icon, Loading, type IconName } from '../util/Status';
import { useOnline } from '../util/useOnline';
import { CountsBar } from './IoTab';
import { countStates, latestResults, positionText, type PointState } from './ioUtil';
import { flushSoon, loadNames, saveNames, useLoopQueue } from './useLoopQueue';
import { useLiveValues } from '../online/useLive';
import type { LoopLiveEvidence } from '@technician/api-contract';

const MAX_PHOTO = 15 * 1024 * 1024;
const PHOTO_TYPES = /^image\/(jpeg|png|webp)$/;

type Filter = 'all' | 'open' | 'nok';
type Mode = 'one' | 'list';

const RESULT_ICON: Record<PointState, IconName> = { ok: 'check', nok: 'cross', na: 'minus', open: 'clock' };
export const stateKey = (s: PointState) => (s === 'open' ? 'loop.open' : (`loop.${s}` as const));

function StateBadge({ state, pending }: { state: PointState; pending?: boolean }) {
  const { t } = useI18n();
  return (
    <span className={`badge res res-${state}`}>
      <Icon name={RESULT_ICON[state]} /> {t(stateKey(state))}
      {pending && (
        <span className="badge-unsynced">
          {' '}
          · <Icon name="sync" /> {t('loop.unsent')}
        </span>
      )}
    </span>
  );
}

interface PhotoUpload {
  id: string;
  key: string;
  url: string;
  status: 'uploading' | 'done' | 'failed';
}

/** Tablet-first loop-check run view; read-only once completed. */
export function LoopCheckRun() {
  const { t, locale } = useI18n();
  const { machineId = '', checkId = '' } = useParams();
  const check = useLoopCheck(checkId);
  const io = useIoList(check.data?.versionId ?? '');
  const queue = useLoopQueue();
  const user = useUser();
  const qc = useQueryClient();
  const online = useOnline();

  const [names, setNames] = useState(loadNames);
  const [mode, setMode] = useState<Mode>('one');
  const [filter, setFilter] = useState<Filter>('all');
  const [currentKey, setCurrentKey] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [nameError, setNameError] = useState(false);
  const [uploads, setUploads] = useState<PhotoUpload[]>([]);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  /** F9 live: when the live watch started, per point. */
  const [watching, setWatching] = useState<Record<string, string>>({});
  const deviceRef = useRef<HTMLInputElement>(null);

  const c = check.data;
  const points = useMemo(() => new Map((io.data ?? []).map((p) => [p.key, p])), [io.data]);
  const server = useMemo(() => latestResults(c?.results ?? []), [c]);
  const pendingList = c ? queue.pending(c.id) : [];
  const pendingByKey = new Map(pendingList.map((p) => [p.key, p]));
  const stateOf = (k: string): PointState => pendingByKey.get(k)?.input.result ?? server.get(k)?.result ?? 'open';
  const keys = c?.pointKeys ?? [];
  const counts = countStates(keys, stateOf);
  const visible = keys.filter((k) => filter === 'all' || stateOf(k) === filter);

  // Start at the first open point.
  useEffect(() => {
    if (c && currentKey === null) setCurrentKey(c.pointKeys.find((k) => !server.has(k)) ?? c.pointKeys[0] ?? null);
  }, [c, currentKey, server]);

  const complete = useMutation({
    mutationFn: () => api.completeLoopCheck(checkId),
    onSuccess: (done) => {
      qc.setQueryData(qk.loopCheck(done.id), done);
      void qc.invalidateQueries({ queryKey: qk.loopChecks(machineId) });
      void qc.invalidateQueries({ queryKey: qk.logbook });
      void qc.invalidateQueries({ queryKey: qk.documents(machineId) });
      setConfirming(false);
    },
  });

  if (check.isPending) return <Loading />;
  if (check.isError) return <ErrorBox error={check.error} onRetry={() => check.refetch()} />;
  if (!c) return null;
  if (c.status === 'completed') return <CompletedView check={c} points={points} machineId={machineId} justCompleted={complete.isSuccess} />;

  const setName = (field: 'checkedByName' | 'witnessName', v: string) => {
    const next = { ...names, [field]: v };
    setNames(next);
    saveNames(next);
    if (next.checkedByName.trim() && next.witnessName.trim()) setNameError(false);
  };

  const record = (key: string, result: LoopResult) => {
    if (result !== 'na' && (!names.checkedByName.trim() || !names.witnessName.trim())) {
      setNameError(true);
      deviceRef.current?.focus();
      return;
    }
    const note = (notes[key] ?? '').trim();
    // the server checks the stored samples since this time; only sent while online (a late queue flush would be refused)
    const liveSince = online ? watching[key] : undefined;
    queue.enqueue(c.id, key, user?.id ?? '', {
      result,
      ...(note ? { note } : {}),
      ...(liveSince ? { liveSince } : {}),
      checkedByName: names.checkedByName.trim(),
      witnessName: names.witnessName.trim(),
    });
    flushSoon(user?.id, (checks) => {
      for (const [id, ch] of checks) qc.setQueryData(qk.loopCheck(id), ch);
    });
    if (mode === 'one') {
      // Next open point after this one (wrapping), else stay.
      const i = keys.indexOf(key);
      const order = [...keys.slice(i + 1), ...keys.slice(0, i)];
      const next = order.find((k) => stateOf(k) === 'open' && (filter === 'all' || filter === 'open'));
      if (next) setCurrentKey(next);
    }
  };

  const addPhotos = async (key: string, files: FileList | null) => {
    if (!files) return;
    const bad: string[] = [];
    for (const f of files) {
      if (!PHOTO_TYPES.test(f.type) || f.size > MAX_PHOTO) {
        bad.push(f.name || 'photo');
        continue;
      }
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const url = URL.createObjectURL(f);
      setUploads((u) => [...u, { id, key, url, status: 'uploading' }]);
      let ok = false;
      for (let attempt = 0; attempt < 4 && !ok; attempt++) {
        try {
          if (attempt) await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
          await api.uploadLoopPhoto(c.id, key, f, f.name || 'photo.jpg');
          ok = true;
        } catch (e) {
          if ((e as { status?: number }).status && (e as { status: number }).status < 500) break;
        }
      }
      setUploads((u) => u.map((x) => (x.id === id ? { ...x, status: ok ? 'done' : 'failed' } : x)));
      if (ok) void qc.invalidateQueries({ queryKey: qk.loopCheck(c.id) });
    }
    setPhotoError(bad.length ? t('form.photoInvalid', { name: bad.join(', ') }) : null);
  };

  const cur = currentKey ?? visible[0] ?? null;
  const curIndex = cur ? visible.indexOf(cur) : -1;
  const go = (delta: number) => {
    if (!visible.length) return;
    const i = curIndex < 0 ? 0 : (curIndex + delta + visible.length) % visible.length;
    setCurrentKey(visible[i]!);
  };
  const rejected = pendingList.filter((p) => p.rejected);

  return (
    <div className="page-section loop-run">
      <Link to={`/machines/${machineId}/versions/${c.versionId}/io`} className="back-link">
        ← {t('io.title')}
      </Link>
      <div className="page-head">
        <h2>{c.title}</h2>
        <StatusPill check={c} />
      </div>

      <fieldset className="panel loop-names">
        <legend>{t('loop.names')}</legend>
        <div className="form-grid">
          <label className="field">
            <span>{t('loop.checkedBy')}</span>
            <input ref={deviceRef} value={names.checkedByName} onChange={(e) => setName('checkedByName', e.target.value)} autoComplete="name" aria-invalid={nameError && !names.checkedByName.trim()} />
          </label>
          <label className="field">
            <span>{t('loop.witness')}</span>
            <input value={names.witnessName} onChange={(e) => setName('witnessName', e.target.value)} aria-invalid={nameError && !names.witnessName.trim()} />
          </label>
        </div>
        <p className="small muted">{t('loop.namesHint')}</p>
        {nameError && (
          <p className="notice notice-error small" role="alert">
            {t('loop.namesRequired')}
          </p>
        )}
      </fieldset>

      {pendingList.length > 0 && (
        <div className="notice notice-warn loop-unsent" role="status">
          <Icon name="sync" />
          <span>
            {t('loop.unsentCount', { n: pendingList.length })} {!online && t('loop.offlineHint')}
          </span>
          <button
            type="button"
            className="btn btn-small"
            onClick={() => {
              queue.retryAll();
              flushSoon(user?.id, (checks) => {
                for (const [id, ch] of checks) qc.setQueryData(qk.loopCheck(id), ch);
              });
            }}
          >
            {t('loop.sendNow')}
          </button>
          {rejected.length > 0 && (
            <ul className="small loop-rejected">
              {rejected.map((p) => (
                <li key={p.key}>
                  <span className="mono">{points.get(p.key)?.address ?? p.key}</span>: {p.lastError}{' '}
                  <button type="button" className="btn btn-small btn-danger" onClick={() => queue.discard(p.checkId, p.key)}>
                    {t('loop.discard')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <CountsBar counts={counts} />

      <div className="filters loop-toolbar">
        <div className="seg" role="group" aria-label={t('loop.view')}>
          <button type="button" className="seg-btn" aria-pressed={mode === 'one'} onClick={() => setMode('one')}>
            {t('loop.viewOne')}
          </button>
          <button type="button" className="seg-btn" aria-pressed={mode === 'list'} onClick={() => setMode('list')}>
            {t('loop.viewList')}
          </button>
        </div>
        <div className="seg" role="group" aria-label={t('loop.filter')}>
          {(['all', 'open', 'nok'] as const).map((f) => (
            <button key={f} type="button" className="seg-btn" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {t(f === 'all' ? 'lc.filter.all' : f === 'open' ? 'loop.open' : 'loop.nok')} ({f === 'all' ? counts.total : counts[f]})
            </button>
          ))}
        </div>
      </div>

      {io.isError && <ErrorBox error={io.error} />}

      {mode === 'one' ? (
        cur ? (
          <PointCard
            checkId={c.id}
            t={t}
            locale={locale}
            pointKey={cur}
            point={points.get(cur)}
            server={server.get(cur)}
            state={stateOf(cur)}
            pending={pendingByKey.has(cur)}
            note={notes[cur] ?? pendingByKey.get(cur)?.input.note ?? server.get(cur)?.note ?? ''}
            onNote={(v) => setNotes({ ...notes, [cur]: v })}
            onResult={(r) => record(cur, r)}
            onPhotos={(files) => void addPhotos(cur, files)}
            uploads={uploads.filter((u) => u.key === cur)}
            photoError={photoError}
            position={curIndex >= 0 ? t('loop.position', { n: curIndex + 1, total: visible.length }) : ''}
            onPrev={() => go(-1)}
            onNext={() => go(1)}
            machineId={machineId}
            watchSince={watching[cur]}
            onWatch={(on) => setWatching((w) => {
              const n = { ...w };
              if (on) n[cur] = new Date().toISOString();
              else delete n[cur];
              return n;
            })}
          />
        ) : (
          <p className="empty">{t('loop.nothingHere')}</p>
        )
      ) : (
        <ul className="loop-rows">
          {visible.map((k) => {
            const p = points.get(k);
            const s = stateOf(k);
            return (
              <li key={k} className={`loop-row res-row-${s}`}>
                <button
                  type="button"
                  className="loop-row-main"
                  onClick={() => {
                    setCurrentKey(k);
                    setMode('one');
                  }}
                >
                  <span className="mono loop-addr">{p?.address ?? server.get(k)?.address ?? k}</span>
                  <span>{p?.symbol ?? server.get(k)?.symbol ?? t('io.spare')}</span>
                  <StateBadge state={s} pending={pendingByKey.has(k)} />
                </button>
                <ResultButtons t={t} state={s} onResult={(r) => record(k, r)} compact />
              </li>
            );
          })}
          {visible.length === 0 && <li className="empty">{t('loop.nothingHere')}</li>}
        </ul>
      )}

      <div className="panel loop-complete">
        {!confirming ? (
          <button type="button" className="btn btn-big" onClick={() => setConfirming(true)}>
            <Icon name="lock" /> {t('loop.complete')}
          </button>
        ) : (
          <div role="alertdialog" aria-labelledby="loop-confirm-h" aria-describedby="loop-confirm-d">
            <h3 id="loop-confirm-h">{t('loop.completeConfirmTitle')}</h3>
            <p id="loop-confirm-d">
              {counts.open > 0 ? t('loop.completeOpen', { n: counts.open }) : t('loop.completeAllDone')} {t('loop.completeReadOnly')}
            </p>
            {pendingList.length > 0 && (
              <p className="notice notice-warn small">
                <Icon name="sync" /> {t('loop.completeUnsent', { n: pendingList.length })}
              </p>
            )}
            {complete.isError && <ErrorBox error={complete.error} />}
            <div className="row">
              <button type="button" className="btn btn-primary btn-big" disabled={complete.isPending || pendingList.length > 0} onClick={() => complete.mutate()}>
                {t('loop.completeSubmit')}
              </button>
              <button type="button" className="btn btn-big" onClick={() => setConfirming(false)}>
                {t('app.cancel')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function StatusPill({ check }: { check: LoopCheck }) {
  const { t } = useI18n();
  return (
    <span className={`badge ${check.status === 'completed' ? 'status-closed' : 'status-open'}`}>
      <Icon name={check.status === 'completed' ? 'lock' : 'clock'} /> {t(check.status === 'completed' ? 'loop.completed' : 'loop.inProgress')}
    </span>
  );
}

function ResultButtons({ t, state, onResult, compact }: { t: TFunction; state: PointState; onResult: (r: LoopResult) => void; compact?: boolean }) {
  const btn = (r: LoopResult, icon: IconName) => (
    <button type="button" className={`btn res-btn res-btn-${r}${compact ? '' : ' btn-big'}`} aria-pressed={state === r} onClick={() => onResult(r)}>
      <Icon name={icon} /> {t(stateKey(r))}
    </button>
  );
  return (
    <div className={`res-buttons${compact ? ' res-buttons-compact' : ''}`} role="group" aria-label={t('loop.result')}>
      {btn('ok', 'check')}
      {btn('nok', 'cross')}
      {btn('na', 'minus')}
    </div>
  );
}

function ServerPhoto({ id }: { id: string }) {
  const url = useMemo(() => api.loopPhotoUrl(id), [id]);
  return (
    <a className="photo-thumb" href={url} target="_blank" rel="noopener">
      <img src={url} alt="" />
    </a>
  );
}

function PointHistory({ checkId, pointKey, serverAt }: { checkId: string; pointKey: string; serverAt?: string }) {
  const { t, locale } = useI18n();
  const h = useLoopPointHistory(checkId, serverAt ? pointKey : '');
  const qc = useQueryClient();
  // Refetch when a newer server result for this point arrives.
  useEffect(() => {
    if (serverAt) void qc.invalidateQueries({ queryKey: qk.loopPointHistory(checkId, pointKey) });
  }, [serverAt, checkId, pointKey, qc]);
  if (!h.data || h.data.length < 2) return null;
  return (
    <details className="loop-history">
      <summary>{t('loop.history', { n: h.data.length })}</summary>
      <ol className="rev-list">
        {h.data.map((r) => (
          <li key={r.at} className="rev small">
            <StateBadge state={r.result} /> {r.checkedByName} / {r.witnessName} · {formatDateTime(r.at, locale)}
            {r.note && <div>{r.note}</div>}
          </li>
        ))}
      </ol>
    </details>
  );
}

function PointCard(props: {
  checkId: string;
  t: TFunction;
  locale: string;
  pointKey: string;
  point?: IoPoint;
  server?: LoopPointResult;
  state: PointState;
  pending: boolean;
  note: string;
  onNote: (v: string) => void;
  onResult: (r: LoopResult) => void;
  onPhotos: (f: FileList | null) => void;
  uploads: PhotoUpload[];
  photoError: string | null;
  position: string;
  onPrev: () => void;
  onNext: () => void;
  machineId: string;
  watchSince?: string;
  onWatch: (on: boolean) => void;
}) {
  const { t, locale, point: p, server: s } = props;
  const noteId = `note-${props.pointKey}`;
  return (
    <article className="panel loop-card" aria-label={p?.address ?? props.pointKey}>
      <div className="loop-card-nav">
        <button type="button" className="btn" onClick={props.onPrev} aria-label={t('loop.prev')}>
          ‹ {t('loop.prev')}
        </button>
        <span className="small muted">{props.position}</span>
        <button type="button" className="btn" onClick={props.onNext} aria-label={t('loop.next')}>
          {t('loop.next')} ›
        </button>
      </div>
      <header className="loop-card-head">
        <p className="loop-card-addr mono">{p?.address ?? s?.address ?? props.pointKey}</p>
        <p className="loop-card-symbol">{p?.symbol ?? s?.symbol ?? <span className="muted">{t('io.spare')}</span>}</p>
        {p?.comment && <p>{p.comment}</p>}
        <p className="small muted">
          {p && [positionText(p), p.moduleName, `${t('io.col.channel')} ${p.channel}`, t(`io.dir.${p.direction}`), t(`io.sig.${p.signal}`)].filter(Boolean).join(' · ')}
        </p>
        <StateBadge state={props.state} pending={props.pending} />
        {s && (
          <p className="small muted">
            {t('loop.lastBy', { by: s.checkedByName, witness: s.witnessName, at: formatDateTime(s.at, locale) })}
          </p>
        )}
      </header>
      <PointHistory checkId={props.checkId} pointKey={props.pointKey} serverAt={s?.at} />
      {s?.liveEvidence && <p className="small live-evidence">{t('loop.live.recorded', { text: liveSummary(t, s.liveEvidence) })}</p>}
      {p?.direction === 'input' && p.symbol && !p.safety && (
        <LiveWatch t={t} machineId={props.machineId} tagKey={`tag:${p.symbol}`} since={props.watchSince} onWatch={props.onWatch} />
      )}
      <ResultButtons t={t} state={props.state} onResult={props.onResult} />
      <label className="field" htmlFor={noteId}>
        <span>{t('loop.note')}</span>
        <textarea id={noteId} rows={2} value={props.note} onChange={(e) => props.onNote(e.target.value)} />
      </label>
      <p className="small muted">{t('loop.noteHint')}</p>
      <div className="photo-row">
        {(s?.photos ?? []).map((id) => (
          <ServerPhoto key={id} id={id} />
        ))}
        {props.uploads
          .filter((u) => u.status !== 'done')
          .map((u) => (
            <div key={u.id} className={`photo-thumb${u.status === 'uploading' ? ' photo-waiting' : ''}`}>
              <img src={u.url} alt="" />
              <span className="badge">{u.status === 'uploading' ? t('loop.photoUploading') : t('loop.photoFailed')}</span>
            </div>
          ))}
        <label className="btn photo-add">
          <Icon name="camera" /> {t('form.takePhoto')}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            multiple
            className="visually-hidden"
            onChange={(ev) => {
              props.onPhotos(ev.target.files);
              ev.target.value = '';
            }}
          />
        </label>
      </div>
      {props.photoError && <p className="notice notice-warn small">{props.photoError}</p>}
    </article>
  );
}

export function liveSummary(t: TFunction, e: LoopLiveEvidence): string {
  if (!e.changes) return t('loop.live.none');
  return t('loop.live.changed', { from: String(e.from), to: String(e.to), n: e.changes });
}

/**
 * F9 live input check: the field person actuates the sensor while this is open; the tablet shows the gateway's value
 * and counts the changes it sees. The record itself is made by the server from the stored samples.
 */
function LiveWatch({ t, machineId, tagKey, since, onWatch }: { t: TFunction; machineId: string; tagKey: string; since?: string; onWatch: (on: boolean) => void }) {
  const keys = useMemo(() => [tagKey], [tagKey]);
  const live = useLiveValues(machineId, keys, !!since);
  const cell = live.values.get(tagKey);
  const seen = useRef<{ key: string; values: string[] }>({ key: '', values: [] });
  if (seen.current.key !== `${tagKey}|${since}`) seen.current = { key: `${tagKey}|${since}`, values: [] };
  if (cell && cell.quality.startsWith('Good')) {
    const v = JSON.stringify(cell.value);
    const vs = seen.current.values;
    if (vs[vs.length - 1] !== v) vs.push(v);
  }
  const changes = Math.max(0, seen.current.values.length - 1);
  if (!since) {
    return (
      <div className="live-watch">
        <button type="button" className="btn" onClick={() => onWatch(true)}>
          <Icon name="sync" /> {t('loop.live.start')}
        </button>
        <span className="small muted">{t('loop.live.hint')}</span>
      </div>
    );
  }
  const connected = live.status?.state === 'connected';
  return (
    <div className={`live-watch live-watch-on${changes ? ' live-watch-changed' : ''}`} role="status" aria-live="polite">
      <span className="mono live-watch-value">{cell ? String(cell.value) : '…'}</span>
      <span>{!connected ? t('loop.live.noGateway') : changes ? t('loop.live.seen', { n: changes }) : t('loop.live.waiting')}</span>
      <button type="button" className="btn btn-small" onClick={() => onWatch(false)}>
        {t('loop.live.stop')}
      </button>
    </div>
  );
}

function CompletedView({ check: c, points, machineId, justCompleted }: { check: LoopCheck; points: Map<string, IoPoint>; machineId: string; justCompleted: boolean }) {
  const { t, locale } = useI18n();
  const latest = latestResults(c.results);
  const csv = () => downloadUrl(api.loopProtocolCsvUrl(c.id), isMock ? `loop-check-${c.id}.csv` : undefined);
  const xlsx = api.loopProtocolXlsxUrl(c.id);
  return (
    <div className="page-section loop-run">
      <Link to={`/machines/${machineId}/versions/${c.versionId}/io`} className="back-link">
        ← {t('io.title')}
      </Link>
      <div className="page-head">
        <h2>{c.title}</h2>
        <StatusPill check={c} />
      </div>
      {justCompleted && (
        <p className="notice notice-ok" role="status">
          <Icon name="check" /> {t('loop.completedNotice')}
        </p>
      )}
      <p className="small muted">
        {c.createdByName} · {formatDateTime(c.createdAt, locale)} · {t('loop.completedAt')} {formatDateTime(c.completedAt, locale)}
      </p>
      <div className="row">
        {c.protocolDocumentId && (
          <DocLink url={() => api.documentFileUrl(c.protocolDocumentId!)} className="btn">
            <Icon name="doc" /> {t('loop.protocol')}
          </DocLink>
        )}
        {c.logbookEntryId && (
          <Link to={`/machines/${machineId}/logbook/${c.logbookEntryId}`} className="btn">
            <Icon name="book" /> {t('loop.logEntry')}
          </Link>
        )}
        {xlsx && (
          <button type="button" className="btn" onClick={() => downloadUrl(xlsx)}>
            <Icon name="download" /> {t('loop.xlsx')}
          </button>
        )}
        <button type="button" className="btn" onClick={csv}>
          <Icon name="download" /> {t('loop.csv')}
        </button>
      </div>
      <CountsBar counts={c.counts} />
      <div className="table-wrap">
        <table className="table table-cards">
          <thead>
            <tr>
              <th scope="col">{t('io.col.address')}</th>
              <th scope="col">{t('io.col.symbol')}</th>
              <th scope="col">{t('loop.result')}</th>
              <th scope="col">{t('loop.note')}</th>
              <th scope="col">{t('loop.names')}</th>
            </tr>
          </thead>
          <tbody>
            {c.pointKeys.map((k) => {
              const r = latest.get(k);
              const p = points.get(k);
              return (
                <tr key={k}>
                  <td data-label={t('io.col.address')} className="mono">
                    {r?.address ?? p?.address ?? k}
                  </td>
                  <td data-label={t('io.col.symbol')}>{r?.symbol ?? p?.symbol ?? ''}</td>
                  <td data-label={t('loop.result')}>
                    <StateBadge state={r?.result ?? 'open'} />
                    {r && r.photos.length > 0 && <span className="small muted"> · {t('loop.photos', { n: r.photos.length })}</span>}
                  </td>
                  <td data-label={t('loop.note')}>{r?.note ?? ''}</td>
                  <td data-label={t('loop.names')} className="small">
                    {r && (
                      <>
                        {r.checkedByName} / {r.witnessName}
                        <div className="muted">{formatDateTime(r.at, locale)}</div>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
