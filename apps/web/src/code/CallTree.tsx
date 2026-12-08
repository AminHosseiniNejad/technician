import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { CallTreeNode } from '@technician/api-contract';
import { useCallTree } from '../api/hooks';
import { useT } from '../i18n';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { treeKeyDown } from './BlockTree';
import { useCode } from './CodeContext';

export function CallTree() {
  const t = useT();
  const { versionId } = useCode();
  const tree = useCallTree(versionId);
  if (tree.isPending) return <Loading />;
  if (tree.isError) return <ErrorBox error={tree.error} />;
  if (tree.data.length === 0) return <Empty>{t('code.calltreeEmpty')}</Empty>;
  return (
    <ul role="tree" aria-label={t('code.calltree')} className="calltree" onKeyDown={(e) => treeKeyDown(e)}>
      {tree.data.map((n, i) => (
        <CallNode key={i} node={n} depth={0} parent={undefined} />
      ))}
    </ul>
  );
}

function CallNode({ node, depth, parent }: { node: CallTreeNode; depth: number; parent?: string }) {
  const t = useT();
  const { blockHref } = useCode();
  const [open, setOpen] = useState(depth < 2);
  const hasKids = node.children.length > 0;
  return (
    <li role="none">
      <div className="ct-row" style={{ paddingLeft: `${depth * 1.1}rem` }}>
        {hasKids ? (
          <button type="button" className="btn-icon" aria-expanded={open} aria-label={t(open ? 'code.collapse' : 'code.expand')} onClick={() => setOpen(!open)}>
            <span className={open ? 'chev-open' : ''}>
              <Icon name="chevron" />
            </span>
          </button>
        ) : (
          <span className="btn-icon-spacer" />
        )}
        {node.external ? (
          <span className="ct-name" role="treeitem" tabIndex={0} data-tree-item>
            <span className="mono">{node.blockId}</span> <span className="badge">{t('code.external')}</span>
          </span>
        ) : (
          <Link role="treeitem" aria-expanded={hasKids ? open : undefined} to={blockHref(node.blockId)} className="ct-name" data-tree-item>
            <span className="mono">{node.blockId}</span> {node.name}
          </Link>
        )}
        {node.instance && <span className="mono small muted">{node.instance}</span>}
        {node.recursive && <span className="badge badge-unresolved">{t('code.recursive')}</span>}
        {parent && node.network !== undefined && (
          <Link to={blockHref(parent, { network: node.network })} className="small">
            {t('code.network', { n: node.network })}
          </Link>
        )}
      </div>
      {hasKids && open && (
        <ul role="group">
          {node.children.map((c, i) => (
            <CallNode key={i} node={c} depth={depth + 1} parent={node.blockId} />
          ))}
        </ul>
      )}
    </li>
  );
}
