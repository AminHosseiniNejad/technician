import type { Access, Network, Operand } from '@technician/api-contract';
import { useT } from '../i18n';
import { Icon } from '../util/Status';
import { LangBadge } from './Badges';
import { GraphDiagram } from './GraphDiagram';
import { TextNetwork } from './TextNetwork';

export function NetworkView({
  network,
  isTarget,
  targetLine,
  targetPart,
  onOperand,
}: {
  network: Network;
  isTarget: boolean;
  targetLine?: number;
  targetPart?: string;
  onOperand: (raw: string) => void;
}) {
  const t = useT();
  const id = `n${network.index}`;
  const unresolved = network.accesses.some((a) => a.unresolved);
  return (
    <section id={id} className={`network${isTarget ? ' is-target' : ''}`} aria-labelledby={`${id}-title`} tabIndex={-1}>
      <header className="network-head">
        <h3 id={`${id}-title`}>
          <span className="network-no">{t('code.network', { n: network.index })}</span>
          {network.title && <span className="network-title">{network.title}</span>}
        </h3>
        <div className="network-tools">
          {unresolved && (
            <span className="badge badge-unresolved">
              <Icon name="warn" /> {t('code.unresolvedLine')}
            </span>
          )}
          <LangBadge lang={network.language} />
          <a href={`#${id}`} className="btn-icon" aria-label={t('code.copyLink')} title={t('code.copyLink')}>
            <Icon name="link" />
          </a>
        </div>
      </header>
      {network.comment && <p className="network-comment">{network.comment}</p>}
      <div className="network-body">
        {network.body.kind === 'text' ? (
          <TextNetwork
            id={id}
            text={network.body.text}
            language={network.language}
            accesses={network.accesses}
            highlightLine={isTarget ? targetLine : undefined}
            onOperand={(a: Access) => onOperand(a.operand.raw)}
          />
        ) : (
          <GraphDiagram
            body={network.body}
            language={network.language === 'FBD' ? 'FBD' : 'LAD'}
            accesses={network.accesses}
            highlightPart={isTarget ? targetPart : undefined}
            onOperand={(o: Operand) => onOperand(o.raw)}
          />
        )}
      </div>
    </section>
  );
}
