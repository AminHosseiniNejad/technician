import { useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { DocumentVisibility } from '@technician/api-contract';
import { api } from '../api/client';
import { useT } from '../i18n';
import { ErrorBox, Icon } from '../util/Status';
import { CATEGORIES, categoryLabel } from './DocumentsTab';

export function UploadDocument({ machineId }: { machineId: string }) {
  const t = useT();
  const qc = useQueryClient();
  const formRef = useRef<HTMLFormElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<string>('manual');
  const [visibility, setVisibility] = useState<DocumentVisibility>('internal');
  const [aiGenerated, setAiGenerated] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const upload = useMutation({
    mutationFn: () => api.uploadDocument(machineId, { file: file!, title: title.trim(), category, visibility, aiGenerated }, setProgress),
    onSuccess: () => {
      setFile(null);
      setTitle('');
      setAiGenerated(false);
      formRef.current?.reset();
      void qc.invalidateQueries({ queryKey: ['documents', machineId] });
      void qc.invalidateQueries({ queryKey: ['machine', machineId] });
      void qc.invalidateQueries({ queryKey: ['machines'] });
    },
    onSettled: () => setProgress(null),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (file && title.trim()) upload.mutate();
  };
  return (
    <details className="panel upload">
      <summary>{t('docs.upload')}</summary>
      <form ref={formRef} className="form" onSubmit={submit}>
        <p className="notice notice-info small">
          <Icon name="warn" /> {t('docs.publicExplain')}
        </p>
        <label className="field">
          <span>{t('docs.file')}</span>
          <input
            type="file"
            required
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setFile(f);
              if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, ''));
              upload.reset();
            }}
          />
        </label>
        <div className="form-grid">
          <label className="field">
            <span>{t('docs.col.title')}</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} />
          </label>
          <label className="field">
            <span>{t('docs.col.category')}</span>
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {categoryLabel(t, c)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <fieldset className="field">
          <legend>{t('docs.col.visibility')}</legend>
          <div className="seg">
            {(['internal', 'public'] as const).map((v) => (
              <label key={v} className="seg-btn">
                <input type="radio" name="visibility" checked={visibility === v} onChange={() => setVisibility(v)} />
                {t(v === 'public' ? 'docs.public' : 'docs.internal')}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="check">
          <input type="checkbox" checked={aiGenerated} onChange={(e) => setAiGenerated(e.target.checked)} /> {t('docai.uploadAi')}
        </label>
        <p className="muted small">{t('docai.uploadAiHint')}</p>
        {progress !== null && (
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
            <div style={{ width: `${progress * 100}%` }} />
            <span>{Math.round(progress * 100)} %</span>
          </div>
        )}
        {upload.isError && <ErrorBox error={upload.error} />}
        {upload.isSuccess && (
          <p className="notice notice-ok" role="status">
            {t('docs.uploaded')}
          </p>
        )}
        <button className="btn btn-primary" disabled={!file || !title.trim() || upload.isPending}>
          {t('docs.uploadSubmit')}
        </button>
      </form>
    </details>
  );
}
