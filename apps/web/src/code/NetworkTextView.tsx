import type { Assignment, NetworkText } from '@technician/api-contract';
import { useT } from '../i18n';
import { Icon } from '../util/Status';
import { useCode } from './CodeContext';
import { assignmentTokens, splitAnnotation, type ExprToken } from './exprText';
import { LiveValueBadge } from '../online/LiveContext';
import { isLiveKey } from './onlineKeys';

/** Tokens with every operand as a button (opens the xref sheet / tag card). */
export function ExprLine({ tokens }: { tokens: ExprToken[] }) {
  const t = useT();
  const { openKey } = useCode();
  return (
    <code className="expr-line">
      {tokens.map((tok, i) =>
        tok.t === 'ref' ? (
          <span key={i}>
            <button
              type="button"
              className={`tok tok-operand expr-ref${tok.target ? ' expr-target' : ''}`}
              aria-label={t('code.operand', { raw: tok.text })}
              onClick={() => openKey(tok.key, tok.label)}
            >
              {tok.text}
            </button>
            {isLiveKey(tok.key) && <LiveValueBadge k={tok.key} />}
          </span>
        ) : (
          <span key={i} className={`tok tok-${tok.t === 'kw' ? 'kw' : tok.t === 'const' ? 'number' : tok.t === 'opaque' ? 'opaque' : tok.t === 'op' ? 'op' : 'text'}`}>
            {tok.text}
          </span>
        ),
      )}
    </code>
  );
}

const KIND_LABEL = { '=': 'text.kind.assign', S: 'text.kind.set', R: 'text.kind.reset', 'call-out': 'text.kind.callOut' } as const;

export function AssignmentRow({ a, showWhy = true }: { a: Assignment; showWhy?: boolean }) {
  const t = useT();
  const { openCone } = useCode();
  return (
    <li className="assign">
      <span className={`badge assign-kind assign-${a.kind === 'call-out' ? 'out' : a.kind === '=' ? 'eq' : a.kind}`} title={t(KIND_LABEL[a.kind])}>
        {a.kind === 'call-out' ? '→' : a.kind}
        <span className="visually-hidden"> {t(KIND_LABEL[a.kind])}</span>
      </span>
      <ExprLine tokens={assignmentTokens(a)} />
      {showWhy && (
        <button type="button" className="btn btn-small btn-why" onClick={() => openCone(a.target.key, a.target.label)}>
          <Icon name="help" /> {t('cone.whyNot')}
        </button>
      )}
    </li>
  );
}

/** "Som text": one network as assignments, notes for opaque parts, STL/SCL source with annotations. */
export function NetworkTextView({ text, idPrefix }: { text: NetworkText; idPrefix: string }) {
  const t = useT();
  return (
    <div className="net-text">
      {text.assignments.length > 0 ? (
        <ul className="assign-list" aria-label={t('text.assignments')}>
          {text.assignments.map((a, i) => (
            <AssignmentRow key={i} a={a} />
          ))}
        </ul>
      ) : (
        <p className="muted small">{t('text.noAssignments')}</p>
      )}
      {text.notes.length > 0 && (
        <div className="notice notice-info small net-text-notes">
          <Icon name="warn" />
          <div>
            <strong>{t('text.notes')}</strong>
            <ul>
              {text.notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {text.source && (
        <details className="net-source">
          <summary>{t('text.source', { lang: text.language })}</summary>
          <ol className="code-lines">
            {text.source.replace(/\r\n/g, '\n').split('\n').map((line, i) => {
              const { code, note } = splitAnnotation(line);
              return (
                <li key={i} id={`${idPrefix}-src-${i + 1}`} className="code-line">
                  <span className="ln" aria-hidden="true">
                    {i + 1}
                  </span>
                  <code>
                    {code}
                    {note && <span className="src-note"> // {note}</span>}
                  </code>
                </li>
              );
            })}
          </ol>
        </details>
      )}
    </div>
  );
}
