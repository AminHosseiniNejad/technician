/**
 * Fast logbook entry form (dialog). Built to be finished in under a minute on a tablet:
 * tap a type, write a title, save. Everything else is optional. Saving writes to the
 * device first (IndexedDB) and then syncs; see syncManager.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { EntryLink, EntryStatus, EntryType, LogbookEntry } from '@technician/api-contract';
import { Link } from 'react-router-dom';
import { useIsAdmin } from '../auth/AuthContext';
import { useT } from '../i18n';
import { programChangedOf } from '../sync/programSync';
import type { EntryInputSync, LogbookEntrySync } from '../sync/types';
import { Icon } from '../util/Status';
import { ENTRY_TYPES, linkKindKey, TypeIcon, typeKey } from './entryUi';
import { toLocalInput } from './links';
import { defaultStatus, newId } from './offlineQueue';
import { logbookSync } from './syncManager';

export interface EntryFormRequest {
  machineId: string;
  /** Program version the user is looking at. */
  versionId?: string;
  links?: EntryLink[];
  type?: EntryType;
  /** Edit this entry (a new revision). */
  entry?: LogbookEntry;
  /** Prefill for a new entry (e.g. "Spara i loggboken" from a trend). */
  title?: string;
  body?: string;
  /** Images attached up front (e.g. a trend chart rendered as PNG). */
  photos?: File[];
}

type Toast = { kind: 'ok' | 'info'; text: string } | null;
/** After saving a change that touched the PLC program: "upload the new version" (stays until dismissed). */
type Reminder = { machineId: string; versionId?: string } | null;
const Ctx = createContext<(r: EntryFormRequest) => void>(() => {});
export const useOpenEntryForm = () => useContext(Ctx);

export function EntryFormProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const [req, setReq] = useState<EntryFormRequest | null>(null);
  const [toast, setToast] = useState<Toast>(null);
  const [reminder, setReminder] = useState<Reminder>(null);
  const admin = useIsAdmin();
  const close = useCallback(() => setReq(null), []);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(id);
  }, [toast]);

  const onSaved = useCallback(
    async (id: string, remind?: Reminder) => {
      if (remind) setReminder(remind);
      setToast({ kind: 'info', text: t('log.savingSync') });
      await logbookSync.sync();
      const stillQueued = logbookSync.getState().entries.some((e) => e.id === id);
      setToast(stillQueued ? { kind: 'info', text: t('log.savedLocal') } : { kind: 'ok', text: t('log.saved') });
    },
    [t],
  );

  return (
    <Ctx.Provider value={setReq}>
      {children}
      {req && <EntryForm key={req.entry?.id ?? 'new'} request={req} onClose={close} onSaved={onSaved} />}
      {reminder && (
        <div className="upload-reminder notice notice-warn" role="status">
          <Icon name="upload" />
          <p>{t(admin ? 'log.uploadReminder' : 'log.uploadReminderTech')}</p>
          <div className="row wrap">
            {admin && (
              <Link
                className="btn btn-primary btn-small"
                to={reminder.versionId ? `/machines/${reminder.machineId}/versions/${reminder.versionId}/history?upload=1` : `/machines/${reminder.machineId}/history?upload=1`}
                onClick={() => setReminder(null)}
              >
                {t('sync.banner.upload')}
              </Link>
            )}
            <button type="button" className="btn btn-small" onClick={() => setReminder(null)}>
              {t('app.close')}
            </button>
          </div>
        </div>
      )}
      <div className="toast-region" role="status" aria-live="polite">
        {toast && <div className={`toast toast-${toast.kind}`}>{toast.text}</div>}
      </div>
    </Ctx.Provider>
  );
}

const MAX_PHOTO = 15 * 1024 * 1024;
const PHOTO_TYPES = /^image\/(jpeg|png|webp)$/;
const QUICK_MINUTES = [5, 15, 30, 60];

