import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { api } from '../api/client';
import { qk } from '../api/hooks';
import { useI18n } from '../i18n';
import { formatDateTime } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';

const LIMIT = 100;

export function AuditPage() {
  const { t, locale } = useI18n();
  const events = useInfiniteQuery({
    queryKey: qk.audit,
    queryFn: ({ pageParam }) => api.listAudit({ limit: LIMIT, before: pageParam }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.length < LIMIT ? undefined : last[last.length - 1]!.seq),
  });
  const verify = useMutation({ mutationFn: () => api.verifyAudit() });
  const rows = events.data?.pages.flat() ?? [];

  return (
    <div className="page">
      <div className="page-head">
        <h1>{t('audit.title')}</h1>
        <button type="button" className="btn btn-primary" onClick={() => verify.mutate()} disabled={verify.isPending}>
          <Icon name="lock" /> {verify.isPending ? t('audit.verifying') : t('audit.verify')}
        </button>
      </div>
      <p className="muted">{t('audit.intro')}</p>
      {verify.isError && <ErrorBox error={verify.error} />}
      {verify.data &&
        (verify.data.ok ? (
          <div className="notice notice-ok" role="status">
            <Icon name="check" />
            <div>
              <strong>{t('audit.ok', { n: verify.data.events })}</strong>
              <div className="small">
                {t('audit.lastHash')}: <span className="mono hash">{verify.data.lastHash}</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="notice notice-error" role="alert">
            <Icon name="warn" />
            <strong>{t('audit.broken', { seq: verify.data.brokenAt ?? '?' })}</strong>
          </div>
        ))}

      {events.isPending ? (
        <Loading />
      ) : events.isError ? (
        <ErrorBox error={events.error} onRetry={() => events.refetch()} />
      ) : rows.length === 0 ? (
        <Empty>{t('audit.empty')}</Empty>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table table-cards audit-table">
              <thead>
                <tr>
                  <th scope="col">{t('audit.col.seq')}</th>
                  <th scope="col">{t('audit.col.at')}</th>
                  <th scope="col">{t('audit.col.user')}</th>
                  <th scope="col">{t('audit.col.action')}</th>
                  <th scope="col">{t('audit.col.summary')}</th>
                  <th scope="col">{t('audit.col.hash')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.seq} className={verify.data?.brokenAt !== undefined && e.seq >= verify.data.brokenAt ? 'is-broken' : undefined}>
                    <td data-label={t('audit.col.seq')} className="mono">
                      {e.seq}
                    </td>
                    <td data-label={t('audit.col.at')}>{formatDateTime(e.at, locale)}</td>
                    <td data-label={t('audit.col.user')}>{e.userName}</td>
                    <td data-label={t('audit.col.action')} className="mono small">
                      {e.action}
                    </td>
                    <td data-label={t('audit.col.summary')}>{e.summary}</td>
                    <td data-label={t('audit.col.hash')} className="mono small" title={e.hash}>
                      {e.hash.slice(0, 12)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {events.hasNextPage && (
            <button type="button" className="btn btn-block" onClick={() => void events.fetchNextPage()} disabled={events.isFetchingNextPage}>
              {events.isFetchingNextPage ? t('app.loading') : t('audit.more')}
            </button>
          )}
        </>
      )}
    </div>
  );
}
