/**
 * Admin: retire or delete a machine (v0.17).
 *  - A machine without protected records is deleted at once (what goes with it is listed; the name is typed).
 *  - A machine with logbook entries, maintenance annexes or written values is either retired (hidden, read-only,
 *    reversible) or deleted for good: the admin downloads the export first (its SHA-256 goes with the request), states
 *    that it is saved, gives a reason and types the name; the deletion happens after the grace period and can be
 *    cancelled until then.
 *  - A pending deletion is shown with its date and can be cancelled; a retired machine can be reinstated.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Machine, MachineRemoval } from '@technician/api-contract';
import { api } from '../api/client';
import { useI18n, type MessageKey } from '../i18n';
import { formatBytes, formatDate } from '../util/format';
import { ErrorBox, Loading } from '../util/Status';
import { Modal } from './BulkDialogs';
import { canAskDeletion } from './lifecycleUtil';
import './machineLifecycle.css';

const COUNTS: [keyof Omit<MachineRemoval['deletes'], 'onlineConnection'>, MessageKey][] = [
  ['versions', 'machine.remove.versions'],
  ['documents', 'machine.remove.documents'],
  ['loopChecks', 'machine.remove.loopChecks'],
  ['alarmDatasets', 'machine.remove.alarmDatasets'],
  ['documentDrafts', 'machine.remove.drafts'],
  ['automations', 'machine.remove.automations'],
  ['uploadTokens', 'machine.remove.tokens'],
];


/** Shown on the machine page of a retired machine (and with the deletion date when one is pending). */
export function RetiredBanner({ machine, admin }: { machine: Machine; admin: boolean }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const done = async () => {
    await qc.invalidateQueries({ queryKey: ['machine', machine.id] });
    await qc.invalidateQueries({ queryKey: ['machines'] });
  };
  const reinstate = useMutation({ mutationFn: () => api.reinstateMachine(machine.id), onSuccess: done });
  const cancel = useMutation({ mutationFn: () => api.cancelMachineDeletion(machine.id), onSuccess: done });
  if (!machine.retired) return null;
  const d = machine.deletion;
  return (
    <div className={`notice ${d ? 'notice-error' : 'notice-warn'} mlife-banner`} role="status">
      <p>
        {t('mlife.retired.banner', { date: formatDate(machine.retired.at, locale), name: machine.retired.byName })}
        {machine.retired.reason && !d && <> {t('mlife.retired.reason', { reason: machine.retired.reason })}</>}
        {d && (
          <>
            {' '}
            <strong>{t('mlife.deletion.banner', { date: formatDate(d.dueAt, locale), name: d.byName })}</strong> {t('mlife.pending.reason', { reason: d.reason })}
          </>
        )}
      </p>
      {admin &&
        (d ? (
          <button type="button" className="btn" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            {t('mlife.pending.cancel')}
          </button>
        ) : (
          <button type="button" className="btn" disabled={reinstate.isPending} onClick={() => reinstate.mutate()}>
            {t('mlife.reinstate')}
          </button>
        ))}
      {(reinstate.error || cancel.error) && <ErrorBox error={reinstate.error ?? cancel.error} />}
    </div>
  );
}

