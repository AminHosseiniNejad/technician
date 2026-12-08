import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, isApiError, type UploadFile } from '../api/client';
import { useT } from '../i18n';
import { ErrorBox } from '../util/Status';

type Mode = 'files' | 'folder' | 'zip';

export function UploadVersion({ machineId }: { machineId: string }) {
  const t = useT();
  const qc = useQueryClient();
  const [mode, setMode] = useState<Mode>('files');
  const [files, setFiles] = useState<UploadFile[]>([]);
  const [label, setLabel] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    // React has no typed prop for directory picking; set the attributes directly.
    folderRef.current?.setAttribute('webkitdirectory', '');
    folderRef.current?.setAttribute('directory', '');
  }, [mode]);

  const upload = useMutation({
    mutationFn: () => api.uploadVersion(machineId, files, label.trim() || undefined, setProgress),
    onSuccess: (v) => {
      setDone(v.seq);
      setFiles([]);
      setLabel('');
      formRef.current?.reset();
      void qc.invalidateQueries({ queryKey: ['versions', machineId] });
      void qc.invalidateQueries({ queryKey: ['machine', machineId] });
      void qc.invalidateQueries({ queryKey: ['machines'] });
    },
    onSettled: () => setProgress(null),
  });

  const pick = (list: FileList | null) => {
    setDone(null);
    upload.reset();
    setFiles([...(list ?? [])].map((f) => ({ file: f, name: f.webkitRelativePath || f.name })));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (files.length) upload.mutate();
  };

  return (
    <details className="panel upload">
      <summary>{t('versions.upload')}</summary>
      <form ref={formRef} className="form" onSubmit={submit}>
        <p className="muted small">{t('versions.uploadHint')}</p>
        <div className="seg" role="radiogroup">
          {(['files', 'folder', 'zip'] as const).map((m) => (
            <label key={m} className="seg-btn">
              <input type="radio" name="upload-mode" checked={mode === m} onChange={() => (setMode(m), setFiles([]))} />
              {t(m === 'files' ? 'versions.files' : m === 'folder' ? 'versions.folder' : 'versions.zip')}
            </label>
          ))}
        </div>
        {mode === 'files' && <input type="file" multiple onChange={(e) => pick(e.target.files)} />}
        {mode === 'folder' && <input type="file" ref={folderRef} multiple onChange={(e) => pick(e.target.files)} />}
        {mode === 'zip' && <input type="file" accept=".zip,application/zip" onChange={(e) => pick(e.target.files)} />}
        {files.length > 0 && <p className="small">{t('versions.selected', { n: files.length })}</p>}
        <label className="field">
          <span>{t('versions.label')}</span>
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} />
        </label>
        {progress !== null && (
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
            <div style={{ width: `${progress * 100}%` }} />
            <span>{t('versions.uploading', { p: Math.round(progress * 100) })}</span>
          </div>
        )}
        {upload.isError &&
          (isApiError(upload.error, 409) ? (
            <p className="notice notice-warn" role="alert">
              {t('versions.conflict')}
            </p>
          ) : (
            <ErrorBox error={upload.error} />
          ))}
        {done !== null && (
          <p className="notice notice-ok" role="status">
            {t('versions.uploaded', { n: done })}
          </p>
        )}
        <button className="btn btn-primary" disabled={!files.length || upload.isPending}>
          {t('versions.uploadSubmit')}
        </button>
      </form>
    </details>
  );
}
