import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import { qk, useIoList, useLoopCheck } from '../api/hooks';
import { useI18n } from '../i18n';
import { today } from '../util/download';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { groupTitle } from './IoTab';
import { groupIo, recheckKeys, selectableKeys } from './ioUtil';

/** Start a loop check: title and points (safety points never selectable). */
export function LoopCheckStart() {
  const { t } = useI18n();
  const { machineId = '', versionId = '' } = useParams();
  const [params] = useSearchParams();
  const recheckOf = params.get('recheckOf') ?? '';
  const io = useIoList(versionId);
  const prev = useLoopCheck(recheckOf);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [selected, setSelected] = useState<Set<string> | null>(null);

  const groups = useMemo(() => (io.data ? groupIo(io.data) : []), [io.data]);
  const allKeys = useMemo(() => (io.data ? selectableKeys(io.data) : []), [io.data]);

  // Initial selection: all non-safety points, or the nok/open points of the check being redone.
  useEffect(() => {
    if (selected || !io.data) return;
    if (recheckOf) {
      if (!prev.data) return;
      setSelected(new Set(recheckKeys(prev.data, io.data)));
      setTitle(t('loop.recheckTitle', { title: prev.data.title }));
    } else {
      setSelected(new Set(allKeys));
      setTitle(t('loop.defaultTitle', { date: today() }));
    }
  }, [io.data, prev.data, recheckOf, selected, allKeys, t]);

  const create = useMutation({
    mutationFn: () => api.createLoopCheck(machineId, { versionId, title: title.trim(), pointKeys: [...selected!], ...(recheckOf ? { recheckOf } : {}) }),
    onSuccess: (c) => {
      qc.setQueryData(qk.loopCheck(c.id), c);
      void qc.invalidateQueries({ queryKey: qk.loopChecks(machineId) });
      navigate(`/machines/${machineId}/versions/${versionId}/io/loop/${c.id}`, { replace: true });
    },
  });

  if (io.isPending || (recheckOf && prev.isPending)) return <Loading />;
  if (io.isError) return <ErrorBox error={io.error} />;
  if (prev.isError) return <ErrorBox error={prev.error} />;
  if (!selected) return <Loading />;

  const toggle = (keys: string[], on: boolean) => {
    const next = new Set(selected);
    for (const k of keys) {
      if (on) next.add(k);
      else next.delete(k);
    }
    setSelected(next);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (selected.size > 0 && title.trim()) create.mutate();
  };

  return (
    <form className="page-section loop-start" onSubmit={submit}>
      <Link to={`/machines/${machineId}/versions/${versionId}/io`} className="back-link">
        ← {t('io.title')}
      </Link>
      <h2>{recheckOf ? t('loop.recheck') : t('loop.start')}</h2>
      {recheckOf && prev.data && <p className="notice notice-info small">{t('loop.recheckHint', { title: prev.data.title, n: selected.size })}</p>}
      <label className="field">
        <span>{t('loop.titleField')}</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} />
      </label>
      <div className="row loop-select-bar">
        <span className="small" role="status">
          {t('loop.selected', { n: selected.size, total: allKeys.length })}
        </span>
        <button type="button" className="btn btn-small" onClick={() => setSelected(new Set(allKeys))}>
          {t('loop.selectAll')}
        </button>
        <button type="button" className="btn btn-small" onClick={() => setSelected(new Set())}>
          {t('loop.selectNone')}
        </button>
      </div>
      <p className="notice notice-safety small">
        <Icon name="shield" /> {t('loop.safetyExcluded')}
      </p>
      {groups.map((g) => {
        const keys = g.points.filter((p) => !p.safety).map((p) => p.key);
        const on = keys.filter((k) => selected.has(k)).length;
        return (
          <fieldset key={g.id} className="panel loop-module">
            <legend className="loop-module-head">
              {keys.length > 0 ? (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={on === keys.length}
                    ref={(el) => {
                      if (el) el.indeterminate = on > 0 && on < keys.length;
                    }}
                    onChange={(e) => toggle(keys, e.target.checked)}
                  />
                  <strong>{groupTitle(t, g)}</strong> <span className="small muted">({on}/{keys.length})</span>
                </label>
              ) : (
                <span className="check">
                  <Icon name="shield" /> <strong>{groupTitle(t, g)}</strong>
                </span>
              )}
            </legend>
            <ul className="loop-points">
              {g.points.map((p) => (
                <li key={p.key}>
                  <label className={`check${p.safety ? ' is-disabled' : ''}`}>
                    <input type="checkbox" disabled={p.safety} checked={!p.safety && selected.has(p.key)} onChange={(e) => toggle([p.key], e.target.checked)} />
                    <span className="mono">{p.address}</span> <span>{p.symbol ?? <span className="muted">{t('io.spare')}</span>}</span>
                    {p.safety && (
                      <span className="badge badge-safety">
                        <Icon name="shield" /> {t('loop.safetyPoint')}
                      </span>
                    )}
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        );
      })}
      {create.isError && <ErrorBox error={create.error} />}
      <div className="row loop-start-foot">
        <button className="btn btn-primary btn-big" disabled={create.isPending || selected.size === 0 || !title.trim()}>
          {t('loop.startSubmit', { n: selected.size })}
        </button>
        <Link to={`/machines/${machineId}/versions/${versionId}/io`} className="btn btn-big">
          {t('app.cancel')}
        </Link>
      </div>
    </form>
  );
}
