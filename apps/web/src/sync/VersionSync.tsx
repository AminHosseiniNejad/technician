/** Versioner tab additions (v0.6): source, export manifest, "confirmed against the CPU", checksum panel. */
import { useState } from 'react';
import type { ExportManifest, ProgramStatus, VersionSummary } from '@technician/api-contract';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n } from '../i18n';
import { formatDateTime } from '../util/format';
import { Icon } from '../util/Status';
import { isZeroHex, sameHex, skipReasonKey, versionRef } from './programSync';
import { ConfirmProgramDialog, CopyButton, Hex } from './SyncUi';
import type { VersionSummarySync } from './types';

/** dt/dd rows for the version card's key-value list. */
export function VersionSourceRows({ v }: { v: VersionSummary }) {
  const { t } = useI18n();
  const s = v as VersionSummarySync;
  if (!s.source) return null;
  return (
    <>
      <dt>{t('sync.version.source')}</dt>
      <dd>
        {s.source === 'tia-export-helper' ? (
          <>
            <Icon name="upload" /> {s.uploadTokenName ? t('sync.version.helper', { token: s.uploadTokenName }) : t('sync.version.helperNoToken')}
          </>
        ) : (
          t('sync.version.manual')
        )}
      </dd>
    </>
  );
}

/** "Bekräftad mot CPU:n" on the version the checksum baseline belongs to. */
export function ConfirmedMarker({ v, status }: { v: VersionSummary; status: ProgramStatus | undefined }) {
  const { t, locale } = useI18n();
  const b = status?.drift?.baseline;
  if (!b || b.versionId !== v.id) return null;
  return (
    <p className="badge badge-confirmed">
      <Icon name="shield" /> {t('sync.version.confirmed')}
      <span className="badge-sub"> · {t('sync.version.confirmedBy', { date: formatDateTime(b.confirmedAt, locale), name: b.confirmedByName })}</span>
    </p>
  );
}

/** The helper's manifest.json, collapsed by default. */
export function ManifestDetails({ v }: { v: VersionSummary }) {
  const m = (v as VersionSummarySync).manifest;
  if (!m) return null;
  return <ManifestView m={m} />;
}

