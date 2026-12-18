import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { brandingKey, useBranding } from '../branding/Brand';
import { useT } from '../i18n';
import { ErrorBox, Icon, Loading } from '../util/Status';

const ACCEPT = 'image/png,image/jpeg,image/svg+xml,image/webp,image/gif';

/** Admin: the customer company's name and logo, shown on the login page and in the top bar for everyone. */
export function BrandingPage() {
  const t = useT();
  const qc = useQueryClient();
  const branding = useBranding();
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [fileKey, setFileKey] = useState(0);

  useEffect(() => {
    if (branding.data) setName(branding.data.companyName ?? '');
  }, [branding.data]);
  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const done = (b: Awaited<ReturnType<typeof api.getBranding>>) => {
    qc.setQueryData(brandingKey, b);
    setFile(null);
    setFileKey((k) => k + 1);
  };
  const save = useMutation({ mutationFn: () => api.saveBranding({ companyName: name, logo: file ?? undefined }), onSuccess: done });
  const remove = useMutation({ mutationFn: () => api.removeBrandingLogo(), onSuccess: done });

  if (branding.isPending) return <Loading />;
  if (branding.isError) return <ErrorBox error={branding.error} onRetry={() => branding.refetch()} />;
  const current = branding.data;
  const shown = preview ?? current.logoUrl;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const askRemove = () => {
    if (window.confirm(t('branding.removeConfirm'))) remove.mutate();
  };

  return (
    <div className="page branding-page">
      <h1>{t('branding.title')}</h1>
      <p className="muted">{t('branding.intro')}</p>
      <section className="panel">
        <h2>{t('branding.preview')}</h2>
        <div className="branding-preview">
          <div className="topbar branding-preview-bar" aria-hidden="true">
            <span className="brand">
              <span className="brand-inner brand-customer brand-topbar">
                {shown ? <img className="brand-logo" src={shown} alt="" /> : name ? <span className="brand-company">{name}</span> : <img src="/icons/icon.svg" alt="" width={28} height={28} />}
                <span className="brand-product">{t('app.name')}</span>
              </span>
            </span>
          </div>
          {!shown && <p className="muted small">{t('branding.noLogo')}</p>}
        </div>
      </section>
      <section className="panel">
        <h2>{t('branding.edit')}</h2>
        <form className="form narrow-form" onSubmit={submit}>
          <label className="field">
            <span>{t('branding.company')}</span>
            <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder={t('branding.companyPh')} />
          </label>
          <label className="field">
            <span>{t('branding.logo')}</span>
            <input key={fileKey} type="file" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
          <p className="muted small">{t('branding.logoHelp')}</p>
          {(save.isError || remove.isError) && <ErrorBox error={(save.error ?? remove.error)!} />}
          <div className="row wrap">
            <button className="btn btn-primary" disabled={save.isPending}>
              <Icon name="check" /> {t('branding.save')}
            </button>
            {current.logoUrl && (
              <button type="button" className="btn" onClick={askRemove} disabled={remove.isPending}>
                {t('branding.remove')}
              </button>
            )}
          </div>
        </form>
      </section>
    </div>
  );
}
