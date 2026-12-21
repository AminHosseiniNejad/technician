import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { AlarmCondition, AlarmLogEntry, AlarmNodeInput, AlarmState, AlarmTree, AlarmTreeNode } from '@tagzon/api-contract';
import { api } from '../api/client';
import { qk, useAlarmLog, useAlarmTree, useNodeMappings } from '../api/hooks';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n, type MessageKey } from '../i18n';
import { downloadUrl } from '../util/download';
import { formatDateTime } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { formatLive } from './liveValues';
import { useParamState } from './OnlineTab';
import { xrefHref } from './WatchTablesView';
import { AlarmNotifyView } from './AlarmNotifyView';
import './alarmArchive.css';

type Sub = 'tree' | 'active' | 'acked' | 'log' | 'notify';
type Row = AlarmTreeNode & { live: NonNullable<AlarmTreeNode['live']>; point: NonNullable<AlarmTreeNode['point']> };

const SEVERITY_LABEL: Record<string, MessageKey> = {
  OK: 'alarmtree.sev.OK',
  MINOR: 'alarmtree.sev.MINOR',
  MAJOR: 'alarmtree.sev.MAJOR',
  INVALID: 'alarmtree.sev.INVALID',
  UNDEFINED: 'alarmtree.sev.UNDEFINED',
};

const sevOf = (s: AlarmState) => s.replace('_ACK', '');
const isAcked = (s: AlarmState) => s.endsWith('_ACK');

/** Severity badge: colour, text and (acknowledged) an outline, so it never depends on colour alone. */
export function AlarmBadge({ state, small }: { state: AlarmState; small?: boolean }) {
  const { t } = useI18n();
  const sev = sevOf(state);
  return (
    <span className={`badge alarm-badge alarm-${sev.toLowerCase()}${isAcked(state) ? ' alarm-acked' : ''}${small ? ' alarm-badge-small' : ''}`}>
      {t(SEVERITY_LABEL[sev]!)}
      {isAcked(state) && <span className="alarm-ack-mark"> · {t('alarmtree.ackShort')}</span>}
    </span>
  );
}

function conditionText(c: AlarmCondition, t: (k: MessageKey, v?: Record<string, string | number>) => string): string {
  if (c.kind === 'bool') return t('alarmtree.cond.bool', { v: c.alarmWhen ? 1 : 0, sev: t(SEVERITY_LABEL[c.severity]!) });
  const parts: string[] = [];
  if (c.lolo !== undefined) parts.push(`LOLO ≤ ${c.lolo}`);
  if (c.lo !== undefined) parts.push(`LO ≤ ${c.lo}`);
  if (c.hi !== undefined) parts.push(`HI ≥ ${c.hi}`);
  if (c.hihi !== undefined) parts.push(`HIHI ≥ ${c.hihi}`);
  if (c.hysteresis) parts.push(t('alarmtree.cond.hyst', { h: c.hysteresis }));
  return parts.join(' · ');
}

/**
 * v0.16 "Alarms": the machine's alarm tree, the active and acknowledged alarm tables and the alarm log. Evaluated by
 * the server on the values the gateway reads; acknowledging here never acknowledges anything in the PLC or on the HMI.
 */
