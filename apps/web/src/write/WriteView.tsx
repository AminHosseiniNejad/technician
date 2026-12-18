/**
 * v0.12 "Write values" (Online tab): the exclusive write service.
 * Everyone sees why they can or cannot write. Users with a write right request a change of an allow-listed value
 * (current value, new value, reason) with password + passkey; a second person approves or rejects, again with
 * password + passkey; the gateway's writer writes it and reports the value before and after. Admins switch writing
 * on (PLC enable bit) and keep the allow-list with its limits.
 */
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { WriteAllowEntry, WriteOverview, WriteRequest, WriteStatus, WriteValue } from '@technician/api-contract';
import { api } from '../api/client';
import { useIsAdmin, useUser } from '../auth/AuthContext';
import { useI18n, type MessageKey } from '../i18n';
import { Modal } from '../machines/BulkDialogs';
import { formatLive, isGood } from '../online/liveValues';
import { useLiveValues } from '../online/useLive';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { StepUpDialog } from './StepUpDialog';

const STATUS: Record<WriteStatus, MessageKey> = {
  pending: 'write.status.pending',
  approved: 'write.status.approved',
  sent: 'write.status.sent',
  done: 'write.status.done',
  failed: 'write.status.failed',
  rejected: 'write.status.rejected',
  expired: 'write.status.expired',
  cancelled: 'write.status.cancelled',
};
const show = (v: WriteValue | null | undefined) => (v === null || v === undefined ? '—' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v));
const isBool = (e: { datatype: string }) => e.datatype.trim().toLowerCase() === 'bool';

type Step =
  | { kind: 'request'; entry: WriteAllowEntry; value: WriteValue; reason: string; current: WriteValue | undefined }
  | { kind: 'decide'; req: WriteRequest; approve: boolean }
  | { kind: 'enable'; enableKey: string }
  | { kind: 'allow'; input: AllowForm };

interface AllowForm {
  key: string;
  label: string;
  min: string;
  max: string;
  maxStep: string;
  remoteAllowed: boolean;
}

