import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { OnlineConfig } from '@technician/api-contract';
import { api } from '../api/client';
import { qk, useVersions } from '../api/hooks';
import { useI18n } from '../i18n';
import { ErrorBox, Icon } from '../util/Status';

/** Admin: connection setup (endpoint, read-only user, sampling, budget, retention). */
export function AdminSetup({ machineId, config }: { machineId: string; config: OnlineConfig | null }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const versions = useVersions(machineId);
  const [enabled, setEnabled] = useState(config?.enabled ?? true);
  const [endpointUrl, setEndpoint] = useState(config?.endpointUrl ?? 'opc.tcp://');
  const [username, setUsername] = useState(config?.username ?? '');
  const [samplingMs, setSampling] = useState(String(config?.samplingMs ?? 1000));
  const [maxItems, setMaxItems] = useState(String(config?.maxItems ?? 200));
  const [retentionDays, setRetention] = useState(String(config?.retentionDays ?? 7));
  const [versionId, setVersionId] = useState(config?.versionId ?? '');
  const [token, setToken] = useState<{ token: string; gatewayId: string } | null>(null);

  const refresh = (c?: OnlineConfig) => {
    if (c) qc.setQueryData(qk.onlineConfig(machineId), { ...c, gatewayToken: undefined });
    void qc.invalidateQueries({ queryKey: qk.online(machineId) });
  };
  const save = useMutation({
    mutationFn: () =>
      api.putOnlineConfig(machineId, {
        enabled,
        endpointUrl: endpointUrl.trim(),
        username: username.trim() || undefined,
        samplingMs: Number(samplingMs),
        maxItems: Number(maxItems),
        retentionDays: Number(retentionDays),
        ...(versionId ? { versionId } : {}),
      }),
    onSuccess: (c) => {
      if (c.gatewayToken) setToken({ token: c.gatewayToken, gatewayId: c.gatewayId });
      refresh(c);
    },
  });
  const rotate = useMutation({
    mutationFn: () => api.rotateGatewayToken(machineId),
    onSuccess: (r) => setToken({ token: r.gatewayToken, gatewayId: config?.gatewayId ?? '' }),
  });
  const del = useMutation({
    mutationFn: () => api.deleteOnlineConfig(machineId),
    onSuccess: () => {
      qc.setQueryData(qk.onlineConfig(machineId), null);
      refresh();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <div className="online-admin">
      {token && <TokenOnce token={token.token} gatewayId={token.gatewayId} onDone={() => setToken(null)} />}
      <form className="form panel" onSubmit={submit} aria-labelledby="online-admin-h">
        <h3 id="online-admin-h" className="h3">
          {config ? t('online.admin.title') : t('online.admin.create')}
        </h3>
        <p className="small muted">{t('online.admin.intro')}</p>
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <span>{t('online.admin.enabled')}</span>
        </label>
        <div className="form-grid">
          <label className="field">
            <span className="field-label">{t('online.admin.endpoint')}</span>
            <input value={endpointUrl} onChange={(e) => setEndpoint(e.target.value)} required pattern="opc\.tcp://.+" placeholder="opc.tcp://192.168.0.1:4840" className="mono" />
            <span className="small muted">{t('online.admin.endpointHelp')}</span>
          </label>
          <label className="field">
            <span className="field-label">{t('online.admin.username')}</span>
            <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
            <span className="small muted">{t('online.admin.passwordNote')}</span>
          </label>
          <label className="field">
            <span className="field-label">{t('online.admin.sampling')}</span>
            <input type="number" min={100} step={100} value={samplingMs} onChange={(e) => setSampling(e.target.value)} required />
          </label>
          <label className="field">
            <span className="field-label">{t('online.admin.maxItems')}</span>
            <input type="number" min={1} max={10000} value={maxItems} onChange={(e) => setMaxItems(e.target.value)} required />
            <span className="small muted">{t('online.admin.maxItemsHelp')}</span>
          </label>
          <label className="field">
            <span className="field-label">{t('online.admin.retention')}</span>
            <input type="number" min={7} max={30} value={retentionDays} onChange={(e) => setRetention(e.target.value)} required />
          </label>
          <label className="field">
            <span className="field-label">{t('online.admin.version')}</span>
            <select value={versionId} onChange={(e) => setVersionId(e.target.value)}>
              <option value="">{t('online.admin.versionLatest')}</option>
              {(versions.data ?? []).map((v) => (
                <option key={v.id} value={v.id}>
                  #{v.seq} {v.label ?? ''}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="small">
          {t('online.status.security')}: <strong>SignAndEncrypt</strong> · {t('online.admin.securityNote')}
        </p>
        {save.isError && <ErrorBox error={save.error} />}
        <div className="row wrap">
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            {config ? t('app.save') : t('online.admin.createBtn')}
          </button>
          {save.isSuccess && !save.isPending && !token && (
            <span className="small" role="status">
              <Icon name="check" /> {t('online.admin.saved')}
            </span>
          )}
        </div>
      </form>
      {config && (
        <section className="panel" aria-labelledby="online-gw-h">
          <h3 id="online-gw-h" className="h3">
            {t('online.admin.gateway')}
          </h3>
          <p className="small">
            {t('online.admin.gatewayId')}: <code className="mono">{config.gatewayId}</code>
          </p>
          <p className="small muted">{t('online.admin.rotateHelp')}</p>
          {rotate.isError && <ErrorBox error={rotate.error} />}
          {del.isError && <ErrorBox error={del.error} />}
          <div className="row wrap">
            <button type="button" className="btn" disabled={rotate.isPending} onClick={() => window.confirm(t('online.admin.rotateConfirm')) && rotate.mutate()}>
              <Icon name="sync" /> {t('online.admin.rotate')}
            </button>
            <button type="button" className="btn btn-danger" disabled={del.isPending} onClick={() => window.confirm(t('online.admin.deleteConfirm')) && del.mutate()}>
              {t('online.admin.delete')}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

/** The gateway token, shown once, with copy button and run instructions. */
function TokenOnce({ token, gatewayId, onDone }: { token: string; gatewayId: string; onDone: () => void }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState<string | null>(null);
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://technician.example.com';
  const run = [
    `GATEWAY_API_URL=${origin}`,
    `GATEWAY_ID=${gatewayId}`,
    `GATEWAY_TOKEN=${token}`,
    `GATEWAY_OPCUA_PASSWORD=<${t('online.token.pwPlaceholder')}>`,
    'npm start -w @technician/gateway',
  ].join('\n');
  const copy = async (what: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch {
      setCopied(null);
    }
  };
  return (
    <section className="notice notice-warn token-once" aria-labelledby="token-h" role="region">
      <Icon name="shield" />
      <div>
        <h3 id="token-h" className="h3">
          {t('online.token.title')}
        </h3>
        <p className="small">{t('online.token.once')}</p>
        <div className="row wrap">
          <input className="mono token-field" readOnly value={token} aria-label={t('online.token.title')} onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="btn btn-small" onClick={() => void copy('token', token)}>
            <Icon name="copy" /> {copied === 'token' ? t('public.copied') : t('online.token.copy')}
          </button>
        </div>
        <p className="small">{t('online.token.run')}</p>
        <pre className="mono small token-run">{run}</pre>
        <div className="row wrap">
          <button type="button" className="btn btn-small" onClick={() => void copy('run', run)}>
            <Icon name="copy" /> {copied === 'run' ? t('public.copied') : t('online.token.copyRun')}
          </button>
          <button type="button" className="btn btn-small btn-primary" onClick={onDone}>
            {t('online.token.done')}
          </button>
        </div>
        <p className="small muted">{t('online.token.runNote')}</p>
      </div>
    </section>
  );
}
