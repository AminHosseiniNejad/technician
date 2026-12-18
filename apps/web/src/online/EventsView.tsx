import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { DeviceNode, EntryLink, OnlineConfig, PlcEvent } from '@technician/api-contract';
import { useAlarmCards, useDeviceTree, useIoList, usePlcEvents } from '../api/hooks';
import { useI18n, type MessageKey } from '../i18n';
import { useOpenEntryForm } from '../logbook/EntryForm';
import { formatDateTime } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { xrefHref } from './WatchTablesView';
import { onlineReady } from './useLive';
import { AlarmCaptureView } from './AlarmCaptureView';

type KindFilter = 'all' | PlcEvent['kind'];
type StateFilter = 'all' | NonNullable<PlcEvent['state']>;
const STATE_LABEL: Record<NonNullable<PlcEvent['state']>, MessageKey> = {
  raised: 'online.ev.state.raised',
  cleared: 'online.ev.state.cleared',
  acked: 'online.ev.state.acked',
};
const DEVICE_STATE: Record<DeviceNode['state'], MessageKey> = { ok: 'online.dev.ok', fault: 'online.dev.fault', unknown: 'online.dev.unknown' };

/** "PLC-larm och diagnos": events from the PLC and the device tree with current fault state. */
export function EventsView({ machineId, versionId, config }: { machineId: string; versionId: string; config: OnlineConfig }) {
  const { t, locale } = useI18n();
  const [kind, setKind] = useState<KindFilter>('all');
  const [state, setState] = useState<StateFilter>('all');
  const [hours, setHours] = useState(24);
  const [captureOf, setCaptureOf] = useState<PlcEvent | null>(null);
  const from = useMemo(() => new Date(Date.now() - hours * 3600_000).toISOString(), [hours]);
  const events = usePlcEvents(machineId, { kind: kind === 'all' ? undefined : kind, from, limit: 500 }, 15_000);
  const tree = useDeviceTree(machineId);
  const cards = useAlarmCards(versionId);
  const io = useIoList(versionId);
  const openForm = useOpenEntryForm();
  const ready = onlineReady(config);

  const shown = (events.data ?? []).filter((e) => state === 'all' || e.state === state);
  const noEvents = (config.protocol ?? 'opcua') !== 'opcua';
  const deviceName = (id?: string) => tree.data?.find((d) => d.hardwareId === id)?.name;

  /** Code location of a device: the first I/O channel symbol of the module (xref sheet). */
  const deviceKey = (d: Pick<DeviceNode, 'name'>) => {
    const p = io.data?.find((x) => x.moduleName === d.name && x.symbol);
    return p?.symbol ? `tag:${p.symbol}` : undefined;
  };
  /** Code of an event: the alarm's trigger operand, else its device's first channel. */
  const eventKey = (e: PlcEvent) => {
    const card = cards.data?.find((c) => c.id === e.id);
    if (card?.trigger) return card.trigger.key;
    const dev = tree.data?.find((d) => d.hardwareId === e.hardwareId);
    return dev ? deviceKey(dev) : undefined;
  };
  const logEvent = (e: PlcEvent) => {
    const links: EntryLink[] = [{ kind: 'alarm', ref: e.id, label: `${e.id} ${e.text}`, versionId }];
    const dev = tree.data?.find((d) => d.hardwareId === e.hardwareId);
    if (dev) links.push({ kind: 'hardware', ref: dev.hardwareId, label: dev.name, versionId });
    openForm({
      machineId,
      versionId,
      type: 'fault',
      title: e.text,
      body: `${t(e.kind === 'alarm' ? 'online.ev.kind.alarm' : 'online.ev.kind.diagnostic')} ${e.id} · ${e.state ? t(STATE_LABEL[e.state]) : ''} · ${formatDateTime(e.sourceTime, locale)}`,
      links,
    });
  };
  const logDevice = (d: DeviceNode) =>
    openForm({
      machineId,
      versionId,
      type: d.state === 'fault' ? 'fault' : 'note',
      title: d.faults[0]?.text ?? d.name,
      body: d.faults.map((f) => `${f.id} ${f.text} (${formatDateTime(f.sourceTime, locale)})`).join('\n') || undefined,
      links: [{ kind: 'hardware', ref: d.hardwareId, label: d.name, versionId }],
    });

  return (
    <div className="online-events">
      {noEvents && (
        <p className="notice notice-info small" role="note">
          <Icon name="warn" /> {t('online.ev.noEventsProtocol')}
        </p>
      )}
      {!ready && (
        <p className="notice notice-warn small">
          <Icon name="warn" /> {t('online.notReady')}
        </p>
      )}
      <section aria-labelledby="ev-h">
        <h3 id="ev-h" className="h3">
          {t('online.ev.title')}
        </h3>
        <div className="row wrap filters">
          <label className="field field-inline">
            <span>{t('online.ev.kind')}</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as KindFilter)}>
              <option value="all">{t('online.ev.all')}</option>
              <option value="alarm">{t('online.ev.kind.alarm')}</option>
              <option value="diagnostic">{t('online.ev.kind.diagnostic')}</option>
            </select>
          </label>
          <label className="field field-inline">
            <span>{t('online.ev.state')}</span>
            <select value={state} onChange={(e) => setState(e.target.value as StateFilter)}>
              <option value="all">{t('online.ev.all')}</option>
              {(Object.keys(STATE_LABEL) as (keyof typeof STATE_LABEL)[]).map((s) => (
                <option key={s} value={s}>
                  {t(STATE_LABEL[s])}
                </option>
              ))}
            </select>
          </label>
          <label className="field field-inline">
            <span>{t('online.ev.period')}</span>
            <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
              <option value={1}>{t('online.range.1h')}</option>
              <option value={24}>{t('online.range.24h')}</option>
              <option value={168}>{t('online.range.7d')}</option>
            </select>
          </label>
        </div>
        {events.isPending ? (
          <Loading />
        ) : events.isError ? (
          <ErrorBox error={events.error} onRetry={() => events.refetch()} />
        ) : shown.length === 0 ? (
          <Empty>{t('online.ev.none')}</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table ev-table">
              <thead>
                <tr>
                  <th scope="col">{t('online.ev.time')}</th>
                  <th scope="col">{t('online.ev.kind')}</th>
                  <th scope="col">{t('online.ev.state')}</th>
                  <th scope="col">{t('online.ev.text')}</th>
                  <th scope="col">{t('online.ev.device')}</th>
                  <th scope="col">
                    <span className="visually-hidden">{t('online.watch.col.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((e) => {
                  const key = eventKey(e);
                  return (
                    <tr key={e.seq} className={`ev-${e.state ?? 'none'}`}>
                      <td className="small">{formatDateTime(e.sourceTime, locale)}</td>
                      <td>{t(e.kind === 'alarm' ? 'online.ev.kind.alarm' : 'online.ev.kind.diagnostic')}</td>
                      <td>{e.state ? <span className={`badge ev-state ev-state-${e.state}`}>{t(STATE_LABEL[e.state])}</span> : '—'}</td>
                      <td>
                        <span className="mono small">{e.id}</span> {e.text}
                        {e.severity !== undefined && <span className="small muted"> · {t('online.ev.severity', { n: e.severity })}</span>}
                      </td>
                      <td className="small">{deviceName(e.hardwareId) ?? '—'}</td>
                      <td>
                        <div className="row">
                          {key && (
                            <Link className="btn btn-small" to={xrefHref(machineId, versionId, key)}>
                              {t('online.openCode')}
                            </Link>
                          )}
                          {e.kind === 'alarm' && e.state === 'raised' && (
                            <button type="button" className="btn btn-small" onClick={() => setCaptureOf(e)}>
                              {t('online.cap.open')}
                            </button>
                          )}
                          <button type="button" className="btn btn-small" onClick={() => logEvent(e)} aria-label={t('log.addToLogFor', { label: e.text })}>
                            <Icon name="book" /> {t('log.addToLog')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {captureOf && <AlarmCaptureView machineId={machineId} event={captureOf} onClose={() => setCaptureOf(null)} />}

      <section aria-labelledby="dev-h">
        <h3 id="dev-h" className="h3">
          {t('online.dev.title')}
        </h3>
        {tree.isPending ? (
          <Loading />
        ) : tree.isError ? (
          <ErrorBox error={tree.error} onRetry={() => tree.refetch()} />
        ) : tree.data.length === 0 ? (
          <Empty>{t('online.dev.none')}</Empty>
        ) : (
          <DeviceTree nodes={tree.data} render={deviceRow} />
        )}
      </section>
    </div>
  );

  function deviceRow(d: DeviceNode) {
    const codeKey = deviceKey(d);
    const onLog = () => logDevice(d);
    return (
      <div className={`dev-row dev-${d.state}`}>
        <div className="dev-main">
          <span className={`badge dev-state dev-state-${d.state}`}>
            <Icon name={d.state === 'fault' ? 'warn' : d.state === 'ok' ? 'check' : 'help'} /> {t(DEVICE_STATE[d.state])}
          </span>{' '}
          <strong>{d.name}</strong> <span className="small muted">{d.type}</span>
          {d.faults.length > 0 && (
            <ul className="small dev-faults">
              {d.faults.map((f) => (
                <li key={f.seq}>
                  <span className="mono">{f.id}</span> {f.text} · {formatDateTime(f.sourceTime, locale)}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="row">
          {codeKey && (
            <Link className="btn btn-small" to={xrefHref(machineId, versionId, codeKey)}>
              {t('online.openCode')}
            </Link>
          )}
          <button type="button" className="btn btn-small" onClick={onLog} aria-label={t('log.addToLogFor', { label: d.name })}>
            <Icon name="book" /> {t('log.addToLog')}
          </button>
        </div>
      </div>
    );
  }
}

function DeviceTree({ nodes, render }: { nodes: DeviceNode[]; render: (d: DeviceNode) => React.ReactNode }) {
  const ids = new Set(nodes.map((n) => n.hardwareId));
  const roots = nodes.filter((n) => !n.parentId || !ids.has(n.parentId));
  const children = (id: string) => nodes.filter((n) => n.parentId === id);
  const renderNode = (n: DeviceNode): React.ReactNode => {
    const kids = children(n.hardwareId);
    return (
      <li key={n.hardwareId}>
        {render(n)}
        {kids.length > 0 && <ul className="dev-tree">{kids.map(renderNode)}</ul>}
      </li>
    );
  };
  return <ul className="dev-tree dev-tree-root">{roots.map(renderNode)}</ul>;
}
