import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { ProgramStatus, VersionSummary } from '@technician/api-contract';
import { useProgramStatus, useVersion, useVersions } from '../api/hooks';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n } from '../i18n';
import { formatDateTime, shortHash, toolName } from '../util/format';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { CompareView } from './CompareView';
import { UploadVersion } from './UploadVersion';
import { UploadTokens } from '../sync/UploadTokens';
import { TiaExportKit } from '../sync/TiaExportKit';
import { ChecksumPanel, ConfirmedMarker, ManifestDetails, VersionSourceRows } from '../sync/VersionSync';

export function VersionsTab() {
  const { t } = useI18n();
  const { machineId = '', versionId } = useParams();
  const versions = useVersions(machineId);
  const admin = useIsAdmin();
  const [params, setParams] = useSearchParams();
  const status = useProgramStatus(machineId);

  if (versions.isPending) return <Loading />;
  if (versions.isError) return <ErrorBox error={versions.error} onRetry={() => versions.refetch()} />;
  const list = versions.data;
  const newer = params.get('new') ?? list[0]?.id ?? '';
  const base = params.get('base') ?? list[1]?.id ?? '';
  const setCompare = (n: string, b: string) => {
    const next = new URLSearchParams(params);
    next.set('new', n);
    next.set('base', b);
    next.delete('block');
    setParams(next);
  };

  return (
    <div className="page-section">
      {admin && <UploadVersion machineId={machineId} open={params.get('upload') === '1'} />}
      {admin && <TiaExportKit machineId={machineId} />}
      {admin && <UploadTokens machineId={machineId} />}
      <ChecksumPanel machineId={machineId} status={status.data} versions={list} />
      <h2>{t('versions.title')}</h2>
      {list.length === 0 ? (
        <Empty>{t('versions.empty')}</Empty>
      ) : (
        <ul className="version-list">
          {list.map((v) => (
            <li key={v.id}>
              <VersionCard v={v} machineId={machineId} selected={v.id === versionId} status={status.data} />
            </li>
          ))}
        </ul>
      )}
      {list.length >= 2 && (
        <section className="panel compare" aria-labelledby="compare-h">
          <h2 id="compare-h">{t('versions.compare')}</h2>
          <div className="row wrap">
            <label className="field field-inline">
              <span>{t('versions.compareNew')}</span>
              <select value={newer} onChange={(e) => setCompare(e.target.value, base)}>
                {list.map((v) => (
                  <option key={v.id} value={v.id}>
                    #{v.seq} {v.label ?? ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="field field-inline">
              <span>{t('versions.compareBase')}</span>
              <select value={base} onChange={(e) => setCompare(newer, e.target.value)}>
                {list.map((v) => (
                  <option key={v.id} value={v.id}>
                    #{v.seq} {v.label ?? ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {newer === base ? <p className="muted">{t('versions.compareSame')}</p> : <CompareView machineId={machineId} newer={newer} base={base} />}
        </section>
      )}
    </div>
  );
}

function VersionCard({ v, machineId, selected, status }: { v: VersionSummary; machineId: string; selected: boolean; status: ProgramStatus | undefined }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const d = v.stats.diagnostics;
  const diagTotal = d.error + d.warning + d.info;
  return (
    <article className={`card version-card${selected ? ' is-selected' : ''}`}>
      <header className="version-head">
        <h3>
          #{v.seq} {v.label && <span>{v.label}</span>}
          {selected && <span className="badge">{t('versions.current')}</span>}
        </h3>
        <Link className="btn btn-small" to={`/machines/${machineId}/versions/${v.id}/blocks`}>
          {t('versions.openCode')}
        </Link>
      </header>
      <ConfirmedMarker v={v} status={status} />
      <dl className="kv">
        <VersionSourceRows v={v} />
        <dt>{t('versions.tool')}</dt>
        <dd>{toolName(v.tool, v.toolVersion)}</dd>
        <dt>{t('versions.cpu')}</dt>
        <dd className="mono">
          {v.plc.cpuOrderNumber ?? '?'} {v.plc.firmware ?? ''}
        </dd>
        <dt>{t('versions.hash')}</dt>
        <dd className="mono" title={v.exportHash}>
          {shortHash(v.exportHash)}
        </dd>
        <dt>{t('versions.date')}</dt>
        <dd>
          {formatDateTime(v.createdAt, locale)} · {v.createdBy}
        </dd>
        <dt>{t('versions.stats')}</dt>
        <dd>
          {t('versions.statsLine', { blocks: v.stats.blocks, networks: v.stats.networks, tags: v.stats.tags })}
          {v.stats.unresolved > 0 && (
            <span className="badge badge-unresolved">
              <Icon name="warn" /> {t('versions.unresolvedCount', { n: v.stats.unresolved })}
            </span>
          )}
        </dd>
      </dl>
      <ManifestDetails v={v} />
      {diagTotal > 0 && (
        <div className="diag">
          <button type="button" className="btn btn-ghost btn-small" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span className={open ? 'chev-open' : ''}>
              <Icon name="chevron" />
            </span>
            {t('versions.diagnostics')}: {t('versions.diagnosticsCount', { e: d.error, w: d.warning, i: d.info })}
          </button>
          {open && <Diagnostics versionId={v.id} />}
        </div>
      )}
    </article>
  );
}

function Diagnostics({ versionId }: { versionId: string }) {
  const detail = useVersion(versionId);
  if (detail.isPending) return <Loading />;
  if (detail.isError) return <ErrorBox error={detail.error} />;
  return (
    <ul className="diag-list">
      {detail.data.diagnostics.map((d, i) => (
        <li key={i} className={`diag-item sev-${d.severity}`}>
          <span className={`badge sev-${d.severity}`}>{d.severity}</span> <span className="mono small">{d.code}</span> {d.message}
          {(d.file || d.block) && (
            <span className="muted small">
              {' '}
              ({[d.block, d.file, d.line && `:${d.line}`].filter(Boolean).join(' ')})
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
