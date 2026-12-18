/** Tag card section "På HMI": where a PLC operand appears on the HMI screens, with links into the viewer. */
import { Link } from 'react-router-dom';
import { useHmiDevices, useHmiUsage } from '../api/hooks';
import { useT, type MessageKey } from '../i18n';
import { kindLabel } from './HmiCanvas';
import { eventText, hmiHref, usageTarget } from './hmiUtil';

export function HmiUsageSection({ machineId, versionId, k }: { machineId: string; versionId: string; k: string }) {
  const t = useT();
  const usage = useHmiUsage(versionId, k);
  const devices = useHmiDevices(usage.data?.length ? versionId : '');
  if (!usage.data || usage.data.length === 0) return null;
  return (
    <>
      <h3 className="h3">{t('hmi.onHmi')}</h3>
      <ul className="hmi-usage">
        {usage.data.map((u, i) => (
          <li key={i}>
            <Link className="loc" to={hmiHref(machineId, versionId, usageTarget(u, devices.data))} aria-label={`${t('hmi.usage.open')}: ${u.device} / ${u.screen} / ${kindLabel(t, u.itemKind)} ${u.itemName}`}>
              <span className="small muted">
                {u.device} › {u.screen}
              </span>
              <span>
                {kindLabel(t, u.itemKind)} <strong>{u.itemName}</strong>
              </span>
              <span className="small">
                {t(`hmi.role.${u.role}` as MessageKey)}
                {u.role === 'event' && <> · {eventText(t, { event: u.event, action: u.action, tag: u.hmiTag })}</>}
                {u.role !== 'event' && <span className="mono muted"> · {u.hmiTag}</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
