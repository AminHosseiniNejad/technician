/**
 * AI-generated documents in the Documents tab (admins): ask the AI for a draft of a fixed kind or from own
 * instructions, review and edit it with its sources and source-check problems, then store it as a document marked
 * as AI-generated. Shown only while the AI assistant is switched on.
 */
import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AiDocumentDraft, AiDocumentKind, DocumentVisibility } from '@technician/api-contract';
import { api } from '../api/client';
import { useAssistantStatus } from '../assistant/AssistantPage';
import { useI18n, type MessageKey } from '../i18n';
import { formatDate } from '../util/format';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { UsageLine } from '../assistant/UsageLine';
import { CATEGORIES, categoryLabel } from './DocumentsTab';

const KINDS: AiDocumentKind[] = ['troubleshooting', 'maintenance', 'operating', 'signals', 'handover', 'custom'];
/**
 * The AI never writes declarations of conformity or circuit diagrams. A function, not a constant: DocumentsTab
 * imports this module, so CATEGORIES is not initialised yet while this module loads (circular import).
 */
const aiCategories = () => CATEGORIES.filter((c) => c !== 'doc' && c !== 'circuit-diagram');
const DEFAULT_CATEGORY: Record<AiDocumentKind, string> = {
  troubleshooting: 'manual',
  maintenance: 'manual',
  operating: 'manual',
  signals: 'manual',
  handover: 'handover-report',
  custom: 'other',
};

const draftsKey = (machineId: string) => ['document-drafts', machineId];

export function AiDocuments({ machineId }: { machineId: string }) {
  const { t, locale } = useI18n();
  const status = useAssistantStatus();
  const drafts = useQuery({ queryKey: draftsKey(machineId), queryFn: () => api.listDocumentDrafts(machineId), enabled: !!status.data?.enabled });
  const [open, setOpen] = useState<string | null>(null);
  if (status.isPending) return null;
  if (!status.data?.enabled) {
    return (
      <details className="panel upload">
        <summary>{t('docai.generate')}</summary>
        <p className="muted small">{t('docai.off')}</p>
      </details>
    );
  }
  return (
    <>
      <GenerateForm machineId={machineId} onDraft={(d) => setOpen(d.id)} />
      {open ? (
        <DraftEditor id={open} machineId={machineId} onClose={() => setOpen(null)} />
      ) : (
        drafts.data &&
        drafts.data.length > 0 && (
          <section className="panel ai-drafts">
            <h3>{t('docai.drafts')}</h3>
            <ul className="plain-list">
              {drafts.data.map((d) => (
                <li key={d.id} className="ai-draft-row">
                  <span>
                    <span className="badge badge-ai">AI</span> <strong>{d.title}</strong>{' '}
                    <span className="muted small">
                      {d.language.toUpperCase()} · {d.createdBy} · {formatDate(d.createdAt, locale)}
                    </span>
                    {d.problems > 0 && <span className="small warn-text"> · {t('docai.problems', { n: d.problems })}</span>}
                  </span>
                  <button type="button" className="btn btn-small" onClick={() => setOpen(d.id)}>
                    {t('docai.open')}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )
      )}
    </>
  );
}

function GenerateForm({ machineId, onDraft }: { machineId: string; onDraft: (d: AiDocumentDraft) => void }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const [kind, setKind] = useState<AiDocumentKind>('troubleshooting');
  const [language, setLanguage] = useState<'sv' | 'en'>(locale);
  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const create = useMutation({
    mutationFn: () => api.createDocumentDraft(machineId, { kind, language, ...(title.trim() ? { title: title.trim() } : {}), ...(instructions.trim() ? { instructions: instructions.trim() } : {}) }),
    onSuccess: (d) => {
      setTitle('');
      setInstructions('');
      void qc.invalidateQueries({ queryKey: draftsKey(machineId) });
      onDraft(d);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (kind === 'custom' && !instructions.trim()) return;
    create.mutate();
  };
  return (
    <details className="panel upload">
      <summary>{t('docai.generate')}</summary>
      <form className="form" onSubmit={submit}>
        <p className="notice notice-info small">
          <Icon name="warn" /> {t('docai.explain')} {t('docai.never')}
        </p>
        <div className="form-grid">
          <label className="field">
            <span>{t('docai.kind')}</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as AiDocumentKind)}>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`docai.kind.${k}` as MessageKey)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t('docai.language')}</span>
            <select value={language} onChange={(e) => setLanguage(e.target.value as 'sv' | 'en')}>
              <option value="sv">Svenska</option>
              <option value="en">English</option>
            </select>
          </label>
        </div>
        <label className="field">
          <span>{t('docai.titleOptional')}</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={t(`docai.kind.${kind}` as MessageKey)} />
        </label>
        <label className="field">
          <span>{t('docai.instructions')}</span>
          <textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} maxLength={2000} rows={3} required={kind === 'custom'} />
          <span className="muted small">{t('docai.instructionsHint')}</span>
        </label>
        {create.isPending && (
          <p className="notice notice-info small" role="status">
            {t('docai.working')}
          </p>
        )}
        {create.isError && <ErrorBox error={create.error} />}
        <button className="btn btn-primary" disabled={create.isPending || (kind === 'custom' && !instructions.trim())}>
          {t('docai.submit')}
        </button>
      </form>
    </details>
  );
}

