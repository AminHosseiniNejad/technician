import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { AlarmDataset, AlarmFileKind, MachineState, StateConfig, StateSuggestion } from '@technician/api-contract';
import { api } from '../api/client';
import { qk, useStateSuggestions, useVersions } from '../api/hooks';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n, type MessageKey } from '../i18n';
import { formatDateTime } from '../util/format';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { MACHINE_STATES } from './alarmUtil';
import { stateName } from './CategoryUi';

const KINDS: AlarmFileKind[] = ['alarm-log', 'hmi-alarms', 'tag-log', 'stops'];
const kindName = (k: AlarmFileKind) => `alarm.kind.${k}` as MessageKey;
const kindHelp = (k: AlarmFileKind) => `alarm.kind.${k}.help` as MessageKey;
const stripQuotes = (s: string) => s.replace(/^"(.*)"$/, '$1');

export function NewDatasetForm({ machineId, onDone }: { machineId: string; onDone: (d?: AlarmDataset) => void }) {
  const { t, locale } = useI18n();
  const versions = useVersions(machineId);
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [versionId, setVersionId] = useState('');
  const [timezone, setTimezone] = useState('Europe/Stockholm');
  const create = useMutation({
    mutationFn: () => api.createAlarmDataset(machineId, { name: name.trim(), versionId: versionId || versions.data?.[0]?.id || '', timezone: timezone.trim() || 'Europe/Stockholm' }),
    onSuccess: (d) => {
      void qc.invalidateQueries({ queryKey: qk.alarmDatasets(machineId) });
      onDone(d);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate();
  };
  return (
    <form className="panel form" onSubmit={submit}>
      <h3>{t('alarm.newDataset')}</h3>
      <div className="form-grid">
        <label className="field">
          <span>{t('alarm.name')}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} required placeholder={t('alarm.namePh')} />
        </label>
        <label className="field">
          <span>{t('alarm.programVersion')}</span>
          <select value={versionId || versions.data?.[0]?.id || ''} onChange={(e) => setVersionId(e.target.value)} required>
            {versions.data?.map((v) => (
              <option key={v.id} value={v.id}>
                #{v.seq} {v.label ?? ''} ({formatDateTime(v.createdAt, locale)})
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('alarm.timezone')}</span>
          <input value={timezone} onChange={(e) => setTimezone(e.target.value)} list="tz-list" />
          <datalist id="tz-list">
            {['Europe/Stockholm', 'Europe/Helsinki', 'Europe/Oslo', 'Europe/Copenhagen', 'Europe/Berlin', 'UTC'].map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
          <small className="muted">{t('alarm.timezoneHelp')}</small>
        </label>
      </div>
      {create.isError && <ErrorBox error={create.error} />}
      <div className="row wrap">
        <button type="submit" className="btn btn-primary" disabled={create.isPending || !name.trim()}>
          {t('alarm.create')}
        </button>
        <button type="button" className="btn" onClick={() => onDone()}>
          {t('app.cancel')}
        </button>
      </div>
    </form>
  );
}

/** Files, state wizard. Admins edit; everyone else sees what was imported and confirmed. */
export function DatasetSetup({ dataset }: { dataset: AlarmDataset }) {
  return (
    <div className="dataset-setup">
      <FilesSection dataset={dataset} />
      <StateWizard dataset={dataset} />
    </div>
  );
}

function FilesSection({ dataset }: { dataset: AlarmDataset }) {
  const { t, locale } = useI18n();
  const isAdmin = useIsAdmin();
  const qc = useQueryClient();
  const [kind, setKind] = useState<AlarmFileKind>('alarm-log');
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const refresh = () => void qc.invalidateQueries({ queryKey: qk.alarmDataset(dataset.id) });
  const upload = useMutation({
    mutationFn: () => api.uploadAlarmFile(dataset.id, file!, kind, setProgress),
    onSuccess: () => {
      setFile(null);
      setInputKey((k) => k + 1);
      refresh();
    },
    onSettled: () => setProgress(null),
  });
  const remove = useMutation({ mutationFn: (fileId: string) => api.deleteAlarmFile(dataset.id, fileId), onSuccess: refresh });

  return (
    <section className="panel" aria-labelledby="files-title">
      <h3 id="files-title">{t('alarm.files')}</h3>
      {dataset.files.length === 0 ? (
        <p className="muted">{t('alarm.noFiles')}</p>
      ) : (
        <ul className="alarm-files">
          {dataset.files.map((f) => (
            <li key={f.id} className="alarm-file">
              <div className="alarm-file-head">
                <span className="badge">{t(kindName(f.kind))}</span>
                <strong className="mono">{f.fileName}</strong>
                {isAdmin && (
                  <button
                    type="button"
                    className="btn btn-small btn-ghost"
                    disabled={remove.isPending}
                    onClick={() => window.confirm(t('alarm.deleteConfirm', { name: f.fileName })) && remove.mutate(f.id)}
                  >
                    <Icon name="cross" /> {t('alarm.deleteFile')}
                  </button>
                )}
              </div>
              <p className="small muted">
                {t('alarm.fileMeta', { format: f.format, rows: f.rows })}
                {f.firstAt && ` · ${formatDateTime(f.firstAt, locale)} – ${formatDateTime(f.lastAt, locale)}`}
              </p>
              {f.warnings.length > 0 && (
                <div className="notice notice-warn small">
                  <Icon name="warn" />
                  <div>
                    <strong>{t('alarm.warnings', { n: f.warnings.length })}</strong>
                    <ul>
                      {f.warnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {remove.isError && <ErrorBox error={remove.error} />}
      {isAdmin && (
        <form
          className="alarm-upload"
          onSubmit={(e) => {
            e.preventDefault();
            if (file) upload.mutate();
          }}
        >
          <h4>{t('alarm.upload')}</h4>
          <div className="form-grid">
            <label className="field">
              <span>{t('alarm.fileKind')}</span>
              <select value={kind} onChange={(e) => setKind(e.target.value as AlarmFileKind)}>
                {KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t(kindName(k))}
                  </option>
                ))}
              </select>
              <small className="muted">{t(kindHelp(kind))}</small>
            </label>
            <label className="field">
              <span>{t('alarm.file')}</span>
              <input key={inputKey} type="file" accept=".csv,.txt,.tsv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </label>
          </div>
          {progress !== null && (
            <div className="progress" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
              <div style={{ width: `${Math.round(progress * 100)}%` }} />
              <span>{Math.round(progress * 100)} %</span>
            </div>
          )}
          {upload.isError && <ErrorBox error={upload.error} />}
          <button type="submit" className="btn" disabled={!file || upload.isPending}>
            <Icon name="upload" /> {t('alarm.uploadBtn')}
          </button>
        </form>
      )}
    </section>
  );
}

interface MapRow {
  value: string;
  state: MachineState;
}

function StateWizard({ dataset }: { dataset: AlarmDataset }) {
  const { t, locale } = useI18n();
  const isAdmin = useIsAdmin();
  const qc = useQueryClient();
  const sugg = useStateSuggestions(dataset.id, isAdmin);
  const s = dataset.states;
  const [runTag, setRunTag] = useState(s.runTag ?? '');
  const [modeTag, setModeTag] = useState(s.modeTag ?? '');
  const [rows, setRows] = useState<MapRow[]>(() =>
    s.modeMap && Object.keys(s.modeMap).length
      ? Object.entries(s.modeMap).map(([value, state]) => ({ value, state }))
      : [
          { value: '1', state: 'production' },
          { value: '0', state: 'setup' },
        ],
  );
  const [operatorKeys, setOperatorKeys] = useState<string[]>(s.operatorKeys ?? []);
  const [minStop, setMinStop] = useState(String(s.minStopSeconds ?? 60));
  const [saved, setSaved] = useState(false);

  const save = useMutation({
    mutationFn: () => {
      const cfg: StateConfig = { ...s, minStopSeconds: Math.max(0, Number(minStop) || 0), operatorKeys };
      cfg.runTag = runTag.trim() || undefined;
      cfg.modeTag = modeTag.trim() || undefined;
      cfg.modeMap = modeTag.trim() ? Object.fromEntries(rows.filter((r) => r.value.trim()).map((r) => [r.value.trim(), r.state])) : undefined;
      delete cfg.confirmedAt;
      delete cfg.confirmedBy;
      return api.putStates(dataset.id, cfg);
    },
    onSuccess: (d) => {
      qc.setQueryData(qk.alarmDataset(dataset.id), d);
      setSaved(true);
    },
  });

  if (!isAdmin) {
    return (
      <section className="panel">
        <h3>{t('wiz.title')}</h3>
        <dl className="kv">
          <dt>{t('wiz.runTag')}</dt>
          <dd className="mono">{s.runTag ?? '–'}</dd>
          <dt>{t('wiz.modeTag')}</dt>
          <dd className="mono">{s.modeTag ? `${s.modeTag} (${Object.entries(s.modeMap ?? {}).map(([v, st]) => `${v} = ${t(stateName(st))}`).join(', ')})` : '–'}</dd>
          <dt>{t('wiz.operatorKeys')}</dt>
          <dd className="mono">{s.operatorKeys?.join(', ') || '–'}</dd>
          <dt>{t('wiz.minStop')}</dt>
          <dd>{s.minStopSeconds ?? 60} s</dd>
        </dl>
        <p className="small muted">{s.confirmedAt ? t('wiz.confirmedBy', { name: s.confirmedBy ?? '', at: formatDateTime(s.confirmedAt, locale) }) : t('wiz.notConfirmed')}</p>
      </section>
    );
  }

  const byRole = (r: StateSuggestion['role']) => sugg.data?.filter((x) => x.role === r) ?? [];
  const SuggestionText = ({ x }: { x: StateSuggestion }) => (
    <span className="wiz-sugg">
      <span className="mono">{x.label}</span>
      {x.comment && <span className="muted"> – {x.comment}</span>}
      <small className="muted wiz-reason">{x.reason}</small>
    </span>
  );

  return (
    <form
      className="panel form state-wizard"
      onSubmit={(e) => {
        e.preventDefault();
        setSaved(false);
        save.mutate();
      }}
    >
      <h3>{t('wiz.title')}</h3>
      <p className="small muted">{t('wiz.intro')}</p>
      {sugg.isPending && <Loading />}
      {sugg.isError && <ErrorBox error={sugg.error} />}

      <fieldset className="field wiz-step">
        <legend>1. {t('wiz.runTag')}</legend>
        <small className="muted">{t('wiz.runHelp')}</small>
        {byRole('run').map((x) => (
          <label key={x.key} className="check wiz-option">
            <input type="radio" name="run" checked={runTag === stripQuotes(x.label)} onChange={() => setRunTag(stripQuotes(x.label))} />
            <SuggestionText x={x} />
          </label>
        ))}
        <label className="field field-inline">
          <span>{t('wiz.tagName')}</span>
          <input value={runTag} onChange={(e) => setRunTag(e.target.value)} className="mono" />
        </label>
      </fieldset>

      <fieldset className="field wiz-step">
        <legend>2. {t('wiz.modeTag')}</legend>
        <small className="muted">{t('wiz.modeHelp')}</small>
        <label className="check wiz-option">
          <input type="radio" name="mode" checked={!modeTag} onChange={() => setModeTag('')} />
          <span>{t('wiz.noMode')}</span>
        </label>
        {byRole('mode').map((x) => (
          <label key={x.key} className="check wiz-option">
            <input type="radio" name="mode" checked={modeTag === stripQuotes(x.label)} onChange={() => setModeTag(stripQuotes(x.label))} />
            <SuggestionText x={x} />
          </label>
        ))}
        <label className="field field-inline">
          <span>{t('wiz.tagName')}</span>
          <input value={modeTag} onChange={(e) => setModeTag(e.target.value)} className="mono" />
        </label>
        {modeTag.trim() && (
          <table className="table wiz-map">
            <thead>
              <tr>
                <th>{t('wiz.value')}</th>
                <th>{t('wiz.state')}</th>
                <th>
                  <span className="visually-hidden">{t('wiz.removeRow')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td>
                    <input
                      className="mono input-minutes"
                      value={r.value}
                      aria-label={t('wiz.value')}
                      onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
                    />
                  </td>
                  <td>
                    <select value={r.state} aria-label={t('wiz.state')} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, state: e.target.value as MachineState } : x)))}>
                      {MACHINE_STATES.map((st) => (
                        <option key={st} value={st}>
                          {t(stateName(st))}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <button type="button" className="btn-icon" aria-label={t('wiz.removeRow')} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                      <Icon name="minus" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {modeTag.trim() && (
          <button type="button" className="btn btn-small" onClick={() => setRows([...rows, { value: '', state: 'production' }])}>
            <Icon name="plus" /> {t('wiz.addRow')}
          </button>
        )}
      </fieldset>

      <fieldset className="field wiz-step">
        <legend>3. {t('wiz.operatorKeys')}</legend>
        <small className="muted">{t('wiz.operatorHelp')}</small>
        {byRole('operator').map((x) => (
          <label key={x.key} className="check wiz-option">
            <input
              type="checkbox"
              checked={operatorKeys.includes(x.key)}
              onChange={(e) => setOperatorKeys(e.target.checked ? [...operatorKeys, x.key] : operatorKeys.filter((k) => k !== x.key))}
            />
            <SuggestionText x={x} />
          </label>
        ))}
        {operatorKeys
          .filter((k) => !byRole('operator').some((x) => x.key === k))
          .map((k) => (
            <label key={k} className="check wiz-option">
              <input type="checkbox" checked onChange={() => setOperatorKeys(operatorKeys.filter((x) => x !== k))} />
              <span className="mono">{k}</span>
            </label>
          ))}
      </fieldset>

      <label className="field wiz-step">
        <span>4. {t('wiz.minStop')}</span>
        <input type="number" min={0} step={1} inputMode="numeric" value={minStop} onChange={(e) => setMinStop(e.target.value)} className="input-minutes" />
        <small className="muted">{t('wiz.minStopHelp')}</small>
      </label>

      {save.isError && <ErrorBox error={save.error} />}
      {saved && !save.isPending && (
        <p className="notice notice-ok small">
          <Icon name="check" /> {t('wiz.saved')}
        </p>
      )}
      <p className="small muted">{s.confirmedAt ? t('wiz.confirmedBy', { name: s.confirmedBy ?? '', at: formatDateTime(s.confirmedAt, locale) }) : t('wiz.notConfirmed')}</p>
      <button type="submit" className="btn btn-primary" disabled={save.isPending || (!runTag.trim() && !dataset.files.some((f) => f.kind === 'stops'))}>
        <Icon name="check" /> {t('wiz.confirm')}
      </button>
    </form>
  );
}
