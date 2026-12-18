/**
 * Program status banner above the machine tabs (v0.6): change-logged, drift, unconfirmed, no-version.
 * Icon + heading + plain text (never colour only), with the next step as an action.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useProgramStatus, useVersions } from '../api/hooks';
import { useIsAdmin } from '../auth/AuthContext';
import { useI18n } from '../i18n';
import { formatDate, formatDateTime } from '../util/format';
import { Icon } from '../util/Status';
import { programBanner, versionRef } from './programSync';
import { ConfirmProgramDialog, useMachinePaths } from './SyncUi';

export function ProgramStatusBanner({ machineId }: { machineId: string }) {
  const { t, locale } = useI18n();
  const status = useProgramStatus(machineId);
  const versions = useVersions(machineId);
  const admin = useIsAdmin();
  const paths = useMachinePaths();
  const [confirming, setConfirming] = useState(false);
  const [confirmed, setConfirmed] = useState<string | null>(null);

  const list = versions.data ?? [];
  const b = programBanner(status.data, list);
  if (!b || !status.data) {
    return confirmed ? (
      <p className="notice notice-ok program-banner" role="status">
        <Icon name="check" /> {t('sync.confirm.done', { version: confirmed })}
      </p>
    ) : null;
  }
  const s = status.data;
  const vars = {
    version: b.vars.version ?? '',
    n: b.vars.n ?? 0,
    since: formatDateTime(b.vars.sinceIso, locale),
    date: formatDate(b.vars.dateIso, locale),
  };
  const confirmLabel = b.confirmVersionId ? versionRef(list, b.confirmVersionId) : '';
  const toneClass = b.tone === 'error' ? 'notice-error' : b.tone === 'warn' ? 'notice-warn' : 'notice-info';

  return (
    <section className={`notice ${toneClass} program-banner program-${b.state}`} aria-labelledby="program-banner-h">
      <Icon name={b.icon} />
      <div className="program-banner-body">
        <h2 id="program-banner-h" className="h3">
          <span className="visually-hidden">{t('sync.banner.label')}: </span>
          {t(b.titleKey)}
        </h2>
        <p>{t(b.textKey, vars)}</p>

        {b.state === 'drift' && s.drift?.logbookEntryId && (
          <p>
            <Link to={paths.entry(s.drift.logbookEntryId)}>
              <Icon name="book" /> {t('sync.banner.drift.entry')}
            </Link>
          </p>
        )}

        {b.state === 'change-logged' && s.changesAfterUpload.length > 0 && (
          <div>
            <h3 className="small program-banner-sub">{t('sync.banner.changeLogged.entries')}</h3>
            <ul className="program-changes">
              {s.changesAfterUpload.map((c) => (
                <li key={c.entryId}>
                  <Link to={paths.entry(c.entryId)}>{c.title}</Link>{' '}
                  <span className="small muted">
                    {formatDateTime(c.occurredAt, locale)} · {c.authorName}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {b.state === 'drift' && (
          <details className="program-howto">
            <summary>{t('sync.banner.drift.howTitle')}</summary>
            <ol>
              <li>{t('sync.banner.drift.step1')}</li>
              <li>{t('sync.banner.drift.step2')}</li>
              <li>{t('sync.banner.drift.step3')}</li>
              <li>{t('sync.banner.drift.step4')}</li>
            </ol>
          </details>
        )}

        {(b.state === 'drift' || b.state === 'unconfirmed') && <p className="small muted">{t('sync.banner.readOnly')}</p>}

        <div className="row wrap">
          {b.upload &&
            (admin ? (
              <Link className="btn btn-primary" to={paths.upload}>
                <Icon name="upload" /> {t('sync.banner.upload')}
              </Link>
            ) : (
              <p className="small">{t('sync.banner.askAdmin')}</p>
            ))}
          {admin && b.confirmVersionId && (
            <button type="button" className="btn" onClick={() => setConfirming(true)}>
              <Icon name="check" /> {t('sync.confirm.button', { version: confirmLabel })}
            </button>
          )}
        </div>
      </div>
      {confirming && b.confirmVersionId && (
        <ConfirmProgramDialog
          machineId={machineId}
          versionId={b.confirmVersionId}
          versionLabel={confirmLabel}
          status={s}
          onClose={() => setConfirming(false)}
          onDone={() => setConfirmed(confirmLabel)}
        />
      )}
    </section>
  );
}