export function AlarmTreeView({ machineId, versionId }: { machineId: string; versionId: string }) {
  const { t, locale } = useI18n();
  const isAdmin = useIsAdmin();
  const tree = useAlarmTree(machineId);
  const qc = useQueryClient();
  const [params, set] = useParamState();
  const sub: Sub = (['active', 'acked', 'log', 'notify'] as const).find((s) => s === params.get('sub')) ?? 'tree';
  const selectedId = params.get('node') ?? undefined;
  const [editing, setEditing] = useState<{ node?: AlarmTreeNode; kind: 'area' | 'point'; parentId?: string | null } | null>(null);

  const setTree = (data: AlarmTree) => qc.setQueryData(qk.alarmTree(machineId), data);
  const refresh = () => void qc.invalidateQueries({ queryKey: qk.alarmTree(machineId) });
  const ack = useMutation({ mutationFn: (ids: string[]) => api.ackAlarms(machineId, { nodeIds: ids }), onSuccess: setTree });
  const unack = useMutation({ mutationFn: (ids: string[]) => api.unackAlarms(machineId, { nodeIds: ids }), onSuccess: setTree });
  const enable = useMutation({
    mutationFn: (v: { ids: string[]; enabled: boolean; until?: string }) => api.enableAlarms(machineId, { nodeIds: v.ids, enabled: v.enabled, until: v.until }),
    onSuccess: setTree,
  });
  const importAlarms = useMutation({ mutationFn: () => api.importAlarms(machineId, { versionId: versionId || undefined }), onSuccess: refresh });

  if (tree.isPending) return <Loading />;
  if (tree.isError) return <ErrorBox error={tree.error} onRetry={() => tree.refetch()} />;
  const data = tree.data;
  const rows = data.nodes.filter((n): n is Row => n.kind === 'point' && !!n.live && !!n.point && n.state !== 'OK');
  const active = rows.filter((r) => !isAcked(r.state)).sort((a, b) => (b.live.time ?? '').localeCompare(a.live.time ?? ''));
  const acked = rows.filter((r) => isAcked(r.state)).sort((a, b) => (b.live.time ?? '').localeCompare(a.live.time ?? ''));
  const selected = data.nodes.find((n) => n.id === selectedId);
  const busy = ack.isPending || unack.isPending || enable.isPending;
  const actionError = ack.error ?? unack.error ?? enable.error ?? importAlarms.error;

  const tabs: { id: Sub; label: string }[] = [
    { id: 'tree', label: t('alarmtree.sub.tree') },
    { id: 'active', label: t('alarmtree.sub.active', { n: active.length }) },
    { id: 'acked', label: t('alarmtree.sub.acked', { n: acked.length }) },
    { id: 'log', label: t('alarmtree.sub.log') },
    { id: 'notify', label: t('alarmnotify.tab') },
  ];

  return (
    <div className="alarm-tree-view">
      <div className="alarm-summary row wrap" role="status">
        <AlarmBadge state={data.summary.state} />
        <span>{t('alarmtree.summary', { points: data.summary.points, active: data.summary.active, acked: data.summary.acknowledged, disabled: data.summary.disabled })}</span>
        {!data.connected && (
          <span className="small alarm-offline">
            <Icon name="warn" /> {t('alarmtree.notConnected')}
          </span>
        )}
        {data.evaluatedAt && <span className="small muted">{t('alarmtree.evaluatedAt', { at: formatDateTime(data.evaluatedAt, locale) })}</span>}
      </div>
      <p className="small muted">{t('alarmtree.note')}</p>
      {actionError && <ErrorBox error={actionError} />}

      <div className="seg" role="group" aria-label={t('alarmtree.views')}>
        {tabs.map((x) => (
          <button key={x.id} type="button" className="seg-btn" aria-pressed={sub === x.id} onClick={() => set({ sub: x.id === 'tree' ? undefined : x.id })}>
            {x.label}
          </button>
        ))}
      </div>

      {sub === 'tree' && (
        <div className="alarm-tree-layout">
          <section className="panel alarm-tree-panel" aria-label={t('alarmtree.sub.tree')}>
            {isAdmin && (
              <div className="row wrap alarm-tree-tools">
                <button type="button" className="btn btn-small" onClick={() => setEditing({ kind: 'area', parentId: selected?.kind === 'area' ? selected.id : null })}>
                  <Icon name="plus" /> {t('alarmtree.addArea')}
                </button>
                <button type="button" className="btn btn-small" onClick={() => setEditing({ kind: 'point', parentId: selected?.kind === 'area' ? selected.id : (selected?.parentId ?? null) })}>
                  <Icon name="plus" /> {t('alarmtree.addPoint')}
                </button>
                <button type="button" className="btn btn-small" disabled={importAlarms.isPending} onClick={() => importAlarms.mutate()}>
                  <Icon name="upload" /> {t('alarmtree.import')}
                </button>
                {importAlarms.isSuccess && <span className="small">{t('alarmtree.imported', { added: importAlarms.data.added, skipped: importAlarms.data.skipped })}</span>}
              </div>
            )}
            {data.nodes.length === 0 ? <Empty>{isAdmin ? t('alarmtree.emptyAdmin') : t('alarmtree.empty')}</Empty> : <TreeList nodes={data.nodes} selectedId={selectedId} onSelect={(id) => set({ node: id })} />}
          </section>
          <section className="panel alarm-detail" aria-label={t('alarmtree.detail')}>
            {selected ? (
              <NodeDetail
                node={selected}
                machineId={machineId}
                versionId={versionId}
                busy={busy}
                isAdmin={isAdmin}
                onAck={() => ack.mutate([selected.id])}
                onUnack={() => unack.mutate([selected.id])}
                onEnable={(enabled, until) => enable.mutate({ ids: [selected.id], enabled, until })}
                onEdit={() => setEditing({ node: selected, kind: selected.kind })}
                onDeleted={() => {
                  set({ node: undefined });
                  refresh();
                }}
                onLog={() => set({ sub: 'log' })}
              />
            ) : (
              <p className="muted">{t('alarmtree.pick')}</p>
            )}
          </section>
        </div>
      )}
      {sub === 'active' && <AlarmTable rows={active} kind="active" busy={busy} onAck={(ids) => ack.mutate(ids)} onOpen={(id) => set({ sub: undefined, node: id })} />}
      {sub === 'acked' && <AlarmTable rows={acked} kind="acked" busy={busy} onAck={(ids) => unack.mutate(ids)} onOpen={(id) => set({ sub: undefined, node: id })} />}
      {sub === 'notify' && <AlarmNotifyView machineId={machineId} />}
      {sub === 'log' && <AlarmLogView machineId={machineId} nodes={data.nodes} nodeId={selectedId} />}

      {editing && (
        <NodeForm
          machineId={machineId}
          tree={data}
          editing={editing}
          onClose={() => setEditing(null)}
          onSaved={(n) => {
            setEditing(null);
            refresh();
            set({ node: n.id, sub: undefined });
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- tree

function TreeList({ nodes, selectedId, onSelect }: { nodes: AlarmTreeNode[]; selectedId?: string; onSelect: (id: string) => void }) {
  const { t } = useI18n();
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const depth = useMemo(() => {
    const m = new Map<string, number>();
    for (const n of nodes) m.set(n.id, n.parentId ? (m.get(n.parentId) ?? 0) + 1 : 0);
    return m;
  }, [nodes]);
  const hidden = (n: AlarmTreeNode): boolean => {
    let p = n.parentId;
    while (p) {
      if (closed.has(p)) return true;
      p = nodes.find((x) => x.id === p)?.parentId ?? null;
    }
    return false;
  };
  const toggle = (id: string) =>
    setClosed((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <ul className="alarm-tree" role="tree" aria-label={t('alarmtree.sub.tree')}>
      {nodes
        .filter((n) => !hidden(n))
        .map((n) => (
          <li
            key={n.id}
            role="treeitem"
            aria-selected={n.id === selectedId}
            aria-expanded={n.kind === 'area' ? !closed.has(n.id) : undefined}
            className={`alarm-tree-item${n.id === selectedId ? ' is-active' : ''}${n.kind === 'point' && !n.point?.enabled ? ' is-disabled' : ''}`}
            style={{ paddingLeft: `${(depth.get(n.id) ?? 0) * 1.1 + 0.3}rem` }}
          >
            {n.kind === 'area' ? (
              <button type="button" className="btn-icon alarm-twisty" onClick={() => toggle(n.id)} aria-label={closed.has(n.id) ? t('alarmtree.expand', { name: n.name }) : t('alarmtree.collapse', { name: n.name })}>
                {closed.has(n.id) ? '▸' : '▾'}
              </button>
            ) : (
              <span className="alarm-twisty" aria-hidden="true" />
            )}
            <button type="button" className="alarm-tree-label" onClick={() => onSelect(n.id)}>
              <AlarmBadge state={n.state} small />
              <span className={n.kind === 'area' ? 'alarm-area-name' : ''}>{n.name}</span>
              {n.kind === 'area' && n.counts && (n.counts.active > 0 || n.counts.acknowledged > 0) && (
                <span className="small muted">{t('alarmtree.areaCounts', { active: n.counts.active, acked: n.counts.acknowledged })}</span>
              )}
              {n.kind === 'point' && n.live && <span className="small mono muted">{formatLive(n.live.currentValue ?? null)}</span>}
              {n.kind === 'point' && !n.point?.enabled && <span className="badge">{n.point?.disabledUntil ? t('alarmtree.shelved') : t('alarmtree.disabled')}</span>}
            </button>
          </li>
        ))}
    </ul>
  );
}

const SHELVE_HOURS = [1, 8, 24];

function NodeDetail({
  node,
  machineId,
  versionId,
  busy,
  isAdmin,
  onAck,
  onUnack,
  onEnable,
  onEdit,
  onDeleted,
  onLog,
}: {
  node: AlarmTreeNode;
  machineId: string;
  versionId: string;
  busy: boolean;
  isAdmin: boolean;
  onAck: () => void;
  onUnack: () => void;
  onEnable: (enabled: boolean, until?: string) => void;
  onEdit: () => void;
  onDeleted: () => void;
  onLog: () => void;
}) {
  const { t, locale } = useI18n();
  const del = useMutation({ mutationFn: () => api.deleteAlarmNode(machineId, node.id), onSuccess: onDeleted });
  const live = node.live;
  const p = node.point;
  const hasActive = node.kind === 'area' ? (node.counts?.active ?? 0) > 0 : node.state !== 'OK' && !isAcked(node.state);
  const hasAcked = node.kind === 'area' ? (node.counts?.acknowledged ?? 0) > 0 : isAcked(node.state);
  return (
    <div className="alarm-node-detail">
      <p className="small muted">{node.path}</p>
      <h3 className="h3 row wrap">
        <AlarmBadge state={node.state} /> {node.name}
      </h3>
      {node.guidance && (
        <div className="notice notice-info alarm-guidance" role="note">
          <strong>{t('alarmtree.guidance')}</strong> <span style={{ whiteSpace: 'pre-wrap' }}>{node.guidance}</span>
        </div>
      )}
      {p && live && (
        <dl className="alarm-dl">
          <dt>{t('alarmtree.col.pv')}</dt>
          <dd>
            <Link to={xrefHref(machineId, versionId, p.key)} className="mono">
              {p.label}
            </Link>
          </dd>
          <dt>{t('alarmtree.condition')}</dt>
          <dd>{conditionText(p.condition, t)}</dd>
          <dt>{t('alarmtree.behaviour')}</dt>
          <dd>
            {p.latching ? t('alarmtree.latching') : t('alarmtree.nonLatching')}
            {p.delaySec > 0 ? ` · ${t('alarmtree.delay', { s: p.delaySec })}` : ''}
            {!p.enabled ? ` · ${p.disabledUntil ? t('alarmtree.shelvedUntil', { at: formatDateTime(p.disabledUntil, locale) }) : t('alarmtree.disabled')}` : ''}
          </dd>
          <dt>{t('alarmtree.col.current')}</dt>
          <dd>
            <AlarmBadge state={live.currentSeverity as AlarmState} small /> {live.currentStatus} · <span className="mono">{formatLive(live.currentValue ?? null)}</span>
            {live.pendingSince && <span className="small muted"> · {t('alarmtree.pending', { at: formatDateTime(live.pendingSince, locale) })}</span>}
          </dd>
          {node.state !== 'OK' && (
            <>
              <dt>{t('alarmtree.col.alarm')}</dt>
              <dd>
                {live.status} · <span className="mono">{formatLive(live.value ?? null)}</span> · {live.time ? formatDateTime(live.time, locale) : ''}
              </dd>
            </>
          )}
          {live.ackBy && (
            <>
              <dt>{t('alarmtree.col.ackBy')}</dt>
              <dd>
                {live.ackBy} · {live.ackAt ? formatDateTime(live.ackAt, locale) : ''}
              </dd>
            </>
          )}
        </dl>
      )}
      {node.kind === 'area' && node.counts && <p className="small">{t('alarmtree.areaDetail', { points: node.counts.points, active: node.counts.active, acked: node.counts.acknowledged, disabled: node.counts.disabled })}</p>}

      <div className="row wrap alarm-actions">
        <button type="button" className="btn btn-primary btn-small" disabled={busy || !hasActive} onClick={onAck}>
          <Icon name="check" /> {node.kind === 'area' ? t('alarmtree.ackAll') : t('alarmtree.ack')}
        </button>
        <button type="button" className="btn btn-small" disabled={busy || !hasAcked} onClick={onUnack}>
          {t('alarmtree.unack')}
        </button>
      </div>
      <div className="row wrap alarm-actions">
        <span className="small">{t('alarmtree.shelve')}</span>
        {SHELVE_HOURS.map((h) => (
          <button key={h} type="button" className="btn btn-small" disabled={busy} onClick={() => onEnable(false, new Date(Date.now() + h * 3600_000).toISOString())}>
            {t('alarmtree.hours', { h })}
          </button>
        ))}
        <button type="button" className="btn btn-small" disabled={busy} onClick={() => onEnable(true)}>
          {t('alarmtree.enable')}
        </button>
        {isAdmin && (
          <button type="button" className="btn btn-small" disabled={busy} onClick={() => window.confirm(t('alarmtree.disableConfirm', { name: node.name })) && onEnable(false)}>
            {t('alarmtree.disable')}
          </button>
        )}
      </div>
      <div className="row wrap alarm-actions">
        {p && (
          <Link className="btn btn-small" to={`?view=trends&keys=${encodeURIComponent(p.key)}`}>
            {t('alarmtree.trend')}
          </Link>
        )}
        <button type="button" className="btn btn-small" onClick={onLog}>
          <Icon name="book" /> {t('alarmtree.showLog')}
        </button>
        {isAdmin && (
          <>
            <button type="button" className="btn btn-small" onClick={onEdit}>
              {t('alarmtree.edit')}
            </button>
            <button type="button" className="btn btn-small btn-danger" disabled={del.isPending} onClick={() => window.confirm(t('alarmtree.deleteConfirm', { path: node.path })) && del.mutate()}>
              <Icon name="close" /> {t('alarmtree.delete')}
            </button>
          </>
        )}
      </div>
      {del.isError && <ErrorBox error={del.error} />}
    </div>
  );
}

// ---------------------------------------------------------------- tables

function AlarmTable({ rows, kind, busy, onAck, onOpen }: { rows: Row[]; kind: 'active' | 'acked'; busy: boolean; onAck: (ids: string[]) => void; onOpen: (id: string) => void }) {
  const { t, locale } = useI18n();
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const f = filter.trim().toLowerCase();
  const shown = f ? rows.filter((r) => `${r.path} ${r.point.label} ${r.live.status}`.toLowerCase().includes(f)) : rows;
  const ids = shown.filter((r) => picked.has(r.id)).map((r) => r.id);
  const all = shown.length > 0 && shown.every((r) => picked.has(r.id));
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return (
    <section className="alarm-table-section">
      <div className="row wrap">
        <label className="field-inline">
          <span className="visually-hidden">{t('alarmtree.filter')}</span>
          <input type="search" placeholder={t('alarmtree.filter')} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
        <button type="button" className={`btn btn-small${kind === 'active' ? ' btn-primary' : ''}`} disabled={busy || !ids.length} onClick={() => (onAck(ids), setPicked(new Set()))}>
          {kind === 'active' ? t('alarmtree.ackSelected', { n: ids.length }) : t('alarmtree.unackSelected', { n: ids.length })}
        </button>
      </div>
      {shown.length === 0 ? (
        <Empty>{kind === 'active' ? t('alarmtree.noActive') : t('alarmtree.noAcked')}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table alarm-table">
            <thead>
              <tr>
                <th>
                  <input type="checkbox" checked={all} aria-label={t('alarmtree.pickAll')} onChange={() => setPicked(all ? new Set() : new Set(shown.map((r) => r.id)))} />
                </th>
                <th>{t('alarmtree.col.path')}</th>
                <th>{t('alarmtree.col.severity')}</th>
                <th>{t('alarmtree.col.status')}</th>
                <th>{t('alarmtree.col.time')}</th>
                <th>{t('alarmtree.col.value')}</th>
                <th>{t('alarmtree.col.currentSeverity')}</th>
                <th>{t('alarmtree.col.currentStatus')}</th>
                {kind === 'acked' && <th>{t('alarmtree.col.ackBy')}</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className={`alarm-row alarm-row-${sevOf(r.state).toLowerCase()}${isAcked(r.state) ? ' alarm-row-acked' : ''}${picked.has(r.id) ? ' is-selected' : ''}`}>
                  <td>
                    <input type="checkbox" checked={picked.has(r.id)} aria-label={t('alarmtree.pickOne', { name: r.name })} onChange={() => toggle(r.id)} />
                  </td>
                  <td>
                    <button type="button" className="aa-link" onClick={() => onOpen(r.id)}>
                      {r.path}
                    </button>
                    <div className="small mono muted">{r.point.label}</div>
                  </td>
                  <td>
                    <AlarmBadge state={r.state} small />
                  </td>
                  <td>{r.live.status}</td>
                  <td className="nowrap">{r.live.time ? formatDateTime(r.live.time, locale) : ''}</td>
                  <td className="mono">{formatLive(r.live.value ?? null)}</td>
                  <td>
                    <AlarmBadge state={r.live.currentSeverity as AlarmState} small />
                  </td>
                  <td>
                    {r.live.currentStatus} <span className="mono muted">{formatLive(r.live.currentValue ?? null)}</span>
                  </td>
                  {kind === 'acked' && (
                    <td>
                      {r.live.ackBy}
                      <div className="small muted">{r.live.ackAt ? formatDateTime(r.live.ackAt, locale) : ''}</div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- log

const LOG_KINDS: AlarmLogEntry['kind'][] = ['alarm', 'clear', 'ack', 'unack', 'shelve', 'disable', 'enable', 'config'];

function AlarmLogView({ machineId, nodes, nodeId }: { machineId: string; nodes: AlarmTreeNode[]; nodeId?: string }) {
  const { t, locale } = useI18n();
  const [, set] = useParamState();
  const [kind, setKind] = useState('');
  const [days, setDays] = useState(7);
  const q = useMemo(() => ({ nodeId, kind: kind || undefined, from: new Date(Date.now() - days * 86_400_000).toISOString(), limit: 1000 }), [nodeId, kind, days]);
  const log = useAlarmLog(machineId, q);
  const node = nodes.find((n) => n.id === nodeId);
  return (
    <section className="alarm-log">
      <div className="row wrap">
        {node && (
          <span className="badge">
            {node.path}
            <button type="button" className="btn-icon" aria-label={t('alarmtree.clearNodeFilter')} onClick={() => set({ node: undefined })}>
              <Icon name="close" />
            </button>
          </span>
        )}
        <label className="field-inline">
          <span>{t('alarmtree.log.event')}</span>
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">{t('alarmtree.log.all')}</option>
            {LOG_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`alarmtree.kind.${k}` as MessageKey)}
              </option>
            ))}
          </select>
        </label>
        <label className="field-inline">
          <span>{t('alarmtree.log.days')}</span>
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[1, 7, 30, 90, 365].map((d) => (
              <option key={d} value={d}>
                {t('alarmtree.log.lastDays', { n: d })}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-small" onClick={() => downloadUrl(api.alarmLogCsvUrl(machineId, q), 'alarm-log.csv')}>
          <Icon name="download" /> CSV
        </button>
      </div>
      {log.isPending ? (
        <Loading />
      ) : log.isError ? (
        <ErrorBox error={log.error} onRetry={() => log.refetch()} />
      ) : log.data.length === 0 ? (
        <Empty>{t('alarmtree.log.none')}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table alarm-table">
            <thead>
              <tr>
                <th>{t('alarmtree.col.time')}</th>
                <th>{t('alarmtree.col.path')}</th>
                <th>{t('alarmtree.log.event')}</th>
                <th>{t('alarmtree.col.severity')}</th>
                <th>{t('alarmtree.col.status')}</th>
                <th>{t('alarmtree.col.value')}</th>
                <th>{t('alarmtree.log.user')}</th>
              </tr>
            </thead>
            <tbody>
              {log.data.map((e) => (
                <tr key={e.id}>
                  <td className="nowrap">{formatDateTime(e.at, locale)}</td>
                  <td>{e.path}</td>
                  <td>{t(`alarmtree.kind.${e.kind}` as MessageKey)}</td>
                  <td>{e.state ? <AlarmBadge state={e.state} small /> : ''}</td>
                  <td>{e.status}</td>
                  <td className="mono">{e.value === undefined ? '' : formatLive(e.value)}</td>
                  <td>
                    {e.user}
                    {e.comment && <div className="small muted">{e.comment}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- configuration (admin)

function NodeForm({
  machineId,
  tree,
  editing,
  onClose,
  onSaved,
}: {
  machineId: string;
  tree: AlarmTree;
  editing: { node?: AlarmTreeNode; kind: 'area' | 'point'; parentId?: string | null };
  onClose: () => void;
  onSaved: (n: AlarmTreeNode) => void;
}) {
  const { t } = useI18n();
  const n = editing.node;
  const kind = editing.kind;
  const mappings = useNodeMappings(machineId, kind === 'point');
  const [name, setName] = useState(n?.name ?? '');
  const [parentId, setParentId] = useState<string>(n ? (n.parentId ?? '') : (editing.parentId ?? ''));
  const [guidance, setGuidance] = useState(n?.guidance ?? '');
  const [key, setKey] = useState(n?.point?.key ?? '');
  const c0 = n?.point?.condition;
  const [condKind, setCondKind] = useState<'bool' | 'limits'>(c0?.kind ?? 'bool');
  const [alarmWhen, setAlarmWhen] = useState(c0?.kind === 'bool' ? c0.alarmWhen : true);
  const [severity, setSeverity] = useState<'MINOR' | 'MAJOR'>(c0?.kind === 'bool' ? c0.severity : 'MAJOR');
  const lim = c0?.kind === 'limits' ? c0 : undefined;
  const [limits, setLimits] = useState({ lolo: lim?.lolo?.toString() ?? '', lo: lim?.lo?.toString() ?? '', hi: lim?.hi?.toString() ?? '', hihi: lim?.hihi?.toString() ?? '', hysteresis: lim?.hysteresis?.toString() ?? '' });
  const [latching, setLatching] = useState(n?.point?.latching ?? true);
  const [delaySec, setDelaySec] = useState(String(n?.point?.delaySec ?? 0));

  const save = useMutation({
    mutationFn: () => {
      const num = (s: string) => (s.trim() === '' ? undefined : Number(s));
      const condition: AlarmCondition =
        condKind === 'bool' ? { kind: 'bool', alarmWhen, severity } : { kind: 'limits', lolo: num(limits.lolo), lo: num(limits.lo), hi: num(limits.hi), hihi: num(limits.hihi), hysteresis: num(limits.hysteresis) };
      const input: AlarmNodeInput = { kind, name, parentId: parentId || null, guidance };
      if (kind === 'point') input.point = { key: key.trim(), condition, latching, delaySec: Number(delaySec) || 0, enabled: n?.point?.enabled ?? true };
      return n ? api.updateAlarmNode(machineId, n.id, input) : api.createAlarmNode(machineId, input);
    },
    onSuccess: onSaved,
  });

  // an area cannot move below itself
  const below = new Set<string>();
  if (n) {
    below.add(n.id);
    let grew = true;
    while (grew) {
      grew = false;
      for (const x of tree.nodes) if (x.parentId && below.has(x.parentId) && !below.has(x.id)) (below.add(x.id), (grew = true));
    }
  }
  const areas = tree.nodes.filter((x) => x.kind === 'area' && !below.has(x.id));
  const pickable = (mappings.data ?? []).filter((m) => m.online !== false);
  const picked = pickable.find((m) => m.key === key);

  return (
    <div className="aa-backdrop" role="presentation" onClick={onClose}>
      <form
        className="card aa-dialog alarm-form"
        role="dialog"
        aria-modal="true"
        aria-label={n ? t('alarmtree.editTitle') : kind === 'area' ? t('alarmtree.addArea') : t('alarmtree.addPoint')}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <h3 className="h3">{n ? t('alarmtree.editTitle') : kind === 'area' ? t('alarmtree.addArea') : t('alarmtree.addPoint')}</h3>
        <label className="field">
          <span>{t('alarmtree.form.name')}</span>
          <input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>{t('alarmtree.form.parent')}</span>
          <select value={parentId} onChange={(e) => setParentId(e.target.value)}>
            <option value="">{t('alarmtree.form.top')}</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.path}
              </option>
            ))}
          </select>
        </label>
        {kind === 'point' && (
          <>
            <label className="field">
              <span>{t('alarmtree.form.pv')}</span>
              <input className="mono" list="alarm-pv-list" required value={key} onChange={(e) => setKey(e.target.value)} placeholder="tag:Motor1_Fault" />
              <datalist id="alarm-pv-list">
                {pickable.slice(0, 3000).map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label} ({m.datatype})
                  </option>
                ))}
              </datalist>
              {picked && <span className="small muted">{`${picked.label} · ${picked.datatype}`}</span>}
            </label>
            <fieldset className="field">
              <legend>{t('alarmtree.condition')}</legend>
              <div className="row wrap">
                <label className="check">
                  <input type="radio" name="cond" checked={condKind === 'bool'} onChange={() => setCondKind('bool')} /> {t('alarmtree.form.bool')}
                </label>
                <label className="check">
                  <input type="radio" name="cond" checked={condKind === 'limits'} onChange={() => setCondKind('limits')} /> {t('alarmtree.form.limits')}
                </label>
              </div>
              {condKind === 'bool' ? (
                <div className="row wrap">
                  <label className="field-inline">
                    <span>{t('alarmtree.form.alarmWhen')}</span>
                    <select value={alarmWhen ? '1' : '0'} onChange={(e) => setAlarmWhen(e.target.value === '1')}>
                      <option value="1">1 (true)</option>
                      <option value="0">0 (false)</option>
                    </select>
                  </label>
                  <label className="field-inline">
                    <span>{t('alarmtree.col.severity')}</span>
                    <select value={severity} onChange={(e) => setSeverity(e.target.value as 'MINOR' | 'MAJOR')}>
                      <option value="MAJOR">{t('alarmtree.sev.MAJOR')}</option>
                      <option value="MINOR">{t('alarmtree.sev.MINOR')}</option>
                    </select>
                  </label>
                </div>
              ) : (
                <div className="row wrap alarm-limits">
                  {(['lolo', 'lo', 'hi', 'hihi', 'hysteresis'] as const).map((k) => (
                    <label key={k} className="field-inline">
                      <span>{k === 'hysteresis' ? t('alarmtree.form.hysteresis') : k.toUpperCase()}</span>
                      <input type="number" step="any" inputMode="decimal" value={limits[k]} onChange={(e) => setLimits({ ...limits, [k]: e.target.value })} />
                    </label>
                  ))}
                  <p className="small muted">{t('alarmtree.form.limitsHelp')}</p>
                </div>
              )}
            </fieldset>
            <div className="row wrap">
              <label className="check">
                <input type="checkbox" checked={latching} onChange={(e) => setLatching(e.target.checked)} /> {t('alarmtree.latching')}
              </label>
              <label className="field-inline">
                <span>{t('alarmtree.form.delay')}</span>
                <input type="number" min={0} max={86400} value={delaySec} onChange={(e) => setDelaySec(e.target.value)} />
              </label>
            </div>
          </>
        )}
        <label className="field">
          <span>{t('alarmtree.guidance')}</span>
          <textarea rows={3} maxLength={4000} value={guidance} onChange={(e) => setGuidance(e.target.value)} />
        </label>
        {save.isError && <ErrorBox error={save.error} />}
        <div className="row wrap">
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            {t('alarmtree.form.save')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('app.cancel')}
          </button>
        </div>
      </form>
    </div>
  );
}
