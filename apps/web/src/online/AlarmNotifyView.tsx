/**
 * v0.17 alarm notifications of one machine: who gets its major alarms by email or SMS, whether the server can send
 * on each channel, a test button and the log of messages sent. Admins manage the recipients; others can look.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AlarmNotifyChannel, AlarmRecipient } from '@tagzon/api-contract';
import { api } from '../api/client';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n } from '../i18n';
import { formatDateTime } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';

export function AlarmNotifyView({ machineId }: { machineId: string }) {
  const { t, locale } = useI18n();
  const admin = useIsAdmin();
  const qc = useQueryClient();
  const key = ['alarm-notify', machineId];
  const q = useQuery({ queryKey: key, queryFn: () => api.alarmNotify(machineId), refetchInterval: 30_000 });
  const done = () => void qc.invalidateQueries({ queryKey: key });
  const [name, setName] = useState('');
  const [channel, setChannel] = useState<AlarmNotifyChannel>('email');
  const [address, setAddress] = useState('');
  const add = useMutation({
    mutationFn: () => api.addAlarmRecipient(machineId, { name, channel, address }),
    onSuccess: () => (setName(''), setAddress(''), done()),
  });
  const toggle = useMutation({ mutationFn: (r: AlarmRecipient) => api.updateAlarmRecipient(r.id, { enabled: !r.enabled }), onSuccess: done });
  const remove = useMutation({ mutationFn: (id: string) => api.removeAlarmRecipient(id), onSuccess: done });
  const test = useMutation({ mutationFn: (id: string) => api.testAlarmRecipient(id), onSuccess: done });

  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const { channels, recipients, log } = q.data;
  const error = add.error ?? toggle.error ?? remove.error ?? test.error;
  const chName = (c: AlarmNotifyChannel) => t(c === 'email' ? 'alarmnotify.channel.email' : 'alarmnotify.channel.sms');

  return (
    <div className="alarm-notify">
      <p className="small muted">{t('alarmnotify.intro')}</p>
      <ul className="small">
        <li>
          {chName('email')}: {channels.email ? <strong>{t('alarmnotify.ready')}</strong> : t('alarmnotify.notSetUp', { env: 'TAGZON_SMTP_URL' })}
        </li>
        <li>
          {chName('sms')}:{' '}
          {channels.sms ? <strong>{t('alarmnotify.readyVia', { provider: channels.smsProvider ?? '' })}</strong> : t('alarmnotify.notSetUp', { env: 'TAGZON_SMS_PROVIDER' })}
        </li>
      </ul>

      <h3 className="h3">{t('alarmnotify.recipients')}</h3>
      {admin && (
        <form
          className="alarm-notify-form"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <label className="field">
            <span>{t('alarmnotify.name')}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required />
          </label>
          <label className="field">
            <span>{t('alarmnotify.channel')}</span>
            <select value={channel} onChange={(e) => setChannel(e.target.value as AlarmNotifyChannel)}>
              <option value="email">{chName('email')}</option>
              <option value="sms">{chName('sms')}</option>
            </select>
          </label>
          <label className="field">
            <span>{channel === 'email' ? t('alarmnotify.address.email') : t('alarmnotify.address.sms')}</span>
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              type={channel === 'email' ? 'email' : 'tel'}
              placeholder={channel === 'email' ? 'name@company.com' : '+46701234567'}
              required
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={add.isPending}>
            <Icon name="plus" /> {t('alarmnotify.add')}
          </button>
        </form>
      )}
      {recipients.length === 0 ? (
        <Empty>{t('alarmnotify.none')}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('alarmnotify.name')}</th>
                <th>{t('alarmnotify.channel')}</th>
                <th>{t('alarmnotify.address')}</th>
                <th>{t('alarmnotify.state')}</th>
                {admin && <th />}
              </tr>
            </thead>
            <tbody>
              {recipients.map((r) => (
                <tr key={r.id}>
                  <td>{r.name}</td>
                  <td>{chName(r.channel)}</td>
                  <td className="mono">{r.address}</td>
                  <td>{r.enabled ? t('alarmnotify.on') : t('alarmnotify.off')}</td>
                  {admin && (
                    <td className="nowrap">
                      <button type="button" className="btn btn-small" disabled={test.isPending} onClick={() => test.mutate(r.id)}>
                        {t('alarmnotify.test')}
                      </button>{' '}
                      <button type="button" className="btn btn-small" disabled={toggle.isPending} onClick={() => toggle.mutate(r)}>
                        {r.enabled ? t('alarmnotify.switchOff') : t('alarmnotify.switchOn')}
                      </button>{' '}
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={remove.isPending}
                        onClick={() => window.confirm(t('alarmnotify.removeConfirm', { name: r.name })) && remove.mutate(r.id)}
                      >
                        {t('alarmnotify.remove')}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {test.data && (
        <p className={`notice ${test.data.status === 'sent' ? 'notice-ok' : 'notice-error'} small`} role="status">
          {test.data.status === 'sent' ? t('alarmnotify.testSent', { address: test.data.address }) : t('alarmnotify.testFailed', { error: test.data.error ?? '' })}
        </p>
      )}
      {error && <ErrorBox error={error} />}

      <h3 className="h3">{t('alarmnotify.log')}</h3>
      {log.length === 0 ? (
        <p className="muted small">{t('alarmnotify.logEmpty')}</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('alarmnotify.when')}</th>
                <th>{t('alarmnotify.name')}</th>
                <th>{t('alarmnotify.channel')}</th>
                <th>{t('alarmnotify.result')}</th>
                <th>{t('alarmnotify.message')}</th>
              </tr>
            </thead>
            <tbody>
              {log.map((n) => (
                <tr key={n.id}>
                  <td className="nowrap">{formatDateTime(n.at, locale)}</td>
                  <td>
                    {n.recipientName}
                    <div className="small mono muted">{n.address}</div>
                  </td>
                  <td>{chName(n.channel)}</td>
                  <td>
                    {n.status === 'sent' ? t('alarmnotify.sent') : <strong style={{ color: 'var(--danger)' }}>{t('alarmnotify.failed')}</strong>}
                    {n.test && <span className="small muted"> · {t('alarmnotify.isTest')}</span>}
                    {n.error && <div className="small">{n.error}</div>}
                  </td>
                  <td>
                    <details>
                      <summary className="small">{n.test ? t('alarmnotify.isTest') : t('alarmnotify.alarms', { n: n.alarms })}</summary>
                      <p className="small alarm-notify-text">{n.text}</p>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
