import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { qk, useFeedStatus } from '../api/hooks';
import { useI18n } from '../i18n';
import { formatDateTime } from '../util/format';
import { ErrorBox, Icon, Loading } from '../util/Status';

/** Admin "Livscykeldata": feed status and upload of a signed feed bundle (JSON + .sig). */
export function FeedAdminPage() {
  const { t, locale } = useI18n();
  const feed = useFeedStatus();
  const qc = useQueryClient();
  const [bundle, setBundle] = useState<File | null>(null);
  const [sig, setSig] = useState<File | null>(null);
  const [progress, setProgress] = useState(0);
  const upload = useMutation({
    mutationFn: async () => {
      const signature = (await sig!.text()).trim();
      return api.uploadFeed(bundle!, bundle!.name, signature, setProgress);
    },
    onSuccess: (status) => {
      qc.setQueryData(qk.feed, status);
      void qc.invalidateQueries({ queryKey: qk.lifecycle });
      setBundle(null);
      setSig(null);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (bundle && sig) {
      setProgress(0);
      upload.mutate();
    }
  };
  return (
    <div className="page">
      <h1>{t('nav.lifecycleData')}</h1>
      <p className="muted">{t('feed.intro')}</p>
      <section className="panel" aria-labelledby="feed-status">
        <h2 id="feed-status">{t('feed.status')}</h2>
        {feed.isPending ? (
          <Loading />
        ) : feed.isError ? (
          <ErrorBox error={feed.error} onRetry={() => feed.refetch()} />
        ) : (
          <dl className="kv">
            <dt>{t('feed.builtIn')}</dt>
            <dd>{feed.data.builtInRecords}</dd>
            <dt>{t('feed.bundle')}</dt>
            <dd>
              {feed.data.bundle ? (
                <span>
                  <span className="mono">{feed.data.bundle.version}</span> · {t('feed.created')} {formatDateTime(feed.data.bundle.createdAt, locale)} · {t('feed.uploaded')}{' '}
                  {formatDateTime(feed.data.bundle.uploadedAt, locale)}
                </span>
              ) : (
                t('lc.feedNone')
              )}
            </dd>
            {feed.data.bundle && (
              <>
                <dt>{t('feed.records')}</dt>
                <dd>{feed.data.bundle.records}</dd>
                <dt>{t('feed.key')}</dt>
                <dd className="mono">{feed.data.bundle.keyId}</dd>
              </>
            )}
            <dt>{t('feed.advisories')}</dt>
            <dd>{feed.data.advisories}</dd>
          </dl>
        )}
      </section>
      <form className="panel form" onSubmit={submit} aria-labelledby="feed-upload">
        <h2 id="feed-upload">{t('feed.upload')}</h2>
        <p className="small">{t('feed.uploadHint')}</p>
        <div className="form-grid">
          <label className="field">
            <span>{t('feed.bundleFile')}</span>
            <input type="file" accept=".json,application/json" required onChange={(e) => setBundle(e.target.files?.[0] ?? null)} />
          </label>
          <label className="field">
            <span>{t('feed.sigFile')}</span>
            <input type="file" accept=".sig,.txt,text/plain" required onChange={(e) => setSig(e.target.files?.[0] ?? null)} />
          </label>
        </div>
        {upload.isPending && (
          <div className="progress" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${progress * 100}%` }} />
            <span>{Math.round(progress * 100)} %</span>
          </div>
        )}
        {upload.isError && <ErrorBox error={upload.error} />}
        {upload.isSuccess && (
          <p className="notice notice-ok" role="status">
            <Icon name="check" /> {t('feed.accepted', { version: upload.data.bundle?.version ?? '' })}
          </p>
        )}
        <div className="row">
          <button className="btn btn-primary" disabled={!bundle || !sig || upload.isPending}>
            <Icon name="upload" /> {t('feed.uploadSubmit')}
          </button>
        </div>
      </form>
    </div>
  );
}
