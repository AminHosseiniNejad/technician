/**
 * One block's differences between two versions, in its own browser window:
 * /machines/:machineId/diff?new=<versionId>&base=<versionId>&block=<blockId>.
 * Opened by "Open" on a row of the comparison in the History tab.
 */
import { useEffect } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useMachine, useVersions } from '../api/hooks';
import { useT } from '../i18n';
import { BlockDiffView } from './BlockDiffView';

export function blockDiffPath(machineId: string, newer: string, base: string, blockId: string): string {
  const q = new URLSearchParams({ new: newer, base, block: blockId });
  return `/machines/${encodeURIComponent(machineId)}/diff?${q.toString()}`;
}

/** A separate window per block (browsers set to open pop-ups as tabs use a tab). */
export function openBlockDiffWindow(machineId: string, newer: string, base: string, blockId: string): void {
  window.open(blockDiffPath(machineId, newer, base, blockId), '_blank', 'noopener,popup,width=1280,height=900');
}

export function BlockDiffPage() {
  const t = useT();
  const { machineId = '' } = useParams();
  const [params] = useSearchParams();
  const newer = params.get('new') ?? '';
  const base = params.get('base') ?? '';
  const blockId = params.get('block') ?? '';
  const machine = useMachine(machineId);
  const versions = useVersions(machineId);
  const label = (id: string) => {
    const v = versions.data?.find((x) => x.id === id);
    return v ? `#${v.seq}${v.label ? ` ${v.label}` : ''}` : '';
  };
  const title = `${blockId}: ${label(newer)} ↔ ${label(base)}`;
  useEffect(() => {
    document.title = machine.data ? `${machine.data.name} · ${title}` : title;
  }, [machine.data, title]);

  if (!newer || !base || !blockId) return <div className="page muted">{t('versions.compareSame')}</div>;
  return (
    <div className="page compare-page">
      <h1>
        {t('versions.compare')}
        {machine.data && <span className="muted"> · {machine.data.name}</span>}
      </h1>
      <p className="muted">
        {t('versions.compareNew')}: {label(newer)} · {t('versions.compareBase')}: {label(base)}
      </p>
      <BlockDiffView newer={newer} base={base} blockId={blockId} />
    </div>
  );
}
