/**
 * R4 F6: maintenance annex tab. Lists drafts; shows one with its fixed tables, AI paragraphs (marked, with their
 * sources and check problems) and people-only sections; edit, send for review, and sign with the password.
 */
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AnnexRole, AnnexSection, MaintenanceAnnex } from '@technician/api-contract';
import { api } from '../api/client';
import { useUser } from '../auth/AuthContext';
import { useI18n, type MessageKey } from '../i18n';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';

const ROLES: AnnexRole[] = ['author', 'technical', 'safety', 'approver'];

export function AnnexTab() {
  const { t, locale } = useI18n();
  const { machineId = '', versionId, annexId } = useParams();
  const user = useUser();
  const qc = useQueryClient();
  const base = versionId ? `/machines/${machineId}/versions/${versionId}/annex` : `/machines/${machineId}/annex`;
  const list = useQuery({ queryKey: ['annexes', machineId], queryFn: () => api.listAnnexes(machineId) });
  const [lang, setLang] = useState<'sv' | 'en'>(locale);
  const create = useMutation({
    mutationFn: () => api.createAnnex(machineId, { language: lang, versionId }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['annexes', machineId] }),
  });

  if (annexId) return <AnnexView id={annexId} back={base} />;
  return (
    <section className="annex-tab">
      <p className="muted small">{t('annex.intro')}</p>
      {user?.role !== 'viewer' && (
        <div className="row wrap">
          <label className="field inline">
            <span>{t('annex.language')}</span>
            <select value={lang} onChange={(e) => setLang(e.target.value as 'sv' | 'en')}>
              <option value="sv">{t('lang.sv')}</option>
              <option value="en">{t('lang.en')}</option>
            </select>
          </label>
          <button className="btn btn-primary" disabled={create.isPending} onClick={() => create.mutate()}>
            <Icon name="plus" /> {create.isPending ? t('annex.drafting') : t('annex.new')}
          </button>
        </div>
      )}
      {create.isError && <ErrorBox error={create.error} />}
      {create.data && (
        <p>
          <Link to={`${base}/${create.data.id}`}>{t('annex.openNew')}</Link>
        </p>
      )}
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorBox error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data.length ? (
        <Empty>{t('annex.none')}</Empty>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>{t('annex.created')}</th>
              <th>{t('annex.version')}</th>
              <th>{t('annex.language')}</th>
              <th>{t('annex.status')}</th>
            </tr>
          </thead>
          <tbody>
            {list.data.map((a) => (
              <tr key={a.id}>
                <td>
                  <Link to={`${base}/${a.id}`}>{new Date(a.createdAt).toLocaleString()}</Link> <span className="small muted">{a.createdBy}</span>
                </td>
                <td>v{a.versionSeq}</td>
                <td>{a.language.toUpperCase()}</td>
                <td>
                  {t(`annex.st.${a.status}` as MessageKey)}
                  {a.stale && <span className="badge warn"> {t('annex.stale')}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function AnnexView({ id, back }: { id: string; back: string }) {
  const { t } = useI18n();
  const user = useUser();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['annex', id], queryFn: () => api.getAnnex(id) });
  const set = (a: MaintenanceAnnex) => {
    qc.setQueryData(['annex', id], a);
    qc.invalidateQueries({ queryKey: ['annexes', a.machineId] });
  };
  const submit = useMutation({ mutationFn: () => api.submitAnnex(id), onSuccess: set });
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const a = q.data;
  const editable = user?.role !== 'viewer' && (a.status === 'draft' || a.status === 'rejected');
  return (
    <section className="annex-view">
      <div className="row wrap">
        <Link to={back}>← {t('annex.all')}</Link>
        <strong>{t(`annex.st.${a.status}` as MessageKey)}</strong>
        <span className="muted small">
          v{a.versionSeq} · {a.language.toUpperCase()} · {a.createdBy}
        </span>
        <a className="btn btn-small" href={api.annexHtmlUrl(a.id)} target="_blank" rel="noopener">
          <Icon name="print" /> {t('annex.print')}
        </a>
        {a.status === 'draft' && user?.role !== 'viewer' && (
          <button className="btn btn-primary btn-small" disabled={submit.isPending} onClick={() => submit.mutate()}>
            {t('annex.submit')}
          </button>
        )}
      </div>
      {a.stale && <p className="ai-unverified">{t('annex.staleLong')}</p>}
      {a.aiGenerated && (
        <p className="ai-notice small" role="note">
          <Icon name="warn" /> {t('annex.aiNotice', { model: a.model ?? 'AI' })}
        </p>
      )}
      {submit.isError && <ErrorBox error={submit.error} />}
      {a.sections.map((s, i) => (
        <SectionView key={s.id} n={i + 1} s={s} annex={a} editable={editable && s.kind !== 'fixed'} onSaved={set} />
      ))}
      <Signatures annex={a} onSigned={set} />
    </section>
  );
}

function SectionView({ n, s, annex, editable, onSaved }: { n: number; s: AnnexSection; annex: MaintenanceAnnex; editable: boolean; onSaved: (a: MaintenanceAnnex) => void }) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const save = useMutation({
    // paragraphs are separated by a blank line; an unchanged paragraph keeps its origin and sources on the server
    mutationFn: () => api.saveAnnexSection(annex.id, s.id, text.split(/\n\s*\n/).map((p) => ({ text: p.trim() })).filter((p) => p.text)),
    onSuccess: (a) => {
      setEditing(false);
      onSaved(a);
    },
  });
  const start = () => {
    setText(s.paragraphs.map((p) => p.text).join('\n\n'));
    setEditing(true);
  };
  return (
    <section className={`annex-section kind-${s.kind}`}>
      <h3 className="h4">
        {n}. {s.title}
        {s.kind === 'manual' && <span className="badge"> {t('annex.manual')}</span>}
        {s.kind === 'ai' && <span className="badge"> {t('annex.aiDraft')}</span>}
      </h3>
      {s.note && <p className="small muted">{s.note}</p>}
      {s.table && (
        <details open={s.table.rows.length <= 12}>
          <summary className="small">{t('annex.rows', { n: s.table.rows.length })}</summary>
          <div className="table-wrap">
            <table className="table small">
              <thead>
                <tr>
                  {s.table.columns.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {s.table.rows.map((r, i) => (
                  <tr key={i}>
                    {r.map((c, j) => (
                      <td key={j}>{c}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {editing ? (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <textarea className="annex-edit" rows={Math.min(Math.max(text.split('\n').length + 2, 4), 20)} value={text} onChange={(e) => setText(e.target.value)} />
          <p className="small muted">{t('annex.editHint')}</p>
          <div className="row">
            <button className="btn btn-primary btn-small" disabled={save.isPending}>
              {t('app.save')}
            </button>
            <button type="button" className="btn btn-small" onClick={() => setEditing(false)}>
              {t('app.cancel')}
            </button>
          </div>
          {save.isError && <ErrorBox error={save.error} />}
        </form>
      ) : (
        <>
          {s.paragraphs.map((p, i) => (
            <div key={i} className={`annex-p ${p.origin}${p.safety ? ' safety' : ''}${p.problems?.length ? ' problem' : ''}`}>
              {p.origin === 'ai' && <span className="badge">AI</span>} {p.safety && <span title={t('annex.safety')}>⚠</span>} {p.text}
              {p.sources.length > 0 && <span className="small muted"> [{p.sources.join(', ')}]</span>}
              {p.editedBy && <span className="small muted"> · {t('annex.editedBy', { name: p.editedBy })}</span>}
              {p.problems?.map((x) => (
                <div key={x} className="small danger">
                  {x}
                </div>
              ))}
            </div>
          ))}
          {!s.paragraphs.length && s.kind !== 'fixed' && <p className="small muted">{t('annex.empty')}</p>}
          {editable && (
            <button className="btn btn-small" onClick={start}>
              {t('annex.edit')}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function Signatures({ annex, onSigned }: { annex: MaintenanceAnnex; onSigned: (a: MaintenanceAnnex) => void }) {
  const { t } = useI18n();
  const user = useUser();
  const open = ROLES.filter((r) => !annex.signatures.some((s) => s.role === r));
  const [role, setRole] = useState<AnnexRole>(open[0] ?? 'author');
  const [decision, setDecision] = useState<'approve' | 'reject'>('approve');
  const [comment, setComment] = useState('');
  const [password, setPassword] = useState('');
  const sign = useMutation({
    mutationFn: () => api.signAnnex(annex.id, { role, decision, comment: comment || undefined, password }),
    onSuccess: (a) => {
      setPassword('');
      setComment('');
      onSigned(a);
    },
  });
  return (
    <section className="annex-section">
      <h3 className="h4">{t('annex.review')}</h3>
      <table className="table small">
        <tbody>
          {ROLES.map((r) => {
            const s = annex.signatures.find((x) => x.role === r);
            return (
              <tr key={r}>
                <th>{t(`annex.role.${r}` as MessageKey)}</th>
                <td>{s ? `${s.displayName} · ${t(s.decision === 'approve' ? 'annex.approved' : 'annex.rejected')} · ${new Date(s.signedAt).toLocaleString()}${s.comment ? ` · ${s.comment}` : ''}` : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {annex.documentId && (
        <p className="small">
          <Link to={`/machines/${annex.machineId}/documents`}>{t('annex.storedDoc')}</Link>
        </p>
      )}
      {annex.status === 'in-review' && user?.role !== 'viewer' && open.length > 0 && (
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            sign.mutate();
          }}
        >
          <label className="field">
            <span>{t('annex.signAs')}</span>
            <select value={role} onChange={(e) => setRole(e.target.value as AnnexRole)}>
              {open.map((r) => (
                <option key={r} value={r}>
                  {t(`annex.role.${r}` as MessageKey)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t('annex.decision')}</span>
            <select value={decision} onChange={(e) => setDecision(e.target.value as 'approve' | 'reject')}>
              <option value="approve">{t('annex.approve')}</option>
              <option value="reject">{t('annex.reject')}</option>
            </select>
          </label>
          <label className="field">
            <span>{t('annex.comment')}</span>
            <input value={comment} onChange={(e) => setComment(e.target.value)} required={decision === 'reject'} />
          </label>
          <label className="field">
            <span>{t('annex.password')}</span>
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <p className="small muted">{t('annex.signHint')}</p>
          <button className="btn btn-primary" disabled={sign.isPending}>
            {t('annex.sign')}
          </button>
          {sign.isError && <ErrorBox error={sign.error} />}
        </form>
      )}
    </section>
  );
}
