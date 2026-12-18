import { useState } from 'react';
import type { InterfaceSection, Member } from '@technician/api-contract';
import { useT } from '../i18n';
import { Icon } from '../util/Status';
import { LiveValueBadge, useLive } from '../online/LiveContext';

/** Live key of a member (dotted path from the top-level member, its section), undefined: no online value. */
export type MemberLiveKey = (path: string, section: string) => string | undefined;

/** `onMember` makes member names open their cross-reference (path: dotted, from the top-level member). */
export function InterfaceTable({
  sections,
  defaultOpen,
  onMember,
  liveKeyOf,
}: {
  sections: InterfaceSection[];
  defaultOpen: boolean;
  onMember?: (path: string) => void;
  /** With online mode on: a column with each member's live value. */
  liveKeyOf?: MemberLiveKey;
}) {
  const t = useT();
  const live = useLive();
  const liveCol = !!live && !!liveKeyOf;
  const hasOffset = sections.some((s) => s.members.some((m) => m.offset));
  const cols = 4 + (hasOffset ? 1 : 0) + (liveCol ? 1 : 0);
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
              {liveCol && <th scope="col">{t('code.col.online')}</th>}
              <th scope="col">{t('code.col.comment')}</th>
            </tr>
          </thead>
          {sections.map((s) => (
            <tbody key={s.section}>
              {s.section !== 'None' && (
                <tr className="section-row">
                  <th scope="rowgroup" colSpan={cols}>
                    {s.section}
                  </th>
                </tr>
              )}
              {s.members.map((m) => (
                <MemberRows key={m.name} m={m} path={m.name} depth={0} hasOffset={hasOffset} onMember={onMember} liveKey={liveCol ? (p) => liveKeyOf!(p, s.section) : undefined} />
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </details>
  );
}

function MemberRows({
  m,
  path,
  depth,
  hasOffset,
  onMember,
  liveKey,
}: {
  m: Member;
  path: string;
  depth: number;
  hasOffset: boolean;
  onMember?: (path: string) => void;
  liveKey?: (path: string) => string | undefined;
}) {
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
          {onMember ? (
            <button type="button" className="link-button mono" title={t('code.memberXref', { name: path })} onClick={() => onMember(path)}>
              {m.name}
            </button>
          ) : (
            <span className="mono">{m.name}</span>
          )}
        </td>
        <td className="mono">{m.datatype}</td>
        {hasOffset && <td className="mono">{m.offset ?? ''}</td>}
        <td className="mono">{m.initial ?? ''}</td>
        {liveKey && <td className="mono">{kids.length === 0 && <LiveValueBadge k={liveKey(path)} />}</td>}
        <td>{m.comment ?? ''}</td>
      </tr>
      {open && kids.map((k) => <MemberRows key={k.name} m={k} path={`${path}.${k.name}`} depth={depth + 1} hasOffset={hasOffset} onMember={onMember} liveKey={liveKey} />)}
    </>
  );
}
