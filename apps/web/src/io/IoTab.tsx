import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { IoPoint, LoopCheck } from '@technician/api-contract';
import { api, isMock } from '../api/client';
import { useIoList, useLoopChecks, useVersions } from '../api/hooks';
import { useI18n, type TFunction } from '../i18n';
import { downloadUrl } from '../util/download';
import { formatDate } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { filterIo, groupIo, ioXrefKey, positionText, splitSafety, type IoFilter, type IoGroup } from './ioUtil';

/** "I/O-lista": the selected program version's I/O points, plus the machine's loop checks. */
export function IoTab() {
  const { t } = useI18n();
  const { machineId = '', versionId = '' } = useParams();
  const io = useIoList(versionId);
  const [f, setF] = useState<IoFilter>({ q: '', direction: '', signal: '' });
  const filtered = useMemo(() => (io.data ? filterIo(io.data, f) : []), [io.data, f]);
  const { normal, safety } = useMemo(() => splitSafety(filtered), [filtered]);
  const groups = useMemo(() => groupIo(normal), [normal]);

  const csv = () => downloadUrl(api.ioCsvUrl(versionId), isMock ? `io-${versionId}.csv` : undefined);
  const xlsx = api.ioXlsxUrl(versionId);

  return (
    <div className="page-section io-tab">
      <LoopCheckList machineId={machineId} versionId={versionId} />

      <div className="page-head">
        <h2>{t('io.title')}</h2>
        <div className="row">
          {xlsx && (
            <button type="button" className="btn" onClick={() => downloadUrl(xlsx)}>
              <Icon name="download" /> {t('io.xlsx')}
            </button>
          )}
          <button type="button" className="btn" onClick={csv}>
            <Icon name="download" /> {t('io.csv')}
          </button>
        </div>
      </div>
      {io.isPending ? (
        <Loading />
      ) : io.isError ? (
        <ErrorBox error={io.error} onRetry={() => io.refetch()} />
      ) : io.data.length === 0 ? (
        <Empty>{t('io.empty')}</Empty>
      ) : (
        <>
          <div className="filters">
            <div className="search-field">
              <Icon name="search" />
              <input type="search" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder={t('io.search')} aria-label={t('io.search')} />
            </div>
            <div className="seg" role="group" aria-label={t('io.col.direction')}>
              {(['', 'input', 'output'] as const).map((d) => (
                <button key={d || 'all'} type="button" className="seg-btn" aria-pressed={f.direction === d} onClick={() => setF({ ...f, direction: d })}>
                  {d ? t(`io.dir.${d}`) : t('lc.filter.all')}
                </button>
              ))}
            </div>
            <div className="seg" role="group" aria-label={t('io.col.signal')}>
              {(['', 'digital', 'analog'] as const).map((s) => (
                <button key={s || 'all'} type="button" className="seg-btn" aria-pressed={f.signal === s} onClick={() => setF({ ...f, signal: s })}>
                  {s ? t(`io.sig.${s}`) : t('lc.filter.all')}
                </button>
              ))}
            </div>
            <label className="check">
              <input type="checkbox" checked={!!f.spareOnly} onChange={(e) => setF({ ...f, spareOnly: e.target.checked })} />
              {t('io.spareOnly')}
            </label>
          </div>
          <p className="small muted" role="status">
            {t('io.shown', { n: filtered.length, total: io.data.length })}
          </p>
          {groups.map((g) => (
            <IoGroupTable key={g.id} group={g} machineId={machineId} versionId={versionId} />
          ))}
          {safety.length > 0 && (
            <section className="io-safety" aria-labelledby="io-safety-h">
              <h3 id="io-safety-h" className="notice notice-safety">
                <Icon name="shield" /> {t('io.safety')}
              </h3>
              {groupIo(safety).map((g) => (
                <IoGroupTable key={g.id} group={g} machineId={machineId} versionId={versionId} safety />
              ))}
            </section>
          )}
          {filtered.length === 0 && <Empty>{t('io.noMatch')}</Empty>}
        </>
      )}
    </div>
  );
}

export function groupTitle(t: TFunction, g: Pick<IoGroup, 'noModule' | 'station' | 'rack' | 'slot' | 'moduleName' | 'moduleOrderNumber'>): string {
  if (g.noModule) return t('io.noModuleGroup');
  return [positionText(g), g.moduleName, g.moduleOrderNumber && `(${g.moduleOrderNumber})`].filter(Boolean).join(' · ');
}

