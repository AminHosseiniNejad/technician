import { Link } from 'react-router-dom';
import type { Access, Network, NetworkText, Operand } from '@technician/api-contract';
import { useT } from '../i18n';
import { Icon } from '../util/Status';
import { LangBadge } from './Badges';
import { GraphDiagram } from './GraphDiagram';
import { TextNetwork } from './TextNetwork';
import { NetworkTextView } from './NetworkTextView';
import { Loading } from '../util/Status';

export function NetworkView({
  network,
  isTarget,
  targetLine,
  targetPart,
  onOperand,
  onLog,
  logCount = 0,
  logHref,
  asText = false,
  onToggleText,
  text,
  textState,
  blockId,
}: {
  network: Network;
  /** Block of the network (online values). */
  blockId?: string;
  isTarget: boolean;
  targetLine?: number;
  targetPart?: string;
  onOperand: (raw: string) => void;
  /** "Lägg till i loggboken" for this network. */
  onLog?: () => void;
  logCount?: number;
  logHref?: string;
  /** 'Som text' is on for this network. */
  asText?: boolean;
  onToggleText?: () => void;
  text?: NetworkText;
  textState?: 'loading' | 'error' | 'ready';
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
          {onToggleText && (
            <button type="button" className="btn btn-small btn-astext" aria-pressed={asText} onClick={onToggleText}>
              {t('text.asText')}
            </button>
          )}
          {logCount > 0 && logHref && (
            <Link className="badge badge-log" to={logHref} title={t('log.count', { n: logCount })}>
              <Icon name="book" /> <span aria-hidden="true">{logCount}</span>
              <span className="visually-hidden">{t('log.count', { n: logCount })}</span>
            </Link>
          )}
          {onLog && (
            <button type="button" className="btn-icon" onClick={onLog} aria-label={t('log.addToLogFor', { label: t('code.network', { n: network.index }) })} title={t('log.addToLog')}>
              <Icon name="book" />
              <Icon name="plus" />
            </button>
          )}
          <a href={`#${id}`} className="btn-icon" aria-label={t('code.copyLink')} title={t('code.copyLink')}>
            <Icon name="link" />
          </a>
        </div>
      </header>
      {network.comment && <p className="network-comment">{network.comment}</p>}
      {asText && (
        <div className="network-astext">
          {textState === 'loading' ? <Loading /> : textState === 'error' || !text ? <p className="muted small">{t('text.unavailable')}</p> : <NetworkTextView text={text} idPrefix={id} />}
        </div>
      )}
      <div className="network-body" hidden={asText}>
        {network.body.kind === 'text' ? (
          <TextNetwork
            id={id}
            text={network.body.text}
            language={network.language}
            accesses={network.accesses}
            blockId={blockId}
            highlightLine={isTarget ? targetLine : undefined}
            onOperand={(a: Access) => onOperand(a.operand.raw)}
          />
        ) : (
          <GraphDiagram
            body={network.body}
            language={network.language === 'FBD' ? 'FBD' : 'LAD'}
            accesses={network.accesses}
            highlightPart={isTarget ? targetPart : undefined}
            blockId={blockId}
            onOperand={(o: Operand) => onOperand(o.raw)}
          />
        )}
      </div>
    </section>
  );
}
