import { useParams } from 'react-router-dom';
import { api } from '../api/client';
import { useDocuments } from '../api/hooks';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n, type MessageKey } from '../i18n';
import { formatBytes, formatDate } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { AiDocuments } from './AiDocuments';
import { DocLink } from './DocLink';
import { UploadDocument } from './UploadDocument';

export const CATEGORIES = ['manual', 'circuit-diagram', 'doc', 'handover-report', 'other'] as const;

export function categoryLabel(t: (k: MessageKey) => string, c: string): string {
  if (c === 'loop-check') return t('docs.cat.loop-check');
  return (CATEGORIES as readonly string[]).includes(c) ? t(`docs.cat.${c as (typeof CATEGORIES)[number]}`) : c;
}

export function DocumentsTab() {
  const { t, locale } = useI18n();
  const { machineId = '' } = useParams();
  const docs = useDocuments(machineId);
  const admin = useIsAdmin();
  return (
    <div className="page-section">
      {admin && <UploadDocument machineId={machineId} />}
      {admin && <AiDocuments machineId={machineId} />}
      <h2>{t('docs.title')}</h2>
      {docs.isPending ? (
        <Loading />
      ) : docs.isError ? (
        <ErrorBox error={docs.error} onRetry={() => docs.refetch()} />
      ) : docs.data.length === 0 ? (
        <Empty>{t('docs.empty')}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table table-cards">
            <thead>
              <tr>
                <th scope="col">{t('docs.col.title')}</th>
                <th scope="col">{t('docs.col.category')}</th>
                <th scope="col">{t('docs.col.visibility')}</th>
                <th scope="col">{t('docs.col.version')}</th>
                <th scope="col">{t('docs.col.size')}</th>
                <th scope="col">{t('docs.col.date')}</th>
              </tr>
            </thead>
            <tbody>
              {docs.data.map((d) => (
                <tr key={d.id}>
                  <td data-label={t('docs.col.title')}>
                    <DocLink url={() => api.documentFileUrl(d.id)} className="doc-link">
                      <Icon name="doc" /> {d.title}
                    </DocLink>
                    {d.aiGenerated && (
                      <span
                        className="badge badge-ai"
                        title={d.aiModel ? t('docai.badgeDetail', { model: d.aiModel, reviewer: d.reviewedBy ?? '-' }) : t('docai.badgeTitle')}
                        aria-label={t('docai.badgeTitle')}
                      >
                        AI
                      </span>
                    )}
                    <div className="muted small mono">{d.fileName}</div>
                  </td>
                  <td data-label={t('docs.col.category')}>{categoryLabel(t, d.category)}</td>
                  <td data-label={t('docs.col.visibility')}>
                    <span className={`badge vis-${d.visibility}`}>{t(d.visibility === 'public' ? 'docs.public' : 'docs.internal')}</span>
                  </td>
                  <td data-label={t('docs.col.version')}>v{d.version}</td>
                  <td data-label={t('docs.col.size')}>{formatBytes(d.bytes)}</td>
                  <td data-label={t('docs.col.date')}>{formatDate(d.createdAt, locale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
