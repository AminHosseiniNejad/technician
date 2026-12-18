import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { OnlineConfig, OnlineProtocol } from '@technician/api-contract';
import { api } from '../api/client';
import { qk, useVersions } from '../api/hooks';
import { useI18n, type MessageKey } from '../i18n';
import { ErrorBox, Icon } from '../util/Status';

export const PROTOCOLS: { id: OnlineProtocol; label: MessageKey; help: MessageKey }[] = [
  { id: 'opcua', label: 'online.protocol.opcua', help: 'online.protocol.opcuaHelp' },
  { id: 'webapi', label: 'online.protocol.webapi', help: 'online.protocol.webapiHelp' },
  { id: 's7', label: 'online.protocol.s7', help: 'online.protocol.s7Help' },
];

const DEFAULT_URL: Record<OnlineProtocol, string> = { opcua: 'opc.tcp://', webapi: 'https://', s7: '' };

/** s7://host[:port]?rack=&slot= <-> fields. */
function parseS7(url: string): { host: string; rack: string; slot: string } {
  const m = /^s7:\/\/([^/?#]+)\/?(?:\?(.*))?$/.exec(url);
  if (!m) return { host: '', rack: '0', slot: '1' };
  const q = new URLSearchParams(m[2] ?? '');
  return { host: m[1]!, rack: q.get('rack') ?? '0', slot: q.get('slot') ?? '1' };
}

/** Admin: connection setup (protocol, endpoint, read-only user, sampling, budget, retention). */
export function AdminSetup({ machineId, config }: { machineId: string; config: OnlineConfig | null }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const versions = useVersions(machineId);
  const [enabled, setEnabled] = useState(config?.enabled ?? true);
  const [protocol, setProtocol] = useState<OnlineProtocol>(config?.protocol ?? 'opcua');
  const [endpointUrl, setEndpoint] = useState(config?.endpointUrl ?? 'opc.tcp://');
  const s7Init = parseS7(config?.protocol === 's7' ? config.endpointUrl : '');
  const [s7Host, setS7Host] = useState(s7Init.host);
  const [s7Rack, setS7Rack] = useState(s7Init.rack);
  const [s7Slot, setS7Slot] = useState(s7Init.slot);
  const [ackUnencrypted, setAck] = useState(false);
  const needsAck = protocol === 's7' && config?.protocol !== 's7';
  const chooseProtocol = (p: OnlineProtocol) => {
    setProtocol(p);
    if (p !== 's7') setEndpoint(config?.protocol === p ? config.endpointUrl : DEFAULT_URL[p]);
  };
  const url = protocol === 's7' ? `s7://${s7Host.trim()}?rack=${Number(s7Rack) || 0}&slot=${Number(s7Slot) || 0}` : endpointUrl.trim();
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
        protocol,
        endpointUrl: url,
        username: protocol === 's7' ? undefined : username.trim() || undefined,
        ...(needsAck ? { acknowledgeUnencrypted: ackUnencrypted } : {}),
        samplingMs: Number(samplingMs),
        maxItems: Number(maxItems),
        retentionDays: Number(retentionDays),
        ...(versionId ? { versionId } : {}),
      }),
    onSuccess: (c) => {
      if (c.gatewayToken) setToken({ token: c.gatewayToken, gatewayId: c.gatewayId });
      setAck(false);
      refresh(c);
    },
  });
  const rotate = useMutation({
    mutationFn: () => api.rotateGatewayToken(machineId),
    onSuccess: (r) => setToken({ token: r.gatewayToken, gatewayId: config?.gatewayId ?? '' }),
  });
  const pairing = useMutation({ mutationFn: () => api.createGatewayPairing(machineId) });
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
      {token && <TokenOnce token={token.token} gatewayId={token.gatewayId} protocol={config?.protocol ?? protocol} onDone={() => setToken(null)} />}
      <form className="form panel" onSubmit={submit} aria-labelledby="online-admin-h">
        <h3 id="online-admin-h" className="h3">
          {config ? t('online.admin.title') : t('online.admin.create')}
        </h3>
        <p className="small muted">{t('online.admin.intro')}</p>
        <fieldset className="protocol-choice">
          <legend className="field-label">{t('online.protocol.title')}</legend>
          {PROTOCOLS.map((p) => (
            <label key={p.id} className={`protocol-option${protocol === p.id ? ' is-selected' : ''}`}>
              <input type="radio" name="protocol" value={p.id} checked={protocol === p.id} onChange={() => chooseProtocol(p.id)} />
              <span>
                <strong>{t(p.label)}</strong>
                <span className="small muted protocol-help">{t(p.help)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {config && protocol !== config.protocol && (
          <p className="notice notice-info small" role="note">
            <Icon name="sync" /> {t('online.protocol.changeNote')}
          </p>
        )}
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <span>{t('online.admin.enabled')}</span>
        </label>
        <div className="form-grid">
          {protocol === 's7' ? (
            <>
              <label className="field">
                <span className="field-label">{t('online.admin.s7Host')}</span>
                <input value={s7Host} onChange={(e) => setS7Host(e.target.value)} required pattern="[A-Za-z0-9_.\-]+(:[0-9]+)?" placeholder="192.168.0.1" className="mono" />
                <span className="small muted">{t('online.admin.s7HostHelp')}</span>
              </label>
              <label className="field">
                <span className="field-label">{t('online.admin.s7Rack')}</span>
                <input type="number" min={0} max={7} value={s7Rack} onChange={(e) => setS7Rack(e.target.value)} required />
              </label>
              <label className="field">
                <span className="field-label">{t('online.admin.s7Slot')}</span>
                <input type="number" min={0} max={31} value={s7Slot} onChange={(e) => setS7Slot(e.target.value)} required />
                <span className="small muted">{t('online.admin.s7SlotHelp')}</span>
              </label>
            </>
          ) : (
            <>
              <label className="field">
                <span className="field-label">{t(protocol === 'webapi' ? 'online.admin.webapiEndpoint' : 'online.admin.endpoint')}</span>
                <input
                  value={endpointUrl}
                  onChange={(e) => setEndpoint(e.target.value)}
                  required
                  pattern={protocol === 'webapi' ? 'https://\\S+' : 'opc\\.tcp://.+'}
                  placeholder={protocol === 'webapi' ? 'https://192.168.0.1' : 'opc.tcp://192.168.0.1:4840'}
                  className="mono"
                />
                <span className="small muted">{t(protocol === 'webapi' ? 'online.admin.webapiEndpointHelp' : 'online.admin.endpointHelp')}</span>
              </label>
              <label className="field">
                <span className="field-label">{t(protocol === 'webapi' ? 'online.admin.webapiUsername' : 'online.admin.username')}</span>
                <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" required={protocol === 'webapi'} />
                <span className="small muted">{t('online.admin.passwordNote')}</span>
              </label>
            </>
          )}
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
        {protocol === 'opcua' && (
          <p className="small">
            {t('online.status.security')}: <strong>SignAndEncrypt</strong> · {t('online.admin.securityNote')}
          </p>
        )}
        {protocol === 'webapi' && (
          <p className="small">
            {t('online.status.security')}: <strong>HTTPS</strong> · {t('online.admin.webapiSecurityNote')}
          </p>
        )}
        {protocol === 's7' && (
          <div className="notice notice-warn small" role="note">
            <Icon name="warn" />
            <div>
              <p>
                <strong>{t('online.admin.s7WarnTitle')}</strong> {t('online.admin.s7Warn')}
              </p>
              {needsAck && (
                <label className="check">
                  <input type="checkbox" checked={ackUnencrypted} onChange={(e) => setAck(e.target.checked)} required />
                  <span>{t('online.admin.s7Ack')}</span>
                </label>
              )}
            </div>
          </div>
        )}
        {save.isError && <ErrorBox error={save.error} />}
        <div className="row wrap">
          <button type="submit" className="btn btn-primary" disabled={save.isPending || (needsAck && !ackUnencrypted)}>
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
          <PairGateway pairing={pairing.data} pending={pairing.isPending} error={pairing.error} onCreate={() => pairing.mutate()} />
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

/** The pairing text the gateway's first-run page takes: tpair1.<base64url of this server's address>.<code>. */
export function pairingText(origin: string, code: string): string {
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(origin)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `tpair1.${b64}.${code}`;
}

/** v0.13: pair a gateway from the browser (one-time code, 15 min) instead of copying id, token and settings. */
function PairGateway({ pairing, pending, error, onCreate }: { pairing?: { code: string; expiresAt: string }; pending: boolean; error: unknown; onCreate: () => void }) {
  const { t, locale } = useI18n();
  const [copied, setCopied] = useState(false);
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://technician.example.com';
  const text = pairing ? pairingText(origin, pairing.code) : '';
  return (
    <div className="pair-gateway">
      <h4 className="h4">{t('online.pair.title')}</h4>
      <ol className="small">
        <li>{t('online.pair.step1')}</li>
        <li>{t('online.pair.step2')}</li>
        <li>{t('online.pair.step3')}</li>
      </ol>
      {pairing ? (
        <>
          <div className="row wrap">
            <input className="mono token-field" readOnly value={text} aria-label={t('online.pair.code')} onFocus={(e) => e.currentTarget.select()} />
            <button
              type="button"
              className="btn btn-small"
              onClick={() =>
                void navigator.clipboard.writeText(text).then(
                  () => setCopied(true),
                  () => setCopied(false),
                )
              }
            >
              <Icon name="copy" /> {copied ? t('public.copied') : t('online.pair.copy')}
            </button>
          </div>
          <p className="small muted">{t('online.pair.valid', { at: new Date(pairing.expiresAt).toLocaleTimeString(locale === 'sv' ? 'sv-SE' : 'en-GB') })}</p>
        </>
      ) : null}
      {error != null && <ErrorBox error={error} />}
      <div className="row wrap">
        <button type="button" className="btn btn-primary" disabled={pending} onClick={onCreate}>
          <Icon name="link" /> {pairing ? t('online.pair.again') : t('online.pair.create')}
        </button>
      </div>
    </div>
  );
}

/** The gateway token, shown once, with copy button and run instructions. */
function TokenOnce({ token, gatewayId, protocol, onDone }: { token: string; gatewayId: string; protocol: OnlineProtocol; onDone: () => void }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState<string | null>(null);
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://technician.example.com';
  const run = [
    `GATEWAY_API_URL=${origin}`,
    `GATEWAY_ID=${gatewayId}`,
    `GATEWAY_TOKEN=${token}`,
    ...(protocol === 'opcua' ? [`GATEWAY_OPCUA_PASSWORD=<${t('online.token.pwPlaceholder')}>`] : []),
    ...(protocol === 'webapi' ? [`GATEWAY_PLC_PASSWORD=<${t('online.token.webapiPwPlaceholder')}>`] : []),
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
