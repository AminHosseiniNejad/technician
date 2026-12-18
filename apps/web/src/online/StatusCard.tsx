import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ConnectionState, OnlineConfig } from '@technician/api-contract';
import { api } from '../api/client';
import { qk, useNodeMappings } from '../api/hooks';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n, type MessageKey } from '../i18n';
import { formatDate, formatDateTime } from '../util/format';
import { ErrorBox, Icon } from '../util/Status';

export const STATE_KEY: Record<ConnectionState, MessageKey> = {
  disabled: 'online.state.disabled',
  'waiting-for-gateway': 'online.state.waiting',
  connecting: 'online.state.connecting',
  connected: 'online.state.connected',
  error: 'online.state.error',
  'stopped-locally': 'online.state.stopped',
};

export function StateBadge({ state }: { state: ConnectionState }) {
  const { t } = useI18n();
  return (
    <span className={`badge conn-state conn-${state}`}>
      <span className="status-dot" aria-hidden="true" /> {t(STATE_KEY[state])}
    </span>
  );
}

/** Status of the gateway connection, certificate pinning, export-vs-online check and load. */
export function StatusCard({ machineId, config }: { machineId: string; config: OnlineConfig }) {
  const { t, locale } = useI18n();
  const isAdmin = useIsAdmin();
  const qc = useQueryClient();
  const s = config.status;
  const cert = s.serverCertificate;
  const nodes = useNodeMappings(machineId, s.missingNodes.length + s.writableNodes.length > 0);
  const approve = useMutation({
    mutationFn: () => api.approveCertificate(machineId, cert!.thumbprint),
    onSuccess: (c) => {
      qc.setQueryData(qk.onlineConfig(machineId), c);
      void qc.invalidateQueries({ queryKey: qk.online(machineId) });
    },
  });
  const revoke = useMutation({
    mutationFn: () => api.approveCertificate(machineId, null),
    onSuccess: (c) => {
      qc.setQueryData(qk.onlineConfig(machineId), c);
      void qc.invalidateQueries({ queryKey: qk.online(machineId) });
    },
  });
  const nodeLabel = (id: string) => {
    const n = nodes.data?.find((x) => x.nodeId === id || x.key === id);
    return n ? `${n.label}` : undefined;
  };
  const onApprove = () => {
    if (cert && window.confirm(t('online.cert.confirm', { thumb: cert.thumbprint }))) approve.mutate();
  };

  return (
    <div className="online-status">
      <section className="panel" aria-labelledby="conn-h">
        <h3 id="conn-h" className="h3">
          {t('online.status.connection')}
        </h3>
        <dl className="kv">
          <dt>{t('online.status.state')}</dt>
          <dd>
            <StateBadge state={s.state} />
          </dd>
          {s.error && (
            <>
              <dt>{t('online.status.error')}</dt>
              <dd>{s.error}</dd>
            </>
          )}
          <dt>{t('online.status.lastSeen')}</dt>
          <dd>{s.lastSeenAt ? formatDateTime(s.lastSeenAt, locale) : t('online.status.never')}</dd>
          <dt>{t('online.status.gatewayVersion')}</dt>
          <dd className="mono">{s.gatewayVersion ?? '—'}</dd>
          <dt>{t('online.protocol.title')}</dt>
          <dd>{t(`online.protocol.${config.protocol ?? 'opcua'}` as MessageKey)}</dd>
          <dt>{t('online.status.endpoint')}</dt>
          <dd className="mono">{config.endpointUrl}</dd>
          <dt>{t('online.status.security')}</dt>
          <dd>{config.securityMode === 'None' ? t('online.status.securityNone') : config.securityMode === 'TLS' ? t('online.status.securityTls') : config.securityMode}</dd>
          <dt>{t('online.status.items')}</dt>
          <dd>{t('online.status.itemsOf', { n: s.subscribedItems, max: config.maxItems ?? 200 })}</dd>
          <dt>{t('online.status.backlog')}</dt>
          <dd>{s.backlog > 0 ? t('online.status.backlogN', { n: s.backlog }) : t('online.status.backlogNone')}</dd>
          <dt>{t('online.status.sampling')}</dt>
          <dd>{t('online.samplingIs', { ms: config.samplingMs ?? 1000 })}</dd>
        </dl>
        {s.overload && (
          <p className="notice notice-warn small">
            <Icon name="warn" /> {t('online.status.overload')}
          </p>
        )}
        {(s.warnings ?? []).map((w) => (
          <p key={w} className="notice notice-warn small">
            <Icon name="warn" /> {w}
          </p>
        ))}
        <p className="small muted">{t('online.samplingNote')}</p>
      </section>

      <section className="panel" aria-labelledby="cert-h">
        <h3 id="cert-h" className="h3">
          {t('online.cert.title')}
        </h3>
        {config.protocol === 's7' ? (
          <p className="small muted">{t('online.cert.noneS7')}</p>
        ) : !cert ? (
          <p className="muted small">{t('online.cert.none')}</p>
        ) : (
          <>
            <dl className="kv">
              <dt>{t('online.cert.subject')}</dt>
              <dd className="mono">{cert.subject}</dd>
              <dt>{t('online.cert.thumbprint')}</dt>
              <dd className="mono hash-full">{cert.thumbprint}</dd>
              <dt>{t('online.cert.expires')}</dt>
              <dd>{formatDate(cert.notAfter, locale)}</dd>
              <dt>{t('online.cert.approval')}</dt>
              <dd>
                {cert.approved ? (
                  <span className="badge badge-ok">
                    <Icon name="check" /> {t('online.cert.approved')}
                  </span>
                ) : (
                  <span className="badge badge-warn">
                    <Icon name="warn" /> {t('online.cert.notApproved')}
                  </span>
                )}
              </dd>
            </dl>
            {s.certificateExpiresSoon && (
              <p className="notice notice-warn small">
                <Icon name="clock" /> {t('online.cert.expiresSoon')}
              </p>
            )}
            {!cert.approved && (
              <div className="notice notice-info small">
                <Icon name="shield" />
                <div>
                  <p>{t('online.cert.pinning')}</p>
                  {isAdmin ? (
                    <button type="button" className="btn btn-primary" onClick={onApprove} disabled={approve.isPending}>
                      <Icon name="check" /> {t('online.cert.approve')}
                    </button>
                  ) : (
                    <p className="muted">{t('online.cert.adminOnly')}</p>
                  )}
                </div>
              </div>
            )}
            {cert.approved && isAdmin && (
              <p className="small">
                <button type="button" className="btn btn-small btn-danger" disabled={revoke.isPending} onClick={() => window.confirm(t('online.cert.revokeConfirm')) && revoke.mutate()}>
                  {t('online.cert.revoke')}
                </button>{' '}
                <span className="muted">{t('online.cert.revokeHelp')}</span>
              </p>
            )}
            {approve.isError && <ErrorBox error={approve.error} />}
            {revoke.isError && <ErrorBox error={revoke.error} />}
          </>
        )}
      </section>

      <section className="panel" aria-labelledby="nodes-h">
        <h3 id="nodes-h" className="h3">
          {t('online.nodes.title')}
        </h3>
        {s.missingNodes.length === 0 ? (
          <p className="small">
            <Icon name="check" /> {t('online.nodes.allFound')}
          </p>
        ) : (
          <>
            <p className="small">{t('online.nodes.missing', { n: s.missingNodes.length })}</p>
            <ul className="node-list">
              {s.missingNodes.map((n) => (
                <li key={n}>
                  {nodeLabel(n) && <strong>{nodeLabel(n)}</strong>} <code className="mono small">{n}</code>
                </li>
              ))}
            </ul>
          </>
        )}
        {s.writableNodes.length > 0 && (
          <div className="notice notice-warn small">
            <Icon name="warn" />
            <div>
              <p>
                <strong>{t('online.nodes.writableTitle', { n: s.writableNodes.length })}</strong> {t('online.nodes.writable')}
              </p>
              <ul className="node-list">
                {s.writableNodes.map((n) => (
                  <li key={n}>
                    {nodeLabel(n) && <strong>{nodeLabel(n)}</strong>} <code className="mono small">{n}</code>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