export function ManifestView({ m }: { m: ExportManifest }) {
  const { t, locale } = useI18n();
  const admin = useIsAdmin();
  const n = m.skipped.length;
  return (
    <details className="manifest">
      <summary>
        <Icon name="chevron" />
        {n > 0 && <Icon name="warn" />} {n > 0 ? t('sync.manifest.summarySkipped', { n }) : t('sync.manifest.summary')}
      </summary>
      <dl className="kv">
        <dt>{t('sync.manifest.tia')}</dt>
        <dd>{m.tiaVersion}</dd>
        <dt>{t('sync.manifest.project')}</dt>
        <dd className="mono">{m.project}</dd>
        <dt>{t('sync.manifest.exportedAt')}</dt>
        <dd>{formatDateTime(m.exportedAt, locale)}</dd>
        {admin && m.exportedBy && (
          <>
            <dt>{t('sync.manifest.exportedBy')}</dt>
            <dd className="mono">{m.exportedBy}</dd>
          </>
        )}
        <dt>{t('sync.manifest.tool')}</dt>
        <dd className="mono">
          {m.tool} {m.toolVersion}
        </dd>
        <dt>{t('sync.manifest.hardware')}</dt>
        <dd>{m.hardware ? t('sync.manifest.hwYes') : t('sync.manifest.hwNo')}</dd>
      </dl>
      <div className="table-wrap">
        <table className="table">
          <caption className="visually-hidden">{t('sync.manifest.plcCaption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('sync.manifest.plc')}</th>
              <th scope="col" className="num">
                {t('sync.manifest.blocks')}
              </th>
              <th scope="col" className="num">
                {t('sync.manifest.types')}
              </th>
              <th scope="col" className="num">
                {t('sync.manifest.tagTables')}
              </th>
            </tr>
          </thead>
          <tbody>
            {m.plcs.map((p) => (
              <tr key={p.name}>
                <th scope="row" className="mono">
                  {p.name}
                </th>
                <td className="num">{p.blocks}</td>
                <td className="num">{p.types}</td>
                <td className="num">{p.tagTables}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {n === 0 ? (
        <p className="small muted">{t('sync.manifest.noneSkipped')}</p>
      ) : (
        <>
          <h4 className="small manifest-skipped-h">
            <Icon name="lock" /> {t('sync.manifest.skipped', { n })}
          </h4>
          <p className="small muted">{t('sync.manifest.skippedNote')}</p>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t('sync.manifest.plc')}</th>
                  <th scope="col">{t('sync.manifest.block')}</th>
                  <th scope="col">{t('sync.manifest.reason')}</th>
                </tr>
              </thead>
              <tbody>
                {m.skipped.map((s) => {
                  const key = skipReasonKey(s.reason);
                  return (
                    <tr key={`${s.plc}/${s.name}`}>
                      <td className="mono">{s.plc}</td>
                      <td className="mono">{s.name}</td>
                      <td>{key ? t(key) : s.reason}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </details>
  );
}

/** Checksum section: current vs. baseline per program, shortened hex with copy. Shown when drift data exists. */
export function ChecksumPanel({ machineId, status, versions }: { machineId: string; status: ProgramStatus | undefined; versions: VersionSummary[] }) {
  const { t, locale } = useI18n();
  const admin = useIsAdmin();
  const [confirming, setConfirming] = useState(false);
  const d = status?.drift;
  if (!status || !d || (!d.current && !d.baseline)) return null;
  const latest = status.latestVersionId ?? versions[0]?.id;
  const latestLabel = versionRef(versions, latest);
  const baseLabel = d.baseline ? versionRef(versions, d.baseline.versionId) : '';
  const rows = (['standard', 'safety'] as const).filter((k) => d.current?.[k] !== undefined || d.baseline?.[k] !== undefined || d.nodes[k]);
  const label = (k: 'standard' | 'safety') => t(k === 'standard' ? 'sync.checksum.standard' : 'sync.checksum.safety');

  return (
    <section className="panel checksum-panel" aria-labelledby="checksum-h">
      <h2 id="checksum-h">{t('sync.checksum.title')}</h2>
      <p className="small muted">{t('sync.checksum.intro')}</p>
      <div className="table-wrap">
        <table className="table table-cards">
          <thead>
            <tr>
              <th scope="col">{t('sync.checksum.kind')}</th>
              <th scope="col">{t('sync.checksum.current')}</th>
              <th scope="col">{d.baseline ? t('sync.checksum.baseline', { version: baseLabel }) : t('sync.version.confirmed')}</th>
              <th scope="col">{t('sync.checksum.compare')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((k) => {
              const cur = d.current?.[k];
              const base = d.baseline?.[k];
              const differs = !!d.baseline && (!sameHex(cur, base) || isZeroHex(cur));
              return (
                <tr key={k}>
                  <th scope="row" data-label={t('sync.checksum.kind')}>
                    {label(k)}
                    {d.nodes[k] && <div className="small muted mono">{d.nodes[k]}</div>}
                  </th>
                  <td data-label={t('sync.checksum.current')}>
                    <span className="row">
                      <Hex value={cur} />
                      {cur && <CopyButton text={cur} label={t('sync.checksum.copy', { what: `${label(k)} – ${t('sync.checksum.current')}` })} />}
                    </span>
                  </td>
                  <td data-label={t('sync.version.confirmed')}>
                    {base ? (
                      <span className="row">
                        <Hex value={base} />
                        <CopyButton text={base} label={t('sync.checksum.copy', { what: `${label(k)} – ${baseLabel}` })} />
                      </span>
                    ) : (
                      <span className="muted">–</span>
                    )}
                  </td>
                  <td data-label={t('sync.checksum.compare')}>
                    {!d.baseline ? (
                      <span className="muted">–</span>
                    ) : differs ? (
                      <span className="badge badge-differs">
                        <Icon name="warn" /> {t('sync.checksum.differs')}
                      </span>
                    ) : (
                      <span className="badge badge-same">
                        <Icon name="check" /> {t('sync.checksum.same')}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {d.current && <p className="small muted">{t('sync.checksum.read', { date: formatDateTime(d.current.at, locale), quality: d.current.quality })}</p>}
      {d.driftSince && (
        <p className="small">
          <Icon name="warn" /> {t('sync.checksum.since', { date: formatDateTime(d.driftSince, locale) })}
        </p>
      )}
      {d.baseline ? (
        <p className="small">
          {t('sync.version.confirmed')} ({baseLabel}): {t('sync.version.confirmedBy', { date: formatDateTime(d.baseline.confirmedAt, locale), name: d.baseline.confirmedByName })}
        </p>
      ) : (
        <p className="small">{t('sync.checksum.noBaseline')}</p>
      )}
      {/* hidden once the latest version is confirmed and the CPU still matches it: nothing left to confirm */}
      {admin && latest && d.current && !(status.state === 'ok' && d.baseline?.versionId === latest) && (
        <button type="button" className="btn" onClick={() => setConfirming(true)}>
          <Icon name="check" /> {t('sync.confirm.button', { version: latestLabel })}
        </button>
      )}
      {confirming && latest && (
        <ConfirmProgramDialog machineId={machineId} versionId={latest} versionLabel={latestLabel} status={status} onClose={() => setConfirming(false)} />
      )}
    </section>
  );
}
