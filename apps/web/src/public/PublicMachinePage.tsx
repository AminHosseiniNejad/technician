import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { qk } from '../api/hooks';
import { DocLink } from '../documents/DocLink';
import { categoryLabel } from '../documents/DocumentsTab';
import { LanguageSwitch, useI18n } from '../i18n';
import { OfflineBanner } from '../layout/OfflineBanner';
import { formatBytes, formatDate } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';

/**
 * Public QR page (/m/:publicSlug), no login. Shows only what GET /api/public/m/:slug returns:
 * machine identity and public documents. Never code, versions or internal documents.
 */
export function PublicMachinePage() {
  const { t, locale } = useI18n();
  const { publicSlug = '' } = useParams();
  const m = useQuery({ queryKey: qk.publicMachine(publicSlug), queryFn: () => api.publicMachine(publicSlug) });
  return (
    <div className="public-shell">
      <header className="public-top">
        <span className="brand">
          <img src="/icons/icon.svg" alt="" width="24" height="24" /> {t('app.name')}
        </span>
        <LanguageSwitch />
      </header>
      <OfflineBanner />
      <main id="main" className="public-main">
        {m.isPending ? (
          <Loading />
        ) : m.isError ? (
          <ErrorBox error={m.error} onRetry={() => m.refetch()} />
        ) : !m.data ? (
          <p className="notice notice-warn">{t('public.notFound')}</p>
        ) : (
          <>
            <h1>{m.data.name}</h1>
            <p className="muted">{[m.data.site, m.data.line].filter(Boolean).join(' / ')}</p>
            {m.data.serial && (
              <p>
                {t('machine.serial')}: <span className="mono">{m.data.serial}</span>
              </p>
            )}
            <h2>{t('public.documents')}</h2>
            {m.data.documents.length === 0 ? (
              <Empty>{t('public.noDocuments')}</Empty>
            ) : (
              <ul className="public-docs">
                {m.data.documents.map((d) => (
                  <li key={d.id}>
                    <DocLink url={() => api.publicDocumentUrl(publicSlug, d.id)} className="public-doc">
                      <Icon name="doc" />
                      <span>
                        <strong>{d.title}</strong>
                        <span className="muted small">
                          {categoryLabel(t, d.category)} · {formatBytes(d.bytes)} · {formatDate(d.createdAt, locale)}
                        </span>
                      </span>
                    </DocLink>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </main>
      <footer className="public-foot">
        <Link to="/login?next=/" className="small">
          {t('public.staffLogin')}
        </Link>
      </footer>
    </div>
  );
}