export function RemoveMachineDialog({ machine, onClose }: { machine: Machine; onClose: () => void }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [typed, setTyped] = useState('');
  const [choice, setChoice] = useState<'retire' | 'delete'>('retire');
  const [retireReason, setRetireReason] = useState('');
  const [reason, setReason] = useState('');
  const [saved, setSaved] = useState(false);
  const [exported, setExported] = useState<{ sha256: string; fileName: string; bytes: number }>();
  const check = useQuery({ queryKey: ['machine', machine.id, 'removal'], queryFn: () => api.getMachineRemoval(machine.id), gcTime: 0 });

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['machine', machine.id] });
    await qc.invalidateQueries({ queryKey: ['machines'] });
  };
  const remove = useMutation({
    mutationFn: () => api.deleteMachine(machine.id),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: ['machine', machine.id] });
      await qc.invalidateQueries();
      navigate('/', { replace: true });
    },
  });
  const retire = useMutation({ mutationFn: () => api.retireMachine(machine.id, retireReason.trim() || undefined), onSuccess: async () => (await refresh(), onClose()) });
  const reinstate = useMutation({ mutationFn: () => api.reinstateMachine(machine.id), onSuccess: async () => (await refresh(), onClose()) });
  const download = useMutation({ mutationFn: () => api.downloadMachineExport(machine.id), onSuccess: (x) => (setExported(x), setSaved(false)) });
  const ask = useMutation({
    mutationFn: () => api.requestMachineDeletion(machine.id, { confirmName: typed, reason: reason.trim(), exportSha256: exported?.sha256 }),
    onSuccess: async () => (await refresh(), onClose()),
  });
  const cancel = useMutation({ mutationFn: () => api.cancelMachineDeletion(machine.id), onSuccess: async () => (await refresh(), onClose()) });

  const r = check.data;
  const pending = r?.pending ?? machine.deletion;
  const graceDays = r?.graceDays ?? 30;
  const dueDate = formatDate(new Date(Date.now() + graceDays * 86_400_000).toISOString(), locale);
  const items = r ? COUNTS.filter(([k]) => r.deletes[k] > 0).map(([k, label]) => t(label, { n: r.deletes[k] })) : [];
  if (r?.deletes.onlineConnection) items.push(t('machine.remove.online'));
  const deletable = canAskDeletion({ exportRequired: !!r?.exportRequired, exportSha: exported?.sha256, saved, reason, typed, name: machine.name });
  const error = [remove, retire, reinstate, download, ask, cancel].find((m) => m.isError)?.error;

  let footer = null;
  if (r && pending) {
    footer = (
      <button type="button" className="btn btn-primary" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
        {t('mlife.pending.cancel')}
      </button>
    );
  } else if (r?.canRemove) {
    footer = (
      <button type="button" className="btn btn-danger" disabled={typed.trim() !== machine.name.trim() || remove.isPending} onClick={() => remove.mutate()}>
        {t('machine.remove.confirm')}
      </button>
    );
  } else if (r && choice === 'retire') {
    footer = machine.retired ? (
      <button type="button" className="btn btn-primary" disabled={reinstate.isPending} onClick={() => reinstate.mutate()}>
        {t('mlife.reinstate')}
      </button>
    ) : (
      <button type="button" className="btn btn-primary" disabled={retire.isPending} onClick={() => retire.mutate()}>
        {t('mlife.retire.confirm')}
      </button>
    );
  } else if (r) {
    footer = (
      <button type="button" className="btn btn-danger" disabled={!deletable || ask.isPending} onClick={() => ask.mutate()}>
        {t('mlife.delete.confirm', { days: graceDays })}
      </button>
    );
  }

  return (
    <Modal
      title={t('mlife.title', { name: machine.name })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('machine.remove.cancel')}
          </button>
          {footer}
        </>
      }
    >
      {check.isPending && <Loading />}
      {check.isError && <ErrorBox error={check.error} onRetry={() => check.refetch()} />}

      {r && pending && (
        <>
          <h3>{t('mlife.pending.title')}</h3>
          <p>{t('mlife.pending.text', { name: pending.byName, requested: formatDate(pending.requestedAt, locale), due: formatDate(pending.dueAt, locale) })}</p>
          <p className="small muted">{t('mlife.pending.reason', { reason: pending.reason })}</p>
        </>
      )}

      {r && !pending && r.canRemove && (
        <>
          <p>{t('machine.remove.intro')}</p>
          {items.length > 0 ? (
            <ul>
              {items.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          ) : (
            <p className="small muted">{t('machine.remove.empty')}</p>
          )}
          <p className="small muted">{t('machine.remove.kept')}</p>
          <label className="field">
            <span>{t('machine.remove.typeName', { name: machine.name })}</span>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </label>
        </>
      )}

      {r && !pending && !r.canRemove && (
        <fieldset className="mlife-choice">
          <legend>{t('mlife.choose')}</legend>
          <label className="mlife-option">
            <input type="radio" name="mlife" checked={choice === 'retire'} onChange={() => setChoice('retire')} />
            <span>
              <strong>{machine.retired ? t('mlife.reinstate') : t('mlife.retire.option')}</strong>
              <span className="small muted">{machine.retired ? t('mlife.retired.banner', { date: formatDate(machine.retired.at, locale), name: machine.retired.byName }) : t('mlife.retire.optionHelp')}</span>
            </span>
          </label>
          {choice === 'retire' && !machine.retired && (
            <label className="field mlife-indent">
              <span>{t('mlife.retire.reason')}</span>
              <input value={retireReason} maxLength={1000} onChange={(e) => setRetireReason(e.target.value)} />
            </label>
          )}
          <label className="mlife-option">
            <input type="radio" name="mlife" checked={choice === 'delete'} onChange={() => setChoice('delete')} />
            <span>
              <strong>{t('mlife.delete.option')}</strong>
              <span className="small muted">
                {t('mlife.delete.optionHelp', { logbook: r.blockers.logbookEntries, annexes: r.blockers.maintenanceAnnexes, writes: r.blockers.writeRequests ?? 0 })}
              </span>
            </span>
          </label>
          {choice === 'delete' && (
            <div className="mlife-indent">
              <h3>{t('mlife.delete.step1')}</h3>
              <p className="small muted">{t('mlife.delete.step1Help')}</p>
              <button type="button" className="btn" disabled={download.isPending} onClick={() => download.mutate()}>
                {download.isPending ? t('mlife.delete.downloading') : t('mlife.delete.download')}
              </button>
              {exported && (
                <div className="mlife-exported">
                  <p className="small">{t('mlife.delete.downloaded', { file: exported.fileName, size: formatBytes(exported.bytes) })}</p>
                  <p className="small mono mlife-sha">{t('mlife.delete.checksum', { sha: exported.sha256 })}</p>
                  <label className="mlife-check">
                    <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
                    <span>{t('mlife.delete.saved')}</span>
                  </label>
                </div>
              )}
              <fieldset className="mlife-step" disabled={!exported || !saved}>
                <h3>{t('mlife.delete.step2')}</h3>
                <label className="field">
                  <span>{t('mlife.delete.reason')}</span>
                  <textarea value={reason} rows={2} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
                </label>
                <label className="field">
                  <span>{t('mlife.delete.typeName', { name: machine.name })}</span>
                  <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
                </label>
                <p className="small" role="note">
                  {t('mlife.delete.grace', { days: graceDays, date: dueDate })}
                </p>
              </fieldset>
            </div>
          )}
        </fieldset>
      )}
      {error && <ErrorBox error={error} />}
    </Modal>
  );
}