export function WriteView({ machineId }: { machineId: string }) {
  const { t, locale } = useI18n();
  const user = useUser();
  const isAdmin = useIsAdmin();
  const qc = useQueryClient();
  const overview = useQuery({ queryKey: ['write', machineId], queryFn: () => api.getWrite(machineId), refetchInterval: 5000 });
  const requests = useQuery({ queryKey: ['write', machineId, 'requests'], queryFn: () => api.listWriteRequests(machineId), refetchInterval: 3000 });
  const o = overview.data;
  const liveKeys = o ? [...(o.enableKey ? [o.enableKey] : []), ...o.allow.map((a) => a.key)] : [];
  const live = useLiveValues(machineId, liveKeys, !!o?.enabled);
  const [step, setStep] = useState<Step | null>(null);
  const [asking, setAsking] = useState<WriteAllowEntry | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['write', machineId] });
  const cancel = useMutation({ mutationFn: (id: string) => api.cancelWrite(id), onSuccess: refresh });
  const switchOff = useMutation({ mutationFn: () => api.setWrite(machineId, { enabled: false }), onSuccess: refresh });
  const removeEntry = useMutation({ mutationFn: (id: string) => api.removeWriteAllow(machineId, id), onSuccess: refresh });
  const date = (s?: string) => (s ? new Date(s).toLocaleString(locale === 'sv' ? 'sv-SE' : 'en-GB') : '');

  if (overview.isPending) return <Loading />;
  if (overview.isError) return <ErrorBox error={overview.error} onRetry={() => overview.refetch()} />;
  if (!o) return null;

  const currentOf = (key: string): WriteValue | undefined => {
    const c = live.values.get(key);
    return c && isGood(c.quality) && (typeof c.value === 'number' || typeof c.value === 'boolean') ? c.value : undefined;
  };
  const canAsk = (e: WriteAllowEntry) => o.me.blockers.length === 0 && (o.me.origin === 'plant' || e.remoteAllowed);
  const list = requests.data ?? [];
  const open = list.filter((r) => r.status === 'pending' || r.status === 'approved' || r.status === 'sent');
  const history = list.filter((r) => !open.includes(r));

  return (
    <div className="write-view">
      <p className="notice notice-warn" role="note">
        <Icon name="lock" /> <span>{t('write.intro')}</span>
      </p>

      <section className="panel">
        <h3>{t('write.state.title')}</h3>
        <dl className="kv">
          <dt>{t('write.state.machine')}</dt>
          <dd>{o.enabled ? t('write.state.on') : t('write.state.off')}</dd>
          <dt>{t('write.state.enableBit')}</dt>
          <dd>
            {o.enableKey ? <span className="mono">{o.enableKey}</span> : '—'}{' '}
            {o.enableKey && <span className={`badge ${o.enableValue ? 'badge-ok' : 'badge-warn'}`}>{o.enableValue === undefined ? t('write.state.unknown') : o.enableValue ? t('write.state.allowed') : t('write.state.notAllowed')}</span>}
          </dd>
          <dt>{t('write.state.gateway')}</dt>
          <dd>{o.gatewayReady ? t('write.state.ready') : t('write.state.notReady')}</dd>
          <dt>{t('write.state.you')}</dt>
          <dd>
            {t(`write.level.${o.me.level}` as MessageKey)} · {t(o.me.origin === 'plant' ? 'write.origin.plant' : 'write.origin.remote')} · {t('write.state.keys', { n: o.me.passkeys })}
          </dd>
        </dl>
        {o.me.blockers.length > 0 && (
          <div className="notice notice-info" role="status">
            <p>{t('write.blocked')}</p>
            <ul>
              {o.me.blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="panel">
        <h3>{t('write.allow.title')}</h3>
        {o.allow.length === 0 ? (
          <p className="muted">{t('write.allow.none')}</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('write.col.value')}</th>
                  <th>{t('write.col.type')}</th>
                  <th>{t('write.col.limits')}</th>
                  <th>{t('write.col.remote')}</th>
                  <th>{t('write.col.current')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {o.allow.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <strong>{e.label}</strong>
                      <div className="mono small muted">{e.key}</div>
                    </td>
                    <td className="mono">{e.datatype}</td>
                    <td className="mono">
                      {isBool(e) ? 'TRUE / FALSE' : `${e.min ?? '—'} … ${e.max ?? '—'}`}
                      {e.maxStep !== undefined && <div className="small muted">{t('write.col.step', { n: e.maxStep })}</div>}
                    </td>
                    <td>{e.remoteAllowed ? t('write.yes') : t('write.no')}</td>
                    <td className="mono">{formatLive(live.values.get(e.key)?.value)}</td>
                    <td className="row-actions">
                      <button type="button" className="btn" disabled={!canAsk(e)} onClick={() => setAsking(e)}>
                        {t('write.request')}
                      </button>
                      {isAdmin && (
                        <button type="button" className="btn btn-ghost" disabled={removeEntry.isPending} onClick={() => removeEntry.mutate(e.id)} aria-label={t('write.allow.remove', { name: e.label })}>
                          <Icon name="close" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {removeEntry.isError && <ErrorBox error={removeEntry.error} />}
      </section>

      <section className="panel">
        <h3>{t('write.open.title')}</h3>
        {requests.isError && <ErrorBox error={requests.error} onRetry={() => requests.refetch()} />}
        {open.length === 0 ? <p className="muted">{t('write.open.none')}</p> : <RequestTable rows={open} date={date} actions={(r) => {
          const mine = r.requestedById === user?.id;
          if (r.status !== 'pending') return <span className="muted small">{t('write.open.inFlight')}</span>;
          return (
            <>
              {!mine && o.me.level !== 'none' && (
                <>
                  <button type="button" className="btn btn-primary" onClick={() => setStep({ kind: 'decide', req: r, approve: true })}>
                    {t('write.approve')}
                  </button>
                  <button type="button" className="btn" onClick={() => setStep({ kind: 'decide', req: r, approve: false })}>
                    {t('write.reject')}
                  </button>
                </>
              )}
              {mine && <span className="muted small">{t('write.open.waitSecond')}</span>}
              {(mine || isAdmin) && (
                <button type="button" className="btn btn-ghost" disabled={cancel.isPending} onClick={() => cancel.mutate(r.id)}>
                  {t('write.withdraw')}
                </button>
              )}
            </>
          );
        }} />}
        {cancel.isError && <ErrorBox error={cancel.error} />}
      </section>

      {history.length > 0 && (
        <section className="panel">
          <h3>{t('write.history.title')}</h3>
          <RequestTable rows={history} date={date} />
        </section>
      )}

      {isAdmin && (
        <AdminWriteSetup
          o={o}
          onEnable={(enableKey) => setStep({ kind: 'enable', enableKey })}
          onSwitchOff={() => switchOff.mutate()}
          switchingOff={switchOff.isPending}
          onAllow={(input) => setStep({ kind: 'allow', input })}
        />
      )}
      {switchOff.isError && <ErrorBox error={switchOff.error} />}

      {asking && (
        <RequestDialog
          entry={asking}
          current={currentOf(asking.key)}
          onClose={() => setAsking(null)}
          onNext={(value, reason) => {
            setStep({ kind: 'request', entry: asking, value, reason, current: currentOf(asking.key) });
            setAsking(null);
          }}
        />
      )}
      {step && <StepFor step={step} machineId={machineId} onDone={refresh} onClose={() => setStep(null)} />}
    </div>
  );
}

function RequestTable({ rows, date, actions }: { rows: WriteRequest[]; date: (s?: string) => string; actions?: (r: WriteRequest) => React.ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="table-wrap">
      <table className="table table-cards">
        <thead>
          <tr>
            <th>{t('write.col.value')}</th>
            <th>{t('write.col.change')}</th>
            <th>{t('write.col.reason')}</th>
            <th>{t('write.col.who')}</th>
            <th>{t('write.col.status')}</th>
            {actions && <th />}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td data-label={t('write.col.value')}>
                <strong>{r.label}</strong>
              </td>
              <td data-label={t('write.col.change')} className="mono">
                {show(r.oldValue)} → {show(r.newValue)}
                {r.result && (r.result.ok ? <div className="small">{t('write.result.ok', { before: show(r.result.before), after: show(r.result.after) })}</div> : <div className="small text-danger">{r.result.error}</div>)}
              </td>
              <td data-label={t('write.col.reason')}>
                {r.reason}
                {r.decisionNote && <div className="small muted">{r.decisionNote}</div>}
              </td>
              <td data-label={t('write.col.who')} className="small">
                {t('write.who.requested', { name: r.requestedBy, at: date(r.requestedAt), from: t(r.requestedFrom === 'plant' ? 'write.origin.plant' : 'write.origin.remote') })}
                {r.decidedBy && <div>{t('write.who.decided', { name: r.decidedBy, at: date(r.decidedAt), from: t(r.decidedFrom === 'plant' ? 'write.origin.plant' : 'write.origin.remote') })}</div>}
              </td>
              <td data-label={t('write.col.status')}>
                <span className={`badge ${r.status === 'done' ? 'badge-ok' : r.status === 'failed' || r.status === 'rejected' ? 'badge-danger' : 'badge-warn'}`}>{t(STATUS[r.status])}</span>
              </td>
              {actions && <td className="row-actions">{actions(r)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RequestDialog({ entry, current, onNext, onClose }: { entry: WriteAllowEntry; current: WriteValue | undefined; onNext: (v: WriteValue, reason: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [text, setText] = useState(current === undefined ? '' : String(current));
  const [reason, setReason] = useState('');
  const bool = isBool(entry);
  const n = Number(text.replace(',', '.'));
  const value: WriteValue | undefined = bool ? (text === 'true' ? true : text === 'false' ? false : undefined) : text.trim() && Number.isFinite(n) ? n : undefined;
  const problem =
    value === undefined
      ? undefined
      : typeof value === 'number' && entry.min !== undefined && value < entry.min
        ? t('write.req.belowMin', { n: entry.min })
        : typeof value === 'number' && entry.max !== undefined && value > entry.max
          ? t('write.req.aboveMax', { n: entry.max })
          : typeof value === 'number' && entry.maxStep !== undefined && typeof current === 'number' && Math.abs(value - current) > entry.maxStep
            ? t('write.req.tooBig', { n: entry.maxStep })
            : undefined;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value !== undefined && !problem && reason.trim().length >= 5) onNext(value, reason.trim());
  };
  return (
    <Modal title={t('write.req.title', { name: entry.label })} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <p>
          {t('write.req.current')} <strong className="mono">{show(current)}</strong>
        </p>
        <label className="field">
          <span>{t('write.req.new')}</span>
          {bool ? (
            <select value={text} onChange={(e) => setText(e.target.value)} required>
              <option value="">—</option>
              <option value="true">TRUE</option>
              <option value="false">FALSE</option>
            </select>
          ) : (
            <input inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} required />
          )}
          {!bool && <span className="muted small">{t('write.req.limits', { min: entry.min ?? '—', max: entry.max ?? '—' })}</span>}
        </label>
        {problem && (
          <p className="notice notice-error" role="alert">
            {problem}
          </p>
        )}
        <label className="field">
          <span>{t('write.req.reason')}</span>
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} required minLength={5} maxLength={500} rows={3} />
        </label>
        <p className="muted small">{t('write.req.fourEyes')}</p>
        <div className="row-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t('write.cancel')}
          </button>
          <button className="btn btn-primary" disabled={value === undefined || !!problem || reason.trim().length < 5}>
            {t('write.req.next')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function StepFor({ step, machineId, onDone, onClose }: { step: Step; machineId: string; onDone: () => void; onClose: () => void }) {
  const { t } = useI18n();
  if (step.kind === 'request') {
    const { entry, value, reason, current } = step;
    return (
      <StepUpDialog
        title={t('write.req.confirmTitle')}
        summary={
          <dl className="kv">
            <dt>{t('write.col.value')}</dt>
            <dd>
              {entry.label} <span className="mono small muted">{entry.key}</span>
            </dd>
            <dt>{t('write.col.change')}</dt>
            <dd className="mono">
              {show(current)} → <strong>{show(value)}</strong>
            </dd>
            <dt>{t('write.col.reason')}</dt>
            <dd>{reason}</dd>
          </dl>
        }
        action={{ kind: 'request', machineId, key: entry.key, value }}
        confirmLabel={t('write.req.send')}
        onProven={async (stepUp) => {
          await api.requestWrite(machineId, { key: entry.key, value, reason, stepUp });
          onDone();
        }}
        onClose={onClose}
      />
    );
  }
  if (step.kind === 'decide') {
    const { req, approve } = step;
    return (
      <StepUpDialog
        title={approve ? t('write.approveTitle') : t('write.rejectTitle')}
        summary={
          <dl className="kv">
            <dt>{t('write.col.value')}</dt>
            <dd>{req.label}</dd>
            <dt>{t('write.col.change')}</dt>
            <dd className="mono">
              {show(req.oldValue)} → <strong>{show(req.newValue)}</strong>
            </dd>
            <dt>{t('write.col.reason')}</dt>
            <dd>{req.reason}</dd>
            <dt>{t('write.col.who')}</dt>
            <dd>{req.requestedBy}</dd>
          </dl>
        }
        action={{ kind: approve ? 'approve' : 'reject', requestId: req.id }}
        confirmLabel={approve ? t('write.approve') : t('write.reject')}
        danger={!approve}
        onProven={async (stepUp) => {
          await api.decideWrite(req.id, approve, { stepUp });
          onDone();
        }}
        onClose={onClose}
      />
    );
  }
  if (step.kind === 'enable') {
    return (
      <StepUpDialog
        title={t('write.admin.enableTitle')}
        summary={<p>{t('write.admin.enableIntro', { key: step.enableKey })}</p>}
        action={{ kind: 'settings', machineId }}
        confirmLabel={t('write.admin.enable')}
        onProven={async (stepUp) => {
          await api.setWrite(machineId, { enabled: true, enableKey: step.enableKey, stepUp });
          onDone();
        }}
        onClose={onClose}
      />
    );
  }
  const f = step.input;
  const num = (s: string) => (s.trim() === '' ? undefined : Number(s.replace(',', '.')));
  return (
    <StepUpDialog
      title={t('write.admin.allowTitle')}
      summary={
        <p>
          {t('write.admin.allowIntro', { key: f.key, min: f.min || '—', max: f.max || '—' })}
          {f.remoteAllowed && <strong> {t('write.admin.remoteToo')}</strong>}
        </p>
      }
      action={{ kind: 'settings', machineId }}
      confirmLabel={t('write.admin.allow')}
      onProven={async (stepUp) => {
        await api.addWriteAllow(machineId, { key: f.key.trim(), label: f.label.trim() || undefined, min: num(f.min), max: num(f.max), maxStep: num(f.maxStep), remoteAllowed: f.remoteAllowed, stepUp });
        onDone();
      }}
      onClose={onClose}
    />
  );
}

function AdminWriteSetup({
  o,
  onEnable,
  onSwitchOff,
  switchingOff,
  onAllow,
}: {
  o: WriteOverview;
  onEnable: (enableKey: string) => void;
  onSwitchOff: () => void;
  switchingOff: boolean;
  onAllow: (f: AllowForm) => void;
}) {
  const { t } = useI18n();
  const [enableKey, setEnableKey] = useState(o.enableKey ?? '');
  const [f, setF] = useState<AllowForm>({ key: '', label: '', min: '', max: '', maxStep: '', remoteAllowed: false });
  return (
    <section className="panel">
      <h3>{t('write.admin.title')}</h3>
      <p className="muted small">{t('write.admin.intro')}</p>
      <div className="form narrow-form">
        <label className="field">
          <span>{t('write.admin.enableKey')}</span>
          <input className="mono" value={enableKey} onChange={(e) => setEnableKey(e.target.value)} placeholder='db:Technician_Write.Enable' />
          <span className="muted small">{t('write.admin.enableKeyHint')}</span>
        </label>
        <div className="row-actions">
          {o.enabled ? (
            <button type="button" className="btn btn-danger" disabled={switchingOff} onClick={onSwitchOff}>
              {t('write.admin.disable')}
            </button>
          ) : (
            <button type="button" className="btn btn-primary" disabled={!enableKey.trim()} onClick={() => onEnable(enableKey.trim())}>
              {t('write.admin.enable')}
            </button>
          )}
        </div>
      </div>
      <h4>{t('write.admin.addTitle')}</h4>
      <form
        className="form narrow-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (f.key.trim()) onAllow(f);
        }}
      >
        <label className="field">
          <span>{t('write.admin.key')}</span>
          <input className="mono" value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} placeholder="db:Plant_Data.Limits.Max_Level" required />
        </label>
        <label className="field">
          <span>{t('write.admin.label')}</span>
          <input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} maxLength={120} />
        </label>
        <div className="field-row">
          <label className="field">
            <span>{t('write.admin.min')}</span>
            <input inputMode="decimal" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} />
          </label>
          <label className="field">
            <span>{t('write.admin.max')}</span>
            <input inputMode="decimal" value={f.max} onChange={(e) => setF({ ...f, max: e.target.value })} />
          </label>
          <label className="field">
            <span>{t('write.admin.maxStep')}</span>
            <input inputMode="decimal" value={f.maxStep} onChange={(e) => setF({ ...f, maxStep: e.target.value })} />
          </label>
        </div>
        <label className="check">
          <input type="checkbox" checked={f.remoteAllowed} onChange={(e) => setF({ ...f, remoteAllowed: e.target.checked })} /> {t('write.admin.remoteAllowed')}
        </label>
        <p className="muted small">{t('write.admin.never')}</p>
        <div>
          <button className="btn">{t('write.admin.allow')}</button>
        </div>
      </form>
    </section>
  );
}
