import { useState } from 'react';
import type { InterfaceSection, Member } from '@technician/api-contract';
import { useT } from '../i18n';
import { Icon } from '../util/Status';

export function InterfaceTable({ sections, defaultOpen }: { sections: InterfaceSection[]; defaultOpen: boolean }) {
  const t = useT();
  const hasOffset = sections.some((s) => s.members.some((m) => m.offset));
  const count = sections.reduce((n, s) => n + s.members.length, 0);
  return (
    <details className="panel interface" open={defaultOpen}>
      <summary>
        <Icon name="chevron" /> {t('code.interface')} <span className="muted small">({count})</span>
      </summary>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{t('code.col.name')}</th>
              <th scope="col">{t('code.col.type')}</th>
              {hasOffset && <th scope="col">{t('code.col.offset')}</th>}
              <th scope="col">{t('code.col.initial')}</th>
              <th scope="col">{t('code.col.comment')}</th>
            </tr>
          </thead>
          {sections.map((s) => (
            <tbody key={s.section}>
              {s.section !== 'None' && (
                <tr className="section-row">
                  <th scope="rowgroup" colSpan={hasOffset ? 5 : 4}>
                    {s.section}
                  </th>
                </tr>
              )}
              {s.members.map((m) => (
                <MemberRows key={m.name} m={m} depth={0} hasOffset={hasOffset} />
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </details>
  );
}

function MemberRows({ m, depth, hasOffset }: { m: Member; depth: number; hasOffset: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(depth < 1);
  const kids = m.members ?? [];
  return (
    <>
      <tr>
        <td style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }}>
          {kids.length > 0 ? (
            <button type="button" className="btn-icon" aria-expanded={open} aria-label={t(open ? 'code.collapse' : 'code.expand')} onClick={() => setOpen(!open)}>
              <span className={open ? 'chev-open' : ''}>
                <Icon name="chevron" />
              </span>
            </button>
          ) : (
            <span className="btn-icon-spacer" />
          )}
          <span className="mono">{m.name}</span>
        </td>
        <td className="mono">{m.datatype}</td>
        {hasOffset && <td className="mono">{m.offset ?? ''}</td>}
        <td className="mono">{m.initial ?? ''}</td>
        <td>{m.comment ?? ''}</td>
      </tr>
      {open && kids.map((k) => <MemberRows key={k.name} m={k} depth={depth + 1} hasOffset={hasOffset} />)}
    </>
  );
}
