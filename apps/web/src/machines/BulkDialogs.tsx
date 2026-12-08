import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Machine } from '@technician/api-contract';
import { api } from '../api/client';
import { useMachines } from '../api/hooks';
import { useI18n, type MessageKey } from '../i18n';
import { openUrl } from '../util/download';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { parseBulkRows } from './bulkParse';

/** Modal <dialog> with a header and close button; closes on Escape (native). */
export function Modal({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { t } = useI18n();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog ref={ref} className="entry-dialog" aria-labelledby="modal-title" onClose={onClose} onCancel={onClose}>
      <div className="entry-form">
        <div className="entry-form-head">
          <h2 id="modal-title">{title}</h2>
          <button type="button" className="btn btn-ghost btn-icon" aria-label={t('app.close')} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="entry-form-body">{children}</div>
        {footer && <div className="entry-form-foot">{footer}</div>}
      </div>
    </dialog>
  );
}

const REASON: Record<string, MessageKey> = {
  'no-serial': 'bulk.err.noSerial',
  'no-name': 'bulk.err.noName',
  'duplicate-serial': 'bulk.err.duplicate',
};

/** "Skapa flera maskiner": paste rows (name;serial;site;line), preview, optional template machine. */
export function BulkMachinesDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const machines = useMachines('');
  const [text, setText] = useState('');
  const [template, setTemplate] = useState('');
  const parsed = useMemo(() => parseBulkRows(text), [text]);
  const existing = new Set((machines.data ?? []).map((m) => m.serial?.toLowerCase()).filter(Boolean));
  const clashes = parsed.rows.filter((r) => existing.has(r.serial.toLowerCase()));
  const create = useMutation({
    mutationFn: () => api.bulkCreateMachines(parsed.rows, template || undefined),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['machines'] }),
  });

  if (create.isSuccess)
    return (
      <Modal
        title={t('bulk.title')}
        onClose={onClose}
        footer={
          <>
            <button type="button" className="btn btn-primary" onClick={() => openUrl(api.labelsUrl(create.data.map((m) => m.id)))}>
              <Icon name="print" /> {t('labels.open', { n: create.data.length })}
            </button>
            <button type="button" className="btn" onClick={onClose}>
              {t('app.close')}
            </button>
          </>
        }
      >
        <p className="notice notice-ok" role="status">
          <Icon name="check" /> {t('bulk.created', { n: create.data.length })}
        </p>
      </Modal>
    );

  return (
    <Modal
      title={t('bulk.title')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-primary" disabled={parsed.rows.length === 0 || parsed.errors.length > 0 || clashes.length > 0 || create.isPending} onClick={() => create.mutate()}>
            {t('bulk.submit', { n: parsed.rows.length })}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('app.cancel')}
          </button>
        </>
      }
    >
      <label className="field">
        <span>{t('bulk.rows')}</span>
        <textarea rows={6} className="mono" value={text} onChange={(e) => setText(e.target.value)} placeholder={'namn;serienummer;plats;linje\nTransportband TB-11;SN-1101;Fabrik A;Linje 3'} />
      </label>
      <p className="small muted">{t('bulk.hint')}</p>
      <label className="field">
        <span>{t('bulk.template')}</span>
        <select value={template} onChange={(e) => setTemplate(e.target.value)}>
          <option value="">{t('bulk.noTemplate')}</option>
          {(machines.data ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
              {m.serial ? ` (${m.serial})` : ''}
            </option>
          ))}
        </select>
      </label>
      <p className="small muted">{t('bulk.templateHint')}</p>
      {parsed.errors.length > 0 && (
        <div className="notice notice-error small" role="alert">
          <ul>
            {parsed.errors.map((e) => (
              <li key={e.line}>
                {t('bulk.lineError', { line: e.line, reason: t(REASON[e.reason]!) })}: <span className="mono">{e.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {clashes.length > 0 && (
        <p className="notice notice-error small" role="alert">
          {t('bulk.exists', { serials: clashes.map((r) => r.serial).join(', ') })}
        </p>
      )}
      {parsed.rows.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <caption className="small muted">{t('bulk.preview', { n: parsed.rows.length })}</caption>
            <thead>
              <tr>
                <th scope="col">{t('machines.name')}</th>
                <th scope="col">{t('machines.serial')}</th>
                <th scope="col">{t('machines.site')}</th>
                <th scope="col">{t('machines.line')}</th>
              </tr>
            </thead>
            <tbody>
              {parsed.rows.map((r) => (
                <tr key={r.serial}>
                  <td>{r.name}</td>
                  <td className="mono">{r.serial}</td>
                  <td>{r.site ?? ''}</td>
                  <td>{r.line ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {create.isError && <ErrorBox error={create.error} />}
    </Modal>
  );
}

/** "Skriv ut etikettark": choose machines, open /api/labels?machineIds=... */
export function LabelSheetDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const machines = useMachines('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const all: Machine[] = machines.data ?? [];
  const toggle = (id: string, on: boolean) => {
    const n = new Set(sel);
    if (on) n.add(id);
    else n.delete(id);
    setSel(n);
  };
  return (
    <Modal
      title={t('labels.title')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-primary" disabled={sel.size === 0} onClick={() => openUrl(api.labelsUrl(all.filter((m) => sel.has(m.id)).map((m) => m.id)))}>
            <Icon name="print" /> {t('labels.open', { n: sel.size })}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('app.cancel')}
          </button>
        </>
      }
    >
      <p className="small muted">{t('labels.hint')}</p>
      {machines.isPending ? (
        <Loading />
      ) : machines.isError ? (
        <ErrorBox error={machines.error} />
      ) : (
        <>
          <div className="row">
            <button type="button" className="btn btn-small" onClick={() => setSel(new Set(all.map((m) => m.id)))}>
              {t('loop.selectAll')}
            </button>
            <button type="button" className="btn btn-small" onClick={() => setSel(new Set())}>
              {t('loop.selectNone')}
            </button>
          </div>
          <ul className="label-pick">
            {all.map((m) => (
              <li key={m.id}>
                <label className="check">
                  <input type="checkbox" checked={sel.has(m.id)} onChange={(e) => toggle(m.id, e.target.checked)} />
                  {m.name} {m.serial && <span className="mono small muted">{m.serial}</span>}
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}
