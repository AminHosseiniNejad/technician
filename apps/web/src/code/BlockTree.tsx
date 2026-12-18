import { useMemo, useState, type KeyboardEvent } from 'react';
import { NavLink } from 'react-router-dom';
import type { BlockKind, BlockSummary } from '@technician/api-contract';
import { useT } from '../i18n';
import { Icon } from '../util/Status';
import { LangBadge, LockBadge, SafetyBadge } from './Badges';
import { useCode } from './CodeContext';
import { useLinkCounts, useUnresolved } from '../api/hooks';

const ORDER: BlockKind[] = ['OB', 'FB', 'FC', 'DB', 'UDT', 'SFB', 'SFC'];

/** Arrow-key navigation over the visible tree items (WAI-ARIA tree pattern, simplified). */
export function treeKeyDown(e: KeyboardEvent<HTMLElement>, toggle?: (group: string, open?: boolean) => void) {
  const root = e.currentTarget;
  const items = [...root.querySelectorAll<HTMLElement>('[data-tree-item]')];
  const cur = document.activeElement as HTMLElement | null;
  const i = cur ? items.indexOf(cur) : -1;
  const focus = (n: number) => {
    items[Math.max(0, Math.min(items.length - 1, n))]?.focus();
    e.preventDefault();
  };
  switch (e.key) {
    case 'ArrowDown':
      return focus(i + 1);
    case 'ArrowUp':
      return focus(i - 1);
    case 'Home':
      return focus(0);
    case 'End':
      return focus(items.length - 1);
    case 'ArrowRight':
    case 'ArrowLeft': {
      if (!cur) return;
      const group = cur.dataset.group;
      if (cur.dataset.groupHeader && group && toggle) {
        toggle(group, e.key === 'ArrowRight');
        e.preventDefault();
      } else if (e.key === 'ArrowLeft' && group) {
        root.querySelector<HTMLElement>(`[data-group-header][data-group="${group}"]`)?.focus();
        e.preventDefault();
      }
    }
  }
}

export function BlockTree({ blocks, activeId }: { blocks: BlockSummary[]; activeId?: string }) {
  const t = useT();
  const { blockHref, versionId } = useCode();
  const counts = useLinkCounts(versionId).data ?? {};
  // Blocks with indirect accesses ("unresolved: may write here") get a red warning triangle.
  const unresolvedList = useUnresolved(versionId).data;
  const unresolved = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of unresolvedList ?? []) m.set(l.blockId, (m.get(l.blockId) ?? 0) + 1);
    return m;
  }, [unresolvedList]);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const toggle = (g: string, open?: boolean) =>
    setClosed((s) => {
      const n = new Set(s);
      const isOpen = !n.has(g);
      if (open === undefined ? isOpen : !open) n.add(g);
      else n.delete(g);
      return n;
    });
  const groups = ORDER.map((k) => ({
    kind: k,
    items: blocks.filter((b) => b.kind === k).sort((a, b) => (a.number ?? 1e9) - (b.number ?? 1e9) || a.name.localeCompare(b.name)),
  })).filter((g) => g.items.length > 0);

  return (
    <div role="tree" aria-label={t('code.blocks')} className="tree" onKeyDown={(e) => treeKeyDown(e, toggle)}>
      {groups.map((g) => {
        const open = !closed.has(g.kind);
        return (
          <div key={g.kind} className="tree-group">
            <button
              type="button"
              role="treeitem"
              aria-expanded={open}
              className="tree-group-head"
              data-tree-item
              data-group-header="1"
              data-group={g.kind}
              onClick={() => toggle(g.kind)}
            >
              <Icon name="chevron" />
              <span>{g.kind}</span>
              <span className="muted small">{g.items.length}</span>
            </button>
            {open && (
              <ul role="group">
                {g.items.map((b) => (
                  <li key={b.id}>
                    <NavLink
                      role="treeitem"
                      aria-current={b.id === activeId ? 'page' : undefined}
                      aria-selected={b.id === activeId}
                      to={blockHref(b.id)}
                      className={`tree-item${b.id === activeId ? ' is-active' : ''}`}
                      data-tree-item
                      data-group={g.kind}
                    >
                      <span className="tree-num mono">{b.number !== undefined ? `${b.kind}${b.number}` : b.kind}</span>
                      <span className="tree-name">
                        {b.name}
                        {(unresolved.get(b.id) ?? 0) > 0 && (
                          <span className="tree-unresolved" title={t('code.unresolvedInBlock', { n: unresolved.get(b.id)! })}>
                            <Icon name="warn" />
                            <span className="visually-hidden">{t('code.unresolvedInBlock', { n: unresolved.get(b.id)! })}</span>
                          </span>
                        )}
                      </span>
                      <span className="tree-badges">
                        {(counts[b.id] ?? 0) > 0 && (
                          <span className="badge badge-log" title={t('log.count', { n: counts[b.id]! })}>
                            <Icon name="book" /> <span aria-hidden="true">{counts[b.id]}</span>
                            <span className="visually-hidden">{t('log.count', { n: counts[b.id]! })}</span>
                          </span>
                        )}
                        {b.protected && <LockBadge />}
                        {b.safety && <SafetyBadge />}
                        {b.language !== 'DB' && b.language !== 'UDT' && <LangBadge lang={b.language} />}
                      </span>
                    </NavLink>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