function DraftEditor({ id, machineId, onClose }: { id: string; machineId: string; onClose: () => void }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const draft = useQuery({ queryKey: ['document-draft', id], queryFn: () => api.getDocumentDraft(id) });
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [category, setCategory] = useState('manual');
  const [visibility, setVisibility] = useState<DocumentVisibility>('internal');
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (!draft.data) return;
    setTitle(draft.data.title);
    setBody(draft.data.body);
    setCategory(DEFAULT_CATEGORY[draft.data.kind]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.data?.id]);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: draftsKey(machineId) });
  };
  const save = useMutation({
    mutationFn: () => api.saveDocumentDraft(id, { title: title.trim(), body }),
    onSuccess: (d) => {
      qc.setQueryData(['document-draft', id], d);
      setConfirm(false);
      refresh();
    },
  });
  const publish = useMutation({
    mutationFn: async () => {
      const d = draft.data!;
      // unsaved edits are saved (and checked) first
      const current = title.trim() !== d.title || body !== d.body ? await api.saveDocumentDraft(id, { title: title.trim(), body }) : d;
      if (current.problems.length && !confirm) {
        qc.setQueryData(['document-draft', id], current);
        throw new Error(t('docai.problemsTitle'));
      }
      return api.publishDocumentDraft(id, { title: title.trim(), category, visibility, confirmUnchecked: confirm });
    },
    onSuccess: () => {
      refresh();
      void qc.invalidateQueries({ queryKey: ['documents', machineId] });
      void qc.invalidateQueries({ queryKey: ['machine', machineId] });
      onClose();
    },
  });
  const discard = useMutation({
    mutationFn: () => api.deleteDocumentDraft(id),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });

  if (draft.isPending) return <Loading />;
  if (draft.isError) return <ErrorBox error={draft.error} onRetry={() => draft.refetch()} />;
  const d = draft.data;
  const dirty = title.trim() !== d.title || body !== d.body;
  return (
    <section className="panel ai-draft" aria-label={t('docai.review')}>
      <div className="ai-draft-head">
        <h3>
          <span className="badge badge-ai">AI</span> {t('docai.review')}
        </h3>
        <button type="button" className="btn btn-small" onClick={onClose}>
          {t('docai.close')}
        </button>
      </div>
      <p className="muted small">
        {t('docai.model', { model: d.model })}
        {!d.usage && typeof d.costUsd === 'number' && ` · ${t('docai.cost', { cost: d.costUsd.toFixed(2) })}`} · {d.createdBy} · {formatDate(d.createdAt, locale)}
      </p>
      {d.usage && (
        <p>
          <UsageLine usage={d.usage} label={t('usage.draft')} />
        </p>
      )}
      {d.incomplete && (
        <p className="notice notice-warn small">
          <Icon name="warn" /> {t('docai.incomplete')}
        </p>
      )}
      <label className="field">
        <span>{t('docs.col.title')}</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required />
      </label>
      <label className="field">
        <span>{t('docai.body')}</span>
        <textarea className="mono ai-draft-body" value={body} onChange={(e) => setBody(e.target.value)} rows={18} spellCheck />
        <span className="muted small">{t('docai.reviewHint')}</span>
      </label>
      {d.problems.length > 0 && (
        <div className="notice notice-warn small" role="alert">
          <strong>{t('docai.problemsTitle')}</strong>
          <ul>
            {d.problems.map((p, i) => (
              <li key={i}>
                “{p.sentence}” – {t(`docai.reason.${p.reason}` as MessageKey)}
                {p.detail ? ` (${p.detail})` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
      <details className="ai-draft-sources">
        <summary>{t('docai.sources', { n: d.sources.length })}</summary>
        <ul className="plain-list small">
          {d.sources.map((s) => (
            <li key={s.id}>
              <strong>[{s.id}]</strong> {s.title}{' '}
              {s.link && (
                <a href={s.link} target="_blank" rel="noopener">
                  ↗
                </a>
              )}
            </li>
          ))}
        </ul>
      </details>
      {save.isError && <ErrorBox error={save.error} />}
      {save.isSuccess && !dirty && (
        <p className="notice notice-ok small" role="status">
          {t('docai.saved')}
        </p>
      )}
      <div className="row-actions">
        <button type="button" className="btn" disabled={!dirty || !title.trim() || save.isPending} onClick={() => save.mutate()}>
          {t('docai.save')}
        </button>
      </div>

      <fieldset className="field ai-publish">
        <legend>{t('docai.publishTitle')}</legend>
        <div className="form-grid">
          <label className="field">
            <span>{t('docs.col.category')}</span>
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              {aiCategories().map((c) => (
                <option key={c} value={c}>
                  {categoryLabel(t, c)}
                </option>
              ))}
            </select>
          </label>
          <div className="field">
            <span>{t('docs.col.visibility')}</span>
            <div className="seg">
              {(['internal', 'public'] as const).map((v) => (
                <label key={v} className="seg-btn">
                  <input type="radio" name={`vis-${id}`} checked={visibility === v} onChange={() => setVisibility(v)} />
                  {t(v === 'public' ? 'docs.public' : 'docs.internal')}
                </label>
              ))}
            </div>
          </div>
        </div>
        {d.problems.length > 0 && (
          <label className="check">
            <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> {t('docai.confirmUnchecked')}
          </label>
        )}
        {publish.isError && <ErrorBox error={publish.error} />}
        <div className="row-actions">
          <button type="button" className="btn btn-primary" disabled={publish.isPending || !title.trim() || (d.problems.length > 0 && !confirm && !dirty)} onClick={() => publish.mutate()}>
            {t('docai.publish')}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={discard.isPending}
            onClick={() => {
              if (window.confirm(t('docai.discardConfirm'))) discard.mutate();
            }}
          >
            {t('docai.discard')}
          </button>
        </div>
      </fieldset>
    </section>
  );
}
