import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useBlock } from '../api/hooks';
import { useT } from '../i18n';
import { ErrorBox, Icon, Loading } from '../util/Status';
import { LangBadge } from './Badges';
import { parseTargetHash, useCode } from './CodeContext';
import { InterfaceTable } from './InterfaceTable';
import { NetworkView } from './NetworkView';

export function BlockView({ blockId }: { blockId: string }) {
  const t = useT();
  const { versionId, openOperand, blockHref } = useCode();
  const block = useBlock(versionId, blockId);
  const { hash } = useLocation();
  const target = parseTargetHash(hash);

  // Deep link / xref jump: scroll the target network (or line) into view.
  useEffect(() => {
    if (!block.data || !target) return;
    const el =
      (target.line && document.getElementById(`n${target.network}-l${target.line}`)) || document.getElementById(`n${target.network}`);
    if (!el) return;
    const id = requestAnimationFrame(() => {
      el.scrollIntoView({ behavior: 'smooth', block: target.line ? 'center' : 'start' });
      document.getElementById(`n${target.network}`)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [block.data, hash]); // eslint-disable-line react-hooks/exhaustive-deps

  if (block.isPending) return <Loading />;
  if (block.isError) return <ErrorBox error={block.error} onRetry={() => block.refetch()} />;
  const b = block.data;
  const isData = b.kind === 'DB' || b.kind === 'UDT';
  const instanceTarget = b.instanceOf && /^(FB|SFB)\d+$/.test(b.instanceOf) ? b.instanceOf : undefined;

  return (
    <article className="block-view" aria-labelledby="block-title">
      <header className="block-head">
        <h2 id="block-title">
          <span className="mono block-id">{b.number !== undefined ? `${b.kind}${b.number}` : b.kind}</span> {b.name}
          <LangBadge lang={b.language} />
        </h2>
        {b.title && <p className="block-title">{b.title}</p>}
        <p className="muted small">
          {[b.author && `${t('code.author')}: ${b.author}`, b.version && `${t('code.blockVersion')}: ${b.version}`, b.family && `${t('code.family')}: ${b.family}`]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {b.instanceOf && (
          <p className="small">
            {instanceTarget ? (
              <Link to={blockHref(instanceTarget)}>{t('code.instanceOf', { name: b.instanceOf })}</Link>
            ) : (
              t('code.instanceOf', { name: b.instanceOf })
            )}
          </p>
        )}
        {b.comment && <p className="block-comment">{b.comment}</p>}
        {b.protected && (
          <p className="notice notice-info">
            <Icon name="lock" /> <strong>{t('code.protected')}.</strong> {t('code.protectedNote')}
          </p>
        )}
        {b.safety && (
          <p className="notice notice-safety">
            <span className="badge badge-safety">F</span> <strong>{t('code.safety')}.</strong> {t('code.safetyNote')}
          </p>
        )}
      </header>
      {b.interface.length > 0 && <InterfaceTable sections={b.interface} defaultOpen={isData || b.protected} />}
      {!isData && !b.protected && (
        <div className="networks">
          {b.networks.length === 0 && <p className="muted">{t('code.noNetworks')}</p>}
          {b.networks.map((n) => (
            <NetworkView
              key={n.index}
              network={n}
              isTarget={target?.network === n.index}
              targetLine={target?.line}
              targetPart={target?.part}
              onOperand={(raw) => openOperand(raw, b.id)}
            />
          ))}
        </div>
      )}
    </article>
  );
}