function EntryForm({ request, onClose, onSaved }: { request: EntryFormRequest; onClose: () => void; onSaved: (id: string, remind?: Reminder) => void }) {
  const t = useT();
  const e = request.entry;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const [type, setType] = useState<EntryType | undefined>(e?.type ?? request.type);
  const [title, setTitle] = useState(e?.title ?? request.title ?? '');
  const [body, setBody] = useState(e?.body ?? request.body ?? '');
  const [downtime, setDowntime] = useState(e?.downtimeMinutes !== undefined ? String(e.downtimeMinutes) : '');
  const [safety, setSafety] = useState(e?.safety ?? false);
  const wasProgramChanged = e ? programChangedOf(e as LogbookEntrySync) : false;
  const [programChanged, setProgramChanged] = useState(e ? wasProgramChanged : true);
  const [status, setStatus] = useState<EntryStatus | undefined>(e?.status);
  const [links, setLinks] = useState<EntryLink[]>(e?.links ?? request.links ?? []);
  const [occurredAt, setOccurredAt] = useState(e ? toLocalInput(e.occurredAt) : '');
  const [photos, setPhotos] = useState<{ file: File; url: string }[]>(() =>
    e ? [] : (request.photos ?? []).filter((f) => PHOTO_TYPES.test(f.type) && f.size <= MAX_PHOTO).map((file) => ({ file, url: URL.createObjectURL(file) })),
  );
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = !!(title || body || downtime || photos.length) && !e;

  useEffect(() => {
    const d = dialogRef.current;
    if (d && !d.open) d.showModal();
    // Type first for a new entry; title when the type is already known.
    if (type) titleRef.current?.focus();
    else d?.querySelector<HTMLButtonElement>('.type-btn')?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Revoke the preview URLs when the dialog goes away (the files themselves are queued).
  const photosRef = useRef(photos);
  photosRef.current = photos;
  useEffect(() => () => photosRef.current.forEach((p) => URL.revokeObjectURL(p.url)), []);

  const tryClose = () => {
    if (dirty && !window.confirm(t('form.discard'))) return;
    onClose();
  };

  const pickType = (ty: EntryType) => {
    setType(ty);
    if (!title) requestAnimationFrame(() => titleRef.current?.focus());
  };

  const addPhotos = (files: FileList | null) => {
    if (!files) return;
    const ok: { file: File; url: string }[] = [];
    const bad: string[] = [];
    for (const f of files) {
      if (PHOTO_TYPES.test(f.type) && f.size <= MAX_PHOTO) ok.push({ file: f, url: URL.createObjectURL(f) });
      else bad.push(f.name || 'photo');
    }
    setPhotoError(bad.length ? t('form.photoInvalid', { name: bad.join(', ') }) : null);
    if (ok.length) setPhotos((p) => [...p, ...ok]);
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!type) {
      setError(t('form.chooseType'));
      return;
    }
    if (!title.trim()) {
      titleRef.current?.focus();
      return;
    }
    const minutes = downtime.trim() === '' ? undefined : Math.max(0, Math.round(Number(downtime)));
    const changed = type === 'change' && programChanged;
    const input: EntryInputSync = {
      machineId: request.machineId,
      type,
      status: status ?? defaultStatus(type),
      title: title.trim(),
      body: body.trim(),
      occurredAt: occurredAt ? new Date(occurredAt).toISOString() : e?.occurredAt,
      downtimeMinutes: Number.isFinite(minutes) ? minutes : undefined,
      safety,
      links,
      versionId: e ? e.versionId : request.versionId,
      baseRevision: e && e.revision > 0 ? e.revision : undefined,
      programChanged: type === 'change' ? programChanged : undefined,
    };
    setSaving(true);
    setError(null);
    try {
      const id = await logbookSync.enqueue(e?.id ?? newId(), input, photos.map((p) => p.file));
      onClose();
      onSaved(id, changed && !wasProgramChanged ? { machineId: request.machineId, versionId: request.versionId } : undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  };

  const effectiveStatus = status ?? (type ? defaultStatus(type) : 'open');

  return (
    <dialog
      ref={dialogRef}
      className="entry-dialog"
      aria-labelledby="entry-form-title"
      onCancel={(ev) => {
        ev.preventDefault();
        tryClose();
      }}
    >
      <form className="entry-form" onSubmit={submit} noValidate>
        <header className="entry-form-head">
          <h2 id="entry-form-title">{t(e ? 'form.editTitle' : 'form.newTitle')}</h2>
          <button type="button" className="btn-icon" onClick={tryClose} aria-label={t('app.close')}>
            <Icon name="close" />
          </button>
        </header>
        <div className="entry-form-body">
          <fieldset className="field">
            <legend>{t('form.type')}</legend>
            <div className="type-grid">
              {ENTRY_TYPES.map((ty) => (
                <button key={ty} type="button" className={`type-btn type-${ty}`} aria-pressed={type === ty} onClick={() => pickType(ty)}>
                  <TypeIcon type={ty} size={26} />
                  <span>{t(typeKey(ty))}</span>
                </button>
              ))}
            </div>
          </fieldset>

          <label className="field">
            <span>{t('form.title')}</span>
            <input
              ref={titleRef}
              value={title}
              onChange={(ev) => setTitle(ev.target.value)}
              placeholder={t('form.titlePh')}
              maxLength={200}
              required
              enterKeyHint="done"
              autoComplete="off"
            />
          </label>

          <label className="field">
            <span>{t('form.body')}</span>
            <textarea value={body} onChange={(ev) => setBody(ev.target.value)} rows={3} maxLength={10000} />
          </label>

          {type === 'change' && (
            <label className="check program-changed">
              <input type="checkbox" checked={programChanged} onChange={(ev) => setProgramChanged(ev.target.checked)} aria-describedby="program-changed-hint" />
              <span>
                <strong>{t('log.programChanged')}</strong>
                <span id="program-changed-hint" className="small muted">
                  {' '}
                  {t('log.programChangedHint')}
                </span>
              </span>
            </label>
          )}

          <div className="entry-form-row">
            <div className="field">
              <label htmlFor="entry-downtime" className="field-label">
                {t('log.downtimeMinutes')}
              </label>
              <div className="row wrap">
                <input
                  id="entry-downtime"
                  className="input-minutes"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1}
                  value={downtime}
                  onChange={(ev) => setDowntime(ev.target.value)}
                />
                {QUICK_MINUTES.map((m) => (
                  <button key={m} type="button" className="btn btn-small" aria-pressed={downtime === String(m)} onClick={() => setDowntime(String(m))}>
                    {t('log.downtimeMin', { n: m })}
                  </button>
                ))}
              </div>
            </div>

            <fieldset className="field">
              <legend>{t('form.status')}</legend>
              <div className="seg">
                {(['open', 'closed'] as const).map((s) => (
                  <button key={s} type="button" className="seg-btn" aria-pressed={effectiveStatus === s} onClick={() => setStatus(s)}>
                    {t(s === 'open' ? 'log.status.open' : 'log.status.closed')}
                  </button>
                ))}
              </div>
            </fieldset>
          </div>

          <button type="button" className={`safety-toggle${safety ? ' is-on' : ''}`} aria-pressed={safety} onClick={() => setSafety(!safety)}>
            <Icon name="warn" />
            <span>
              <strong>{t('log.safety')}</strong>
              <span className="small">{t('log.safetyHint')}</span>
            </span>
            <span className="toggle-box" aria-hidden="true">
              {safety && <Icon name="check" />}
            </span>
          </button>

          <div className="field">
            <span className="field-label">{t('log.photos')}</span>
            <div className="photo-row">
              {photos.map((p, i) => (
                <div key={p.url} className="photo-thumb">
                  <img src={p.url} alt="" />
                  <button
                    type="button"
                    className="photo-remove"
                    aria-label={t('form.removePhoto', { n: i + 1 })}
                    onClick={() => {
                      URL.revokeObjectURL(p.url);
                      setPhotos((all) => all.filter((x) => x !== p));
                    }}
                  >
                    <Icon name="close" />
                  </button>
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
                    addPhotos(ev.target.files);
                    ev.target.value = '';
                  }}
                />
              </label>
            </div>
            {photoError && <p className="notice notice-warn small">{photoError}</p>}
          </div>

          {links.length > 0 && (
            <div className="field">
              <span className="field-label">{t('log.links')}</span>
              <ul className="chip-list">
                {links.map((l) => (
                  <li key={`${l.kind}:${l.ref}`}>
                    <span className="chip chip-static">
                      <span className="chip-kind">{t(linkKindKey(l.kind))}</span>
                      <span className="chip-label">{l.label}</span>
                      <button
                        type="button"
                        className="chip-x"
                        aria-label={t('form.removeLink', { label: l.label })}
                        onClick={() => setLinks((all) => all.filter((x) => x !== l))}
                      >
                        <Icon name="close" />
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <label className="field">
            <span>{t('form.more')}</span>
            <input type="datetime-local" value={occurredAt} onChange={(ev) => setOccurredAt(ev.target.value)} />
            {!occurredAt && <span className="muted small">{t('form.whenHint')}</span>}
          </label>

          {error && (
            <p className="notice notice-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="entry-form-foot">
          <button type="button" className="btn" onClick={tryClose}>
            {t('app.cancel')}
          </button>
          <button type="submit" className="btn btn-primary btn-wide" disabled={saving || !type || !title.trim()}>
            {saving ? t('app.saving') : t('form.save')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
