import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PublicMachineR1 } from '@technician/api-contract';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { qk } from '../api/hooks';
import { DocLink } from '../documents/DocLink';
import { categoryLabel } from '../documents/DocumentsTab';
import { LanguageSwitch, useI18n } from '../i18n';
import { OfflineBanner } from '../layout/OfflineBanner';
import { formatBytes, formatDate } from '../util/format';
import { openUrl } from '../util/download';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';

/**
 * Public QR page (/m/:publicSlug), no login. Shows only what GET /api/public/m/:slug returns:
 * machine identity, nameplate and declaration-of-conformity data, contact, public documents with
 * hashes, and the hardware SBOM when the owner made it public. Never code, versions or internal documents.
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
            <Nameplate m={m.data} />
            <Declaration m={m.data} locale={locale} />
            <Contact m={m.data} />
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
                        {d.aiGenerated && (
                          <span className="badge badge-ai" title={t('docai.badgeTitle')}>
                            AI
                          </span>
                        )}
                        <span className="muted small">
                          {categoryLabel(t, d.category)}
                          {d.version !== undefined && ` · ${t('docs.col.version')} ${d.version}`} · {formatBytes(d.bytes)} · {formatDate(d.createdAt, locale)}
                        </span>
                      </span>
                    </DocLink>
                    {d.sha256 && <HashLine hash={d.sha256} />}
                  </li>
                ))}
              </ul>
            )}
            {m.data.hasSbom && (
              <>
                <h2>{t('public.sbom')}</h2>
                <p className="small muted">{t('public.sbomHint')}</p>
                <button type="button" className="btn" onClick={() => openUrl(api.publicSbomUrl(publicSlug))}>
                  <Icon name="download" /> {t('public.sbomOpen')}
                </button>
              </>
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

type Pub = PublicMachineR1;

function Nameplate({ m }: { m: Pub }) {
  const { t } = useI18n();
  const c = m.compliance ?? {};
  return (
    <section className="panel nameplate" aria-labelledby="pub-np">
      <h2 id="pub-np">{t('public.nameplate')}</h2>
      <dl className="kv">
        {c.manufacturer && (
          <>
            <dt>{t('comp.manufacturer')}</dt>
            <dd>{c.manufacturer}</dd>
          </>
        )}
        {c.manufacturerAddress && (
          <>
            <dt>{t('comp.address')}</dt>
            <dd className="pre-line">{c.manufacturerAddress}</dd>
          </>
        )}
        {c.model && (
          <>
            <dt>{t('comp.model')}</dt>
            <dd>{c.model}</dd>
          </>
        )}
        {c.yearOfConstruction !== undefined && (
          <>
            <dt>{t('comp.year')}</dt>
            <dd>{c.yearOfConstruction}</dd>
          </>
        )}
        {m.serial && (
          <>
            <dt>{t('machines.serial')}</dt>
            <dd className="mono">{m.serial}</dd>
          </>
        )}
        {c.ceMarked !== undefined && (
          <>
            <dt>{t('comp.ce')}</dt>
            <dd>
              {c.ceMarked ? (
                <span className="badge ce-mark">
                  <Icon name="check" /> CE
                </span>
              ) : (
                t('comp.no')
              )}
            </dd>
          </>
        )}
      </dl>
    </section>
  );
}

function Declaration({ m, locale }: { m: Pub; locale: string }) {
  const { t } = useI18n();
  const d = m.compliance?.doc;
  if (!d || (!d.directives.length && !d.standards.length)) return null;
  return (
    <section className="panel" aria-labelledby="pub-doc">
      <h2 id="pub-doc">{t('comp.doc')}</h2>
      {d.directives.length > 0 && (
        <>
          <h3>{t('comp.directives')}</h3>
          <ul>
            {d.directives.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </>
      )}
      {d.standards.length > 0 && (
        <>
          <h3>{t('comp.standards')}</h3>
          <ul>
            {d.standards.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </>
      )}
      <dl className="kv">
        {(d.place || d.date) && (
          <>
            <dt>{t('comp.placeDate')}</dt>
            <dd>{[d.place, formatDate(d.date, locale)].filter(Boolean).join(', ')}</dd>
          </>
        )}
        {d.signatoryRole && (
          <>
            <dt>{t('comp.signatoryRole')}</dt>
            <dd>{d.signatoryRole}</dd>
          </>
        )}
      </dl>
      <p className="small muted">{t('public.docNote')}</p>
    </section>
  );
}

function Contact({ m }: { m: Pub }) {
  const { t } = useI18n();
  const c = m.compliance ?? {};
  if (!c.contactEmail && !c.contactPhone) return null;
  return (
    <section className="panel" aria-labelledby="pub-contact">
      <h2 id="pub-contact">{t('comp.contact')}</h2>
      <div className="row">
        {c.contactEmail && (
          <a className="btn" href={`mailto:${c.contactEmail}`}>
            {c.contactEmail}
          </a>
        )}
        {c.contactPhone && (
          <a className="btn" href={`tel:${c.contactPhone.replace(/[^+\d]/g, '')}`}>
            {c.contactPhone}
          </a>
        )}
      </div>
    </section>
  );
}

function HashLine({ hash }: { hash: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(hash);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the full hash is in the details below */
    }
  };
  return (
    <div className="hash-line small">
      <details>
        <summary>
          SHA-256 <span className="mono">{hash.slice(0, 12)}…</span>
        </summary>
        <code className="mono hash-full">{hash}</code>
      </details>
      <button type="button" className="btn btn-small" onClick={() => void copy()} aria-label={t('public.copyHash')}>
        <Icon name={copied ? 'check' : 'copy'} /> {copied ? t('public.copied') : t('public.copy')}
      </button>
    </div>
  );
}