function IoGroupTable({ group, machineId, versionId, safety }: { group: IoGroup; machineId: string; versionId: string; safety?: boolean }) {
  const { t } = useI18n();
  return (
    <section className={`io-group${group.noModule ? ' io-nomodule' : ''}${safety ? ' io-group-safety' : ''}`}>
      <h3 className="io-group-head">
        {group.noModule ? <Icon name="warn" /> : safety ? <Icon name="shield" /> : null} {groupTitle(t, group)}
      </h3>
      {group.noModule && <p className="small notice notice-warn">{t('io.noModuleHint')}</p>}
      <div className="table-wrap">
        <table className="table table-cards io-table">
          <thead>
            <tr>
              <th scope="col">{t('io.col.channel')}</th>
              <th scope="col">{t('io.col.address')}</th>
              <th scope="col">{t('io.col.symbol')}</th>
              <th scope="col">{t('io.col.comment')}</th>
              <th scope="col">{t('io.col.type')}</th>
              <th scope="col">{t('io.col.uses')}</th>
            </tr>
          </thead>
          <tbody>
            {group.points.map((p) => (
              <IoRow key={p.key} p={p} machineId={machineId} versionId={versionId} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function IoRow({ p, machineId, versionId }: { p: IoPoint; machineId: string; versionId: string }) {
  const { t } = useI18n();
  return (
    <tr className={p.safety ? 'io-row-safety' : p.noModule ? 'io-row-nomodule' : undefined}>
      <td data-label={t('io.col.channel')} className="mono">
        {p.noModule ? '–' : p.channel}
      </td>
      <td data-label={t('io.col.address')} className="mono">
        {p.address}
      </td>
      <td data-label={t('io.col.symbol')}>
        {p.symbol ? <span className="mono">{p.symbol}</span> : <span className="muted small">{t('io.spare')}</span>}
        {p.safety && (
          <span className="badge badge-safety">
            <Icon name="shield" /> F
          </span>
        )}
        {p.noModule && (
          <span className="badge badge-unresolved">
            <Icon name="warn" /> {t('io.noModule')}
          </span>
        )}
      </td>
      <td data-label={t('io.col.comment')}>{p.comment ?? ''}</td>
      <td data-label={t('io.col.type')} className="small">
        {t(`io.dir.${p.direction}`)} · {t(`io.sig.${p.signal}`)}
        {p.datatype && <span className="mono"> · {p.datatype}</span>}
      </td>
      <td data-label={t('io.col.uses')}>
        {p.uses > 0 ? (
          <Link
            to={`/machines/${machineId}/versions/${versionId}/blocks?xref=${encodeURIComponent(ioXrefKey(p))}`}
            className="btn btn-small"
            aria-label={t('io.usesLink', { n: p.uses, name: p.symbol ?? p.address })}
          >
            <Icon name="link" /> {p.uses}
          </Link>
        ) : (
          <span className="muted">0</span>
        )}
      </td>
    </tr>
  );
}

// ---------------------------------------------------------------- loop checks list

export function CountsBar({ counts }: { counts: LoopCheck['counts'] }) {
  const { t } = useI18n();
  const done = counts.total - counts.open;
  const pct = counts.total ? Math.round((done / counts.total) * 100) : 0;
  return (
    <div className="loop-progress">
      <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={t('loop.progress')}>
        <div style={{ width: `${pct}%` }} />
        <span>
          {done} / {counts.total}
        </span>
      </div>
      <p className="small loop-counts">
        <span className="res res-ok">
          <Icon name="check" /> {t('loop.ok')} {counts.ok}
        </span>
        <span className="res res-nok">
          <Icon name="cross" /> {t('loop.nok')} {counts.nok}
        </span>
        <span className="res res-na">
          <Icon name="minus" /> {t('loop.na')} {counts.na}
        </span>
        <span className="res res-open">
          <Icon name="clock" /> {t('loop.open')} {counts.open}
        </span>
      </p>
    </div>
  );
}

function LoopCheckList({ machineId, versionId }: { machineId: string; versionId: string }) {
  const { t, locale } = useI18n();
  const checks = useLoopChecks(machineId);
  const versions = useVersions(machineId);
  const seq = (vid: string) => versions.data?.find((v) => v.id === vid)?.seq;
  return (
    <section className="panel loop-list" aria-labelledby="loop-h">
      <div className="page-head">
        <h2 id="loop-h">{t('loop.title')}</h2>
        <Link to={`/machines/${machineId}/versions/${versionId}/io/loop/new`} className="btn btn-primary">
          <Icon name="plus" /> {t('loop.start')}
        </Link>
      </div>
      <p className="small muted">{t('loop.intro')}</p>
      {checks.isPending ? (
        <Loading />
      ) : checks.isError ? (
        <ErrorBox error={checks.error} onRetry={() => checks.refetch()} />
      ) : checks.data.length === 0 ? (
        <Empty>{t('loop.none')}</Empty>
      ) : (
        <ul className="loop-items">
          {checks.data.map((c) => (
            <li key={c.id} className="loop-item">
              <div className="loop-item-head">
                <Link to={`/machines/${machineId}/versions/${c.versionId}/io/loop/${c.id}`} className="loop-item-title">
                  {c.title}
                </Link>
                <span className={`badge ${c.status === 'completed' ? 'status-closed' : 'status-open'}`}>
                  <Icon name={c.status === 'completed' ? 'lock' : 'clock'} /> {t(c.status === 'completed' ? 'loop.completed' : 'loop.inProgress')}
                </span>
              </div>
              <p className="small muted">
                {t('machine.version')} #{seq(c.versionId) ?? '?'} · {c.createdByName} · {formatDate(c.createdAt, locale)}
                {c.completedAt && ` · ${t('loop.completedAt')} ${formatDate(c.completedAt, locale)}`}
              </p>
              <CountsBar counts={c.counts} />
              {c.status === 'completed' && (c.counts.nok > 0 || c.counts.open > 0) && (
                <Link to={`/machines/${machineId}/versions/${versionId}/io/loop/new?recheckOf=${encodeURIComponent(c.id)}`} className="btn btn-small">
                  <Icon name="sync" /> {t('loop.recheck')}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
