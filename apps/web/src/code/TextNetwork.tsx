import type { Access, Language } from '@technician/api-contract';
import { useT } from '../i18n';
import { Icon } from '../util/Status';
import { lineSegments } from './syntax';

export function TextNetwork({
  id,
  text,
  language,
  accesses,
  highlightLine,
  onOperand,
}: {
  id: string;
  text: string;
  language: Language;
  accesses: Access[];
  highlightLine?: number;
  onOperand: (a: Access) => void;
}) {
  const t = useT();
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  return (
    <div className="code-text" role="group">
      <ol className="code-lines">
        {lines.map((line, i) => {
          const ln = i + 1;
          const onLine = accesses.filter((a) => a.line === ln);
          const unresolved = onLine.filter((a) => a.unresolved);
          return (
            <li key={ln} id={`${id}-l${ln}`} className={`code-line${ln === highlightLine ? ' is-target' : ''}${unresolved.length ? ' has-unresolved' : ''}`}>
              <span className="ln" aria-hidden="true">
                {ln}
              </span>
              <code>
                {lineSegments(line, language, onLine).map((s, j) =>
                  s.access ? (
                    <button
                      key={j}
                      type="button"
                      className={`tok tok-operand access-${s.access.kind}${s.access.unresolved ? ' is-unresolved' : ''}`}
                      aria-label={t('code.operand', { raw: s.text })}
                      onClick={() => onOperand(s.access!)}
                    >
                      {s.text}
                    </button>
                  ) : (
                    <span key={j} className={`tok tok-${s.cls}`}>
                      {s.text}
                    </span>
                  ),
                )}
                {unresolved.length > 0 && (
                  <span className="inline-warning">
                    <Icon name="warn" /> {t('code.unresolvedLine')}
                    {unresolved[0]!.note ? ` (${unresolved[0]!.note})` : ''}
                  </span>
                )}
              </code>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
