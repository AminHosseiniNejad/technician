import { api, isMock } from '../api/client';
import { useMachineLifecycle } from '../api/hooks';
import { useI18n } from '../i18n';
import { downloadUrl } from '../util/download';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { LifecycleTable, MigrationCta, StatTiles } from './LifecycleUi';
import { isObsolete, sortItems } from './lifecycleUtil';

/**
 * Lifecycle section of the Hardware tab. Lifecycle data covers the machine's latest program version:
 * for that version the hardware table itself shows status and advisories; for older versions the
 * latest version's items are listed here instead.
 */
export function MachineLifecycleSection({ machineId, versionId }: { machineId: string; versionId: string }) {
  const { t } = useI18n();
  const lc = useMachineLifecycle(machineId);
  const sbom = () => downloadUrl(api.sbomUrl(machineId), isMock ? `sbom-${machineId}.json` : undefined);
  return (
    <section className="page-section" aria-labelledby="hw-lc">
      <div className="page-head">
        <h2 id="hw-lc">{t('lc.machineTitle')}</h2>
        <button type="button" className="btn" onClick={sbom}>
          <Icon name="download" /> {t('lc.sbom')}
        </button>
      </div>
      {lc.isPending ? (
        <Loading />
      ) : lc.isError ? (
        <ErrorBox error={lc.error} onRetry={() => lc.refetch()} />
      ) : lc.data.items.length === 0 ? (
        <Empty>{t('hw.empty')}</Empty>
      ) : (
        <>
          <StatTiles counts={lc.data.counts} openAdvisories={lc.data.openAdvisories} />
          {lc.data.items.some((i) => isObsolete(i.status)) && (
            <div className="notice notice-info lc-cta-box">
              <span>{t('lc.ctaText')}</span>
              <MigrationCta />
            </div>
          )}
          {lc.data.items[0]!.versionId !== versionId && (
            <>
              <p className="notice notice-info small">{t('lc.latestOnly')}</p>
              <LifecycleTable items={sortItems(lc.data.items)} showMachine={false} showCta={false} />
            </>
          )}
        </>
      )}
    </section>
  );
}
