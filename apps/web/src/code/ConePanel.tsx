import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ConeNode, EntryLink } from '@technician/api-contract';
import { useBlocks, useCone } from '../api/hooks';
import { useT, type MessageKey } from '../i18n';
import { useOpenEntryForm } from '../logbook/EntryForm';
import { networkLink, xrefLink } from '../logbook/links';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { useCode } from './CodeContext';
import { coneStats, flattenCone } from './coneUtil';
import { LiveValueBadge, useLive, useRegisterLiveKeys } from '../online/LiveContext';
import { coneSatisfaction, type Satisfaction } from '../online/liveValues';
import { staleIn } from '../online/useLive';
import { isLiveKey } from './onlineKeys';

const KIND_KEY: Record<ConeNode['kind'], MessageKey> = {
  input: 'cone.kind.input',
  output: 'cone.kind.output',
  memory: 'cone.kind.memory',
  db: 'cone.kind.db',
  local: 'cone.kind.local',
  other: 'cone.kind.other',
};

const DEPTHS = [2, 4, 6];

/**
 * "Varför inte?": the conditions behind a written operand as an indented checklist, in the
 * expression's own order. Ticks are only a help for the person checking; nothing is stored.
 */
export function ConePanel({ rootKey, rootLabel }: { rootKey: string; rootLabel?: string }) {
  const t = useT();
  const { machineId, versionId, blockHref, openKey } = useCode();
  const [depth, setDepth] = useState(4);
  const cone = useCone(versionId, rootKey, depth);
  const blocks = useBlocks(versionId);
  const openForm = useOpenEntryForm();
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const rows = useMemo(() => (cone.data ? flattenCone(cone.data.root) : []), [cone.data]);
  // Online: every condition of the cone (and the target) shows its value and whether it is met.
  const live = useLive();
  const liveKeys = useMemo(() => [...new Set([rootKey, ...rows.map((r) => r.node.key)].filter(isLiveKey))].sort(), [rootKey, rows]);
  useRegisterLiveKeys('cone', liveKeys);
  const satOf = (need: 0 | 1, key: string): { sat: Satisfaction; stale: boolean } => {
    const cell = live?.state.values.get(key);
    return { sat: coneSatisfaction(need, cell), stale: !!(live && cell && staleIn(live.state, cell, live.samplingMs)) };
  };

  if (cone.isPending) return <Loading />;
  if (cone.isError) return <ErrorBox error={cone.error} onRetry={() => cone.refetch()} />;
  const c = cone.data;
  const stats = coneStats(c);
  const blockOf = (id: string) => blocks.data?.find((b) => b.id === id);
  const wlabel = (w: { blockId: string; network: number }) => {
    const b = blockOf(w.blockId);
    return `${b ? (b.number !== undefined ? `${b.kind}${b.number}` : b.kind) : w.blockId} · ${t('code.network', { n: w.network })}`;
  };

  const toLog = () => {
    const links: EntryLink[] = [xrefLink(c.root.key, c.root.label || rootLabel || rootKey, versionId)];
    for (const w of c.root.writers) {
      const b = blockOf(w.blockId);
      if (b && !links.some((l) => l.ref === `${b.id}#${w.network}`)) links.push(networkLink(b, w.network, versionId));
    }
    openForm({ machineId, versionId, links, type: 'fault' });
  };
  const toggle = (id: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="cone">
      <p className="cone-root">
        <span className="mono xref-label">{c.root.label || rootLabel}</span> <span className="badge need-1">{t('cone.need1')}</span>
        {live && <LiveValueBadge k={isLiveKey(c.root.key) ? c.root.key : undefined} />}
      </p>
      {live && (
        <p className="notice notice-info small cone-live-summary" role="status">
          <Icon name="sync" />{' '}
          {(() => {
            const failing = rows.filter((r) => satOf(r.need, r.node.key).sat === 'no').length;
            const unknown = rows.filter((r) => satOf(r.need, r.node.key).sat === 'unknown').length;
            return `${failing ? t('online.cone.failing', { n: failing }) : t('online.cone.allMet')}${unknown ? ` · ${t('online.cone.unknown', { n: unknown })}` : ''}`;
          })()}
        </p>
      )}
      <p className="muted small">{t('cone.intro')}</p>
      {c.root.writers.length > 0 && (
        <ul className="cone-writers">
          {c.root.writers.map((w, i) => (
            <li key={i}>
              <Link to={blockHref(w.blockId, { network: w.network })}>{wlabel(w)}</Link>
              <code className="small mono cone-wtext">{w.text}</code>
            </li>
          ))}
        </ul>
      )}
      <div className="row wrap cone-tools">
        <div className="seg" role="group" aria-label={t('cone.depth')}>
          {DEPTHS.map((d) => (
            <button key={d} type="button" className="seg-btn" aria-pressed={depth === d} onClick={() => setDepth(d)}>
              {t('cone.depthN', { n: d })}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-small" onClick={toLog}>
          <Icon name="book" /> {t('log.addToLog')}
        </button>
      </div>
      <p className="small muted">
        {t('cone.stats', { n: stats.conditions, inputs: stats.inputs, cycles: stats.cycles })}
        {checked.size > 0 && ` · ${t('cone.checked', { n: checked.size, total: rows.length })}`}
      </p>
      {c.truncated && (
        <p className="notice notice-warn small">
          <Icon name="warn" /> {t('cone.truncated')}
        </p>
      )}
      {rows.length === 0 ? (
        <Empty>{c.root.writers.length ? t('cone.noConditions') : t('cone.notWritten')}</Empty>
      ) : (
        <ul className="cone-list">
          {rows.map((r) => (
            <li key={r.id} className={`cone-row${checked.has(r.id) ? ' is-checked' : ''}`} style={{ paddingLeft: `${(r.level - 1) * 1.1}rem` }}>
              <label className="cone-check">
                <input type="checkbox" checked={checked.has(r.id)} onChange={() => toggle(r.id)} />
                <span className="visually-hidden">{t('cone.checkedLabel', { label: r.node.label })}</span>
              </label>
              <div className="cone-main">
                <div className="cone-line">
                  <button type="button" className="tok tok-operand mono" onClick={() => openKey(r.node.key, r.node.label)}>
                    {r.node.label}
                  </button>
                  <span className={`badge need-${r.need}`}>{r.need ? t('cone.need1') : t('cone.need0')}</span>
                  <span className="badge">{t(KIND_KEY[r.node.kind])}</span>
                  {r.node.cycle && (
                    <span className="badge badge-cycle" title={t('cone.cycleHint')}>
                      ↺ {t('cone.cycle')}
                    </span>
                  )}
                  {r.cutOff && <span className="badge">{t('cone.cutOff')}</span>}
                </div>
                {live && isLiveKey(r.node.key) && <ConeLive need={r.need} k={r.node.key} {...satOf(r.need, r.node.key)} />}
                {r.node.channel && (
                  <div className="small">
                    {t('cone.channel')}: <span className="mono">{r.node.channel}</span>
                  </div>
                )}
                {!r.node.cycle && r.node.writers.length > 0 && (
                  <div className="small cone-wlinks">
                    {t('cone.writtenIn')}{' '}
                    {r.node.writers.map((w, i) => (
                      <Link key={i} to={blockHref(w.blockId, { network: w.network })} title={w.text}>
                        {wlabel(w)}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Live value of one condition and whether it is met (✓/✗ with text, never colour only). */
function ConeLive({ k, sat, stale }: { need: 0 | 1; k: string; sat: Satisfaction; stale: boolean }) {
  const t = useT();
  return (
    <div className={`cone-live sat-${sat}${stale ? ' is-stale' : ''}`}>
      <span className="small muted">{t('online.now')}</span> <LiveValueBadge k={k} />{' '}
      <span className="cone-sat">
        <span aria-hidden="true">{sat === 'yes' ? '✓' : sat === 'no' ? '✗' : '?'}</span>{' '}
        {sat === 'yes' ? t('online.cone.met') : sat === 'no' ? t('online.cone.notMet') : t('online.cone.unknownOne')}
        {stale && sat !== 'unknown' ? ` (${t('online.staleShort')})` : ''}
      </span>
    </div>
  );
}
