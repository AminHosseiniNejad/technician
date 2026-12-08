import { useMemo, useState } from 'react';
import { diffLines } from 'diff';
import { useBlockDiff } from '../api/hooks';
import { useT } from '../i18n';
import { ErrorBox, Loading } from '../util/Status';

type Mode = 'unified' | 'split';

export function BlockDiffView({ newer, base, blockId }: { newer: string; base: string; blockId: string }) {
  const t = useT();
  const d = useBlockDiff(newer, base, blockId);
  const [mode, setMode] = useState<Mode>(() => (window.matchMedia?.('(min-width: 1000px)').matches ? 'split' : 'unified'));
  const [showAll, setShowAll] = useState(false);
  if (d.isPending) return <Loading />;
  if (d.isError) return <ErrorBox error={d.error} />;
  const bd = d.data;
  const nets = bd.networks.filter((n) => showAll || n.status !== 'unchanged');
  return (
    <section className="block-diff" aria-label={blockId}>
      <div className="row wrap">
        <h3 className="mono">{blockId}</h3>
        <div className="seg" role="group">
          <button type="button" className="seg-btn" aria-pressed={mode === 'unified'} onClick={() => setMode('unified')}>
            {t('versions.unified')}
          </button>
          <button type="button" className="seg-btn" aria-pressed={mode === 'split'} onClick={() => setMode('split')}>
            {t('versions.sideBySide')}
          </button>
        </div>
        <label className="check">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> {t('versions.showUnchanged')}
        </label>
      </div>
      {bd.interface.before !== bd.interface.after && (
        <DiffBlock title={t('code.interface')} status="changed" before={bd.interface.before} after={bd.interface.after} mode={mode} />
      )}
      {nets.map((n) => (
        <DiffBlock
          key={n.index}
          title={`${t('code.network', { n: n.index })}${n.title ? `: ${n.title}` : ''}`}
          status={n.status}
          before={n.before}
          after={n.after}
          mode={mode}
        />
      ))}
    </section>
  );
}

interface Row {
  left?: { n: number; text: string; cls: string };
  right?: { n: number; text: string; cls: string };
}

function DiffBlock({ title, status, before, after, mode }: { title: string; status: string; before: string; after: string; mode: Mode }) {
  const t = useT();
  const changes = useMemo(() => diffLines(before, after), [before, after]);
  const lines = (s: string) => s.replace(/\n$/, '').split('\n');

  const unified: { sign: string; text: string; cls: string }[] = [];
  const rows: Row[] = [];
  let ln = 1;
  let rn = 1;
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i]!;
    if (!c.added && !c.removed) {
      for (const l of lines(c.value)) {
        unified.push({ sign: ' ', text: l, cls: '' });
        rows.push({ left: { n: ln++, text: l, cls: '' }, right: { n: rn++, text: l, cls: '' } });
      }
    } else if (c.removed) {
      const rem = lines(c.value);
      const next = changes[i + 1];
      const add = next?.added ? lines(next.value) : [];
      if (next?.added) i++;
      rem.forEach((l) => unified.push({ sign: '-', text: l, cls: 'del' }));
      add.forEach((l) => unified.push({ sign: '+', text: l, cls: 'ins' }));
      for (let k = 0; k < Math.max(rem.length, add.length); k++) {
        rows.push({
          left: k < rem.length ? { n: ln++, text: rem[k]!, cls: 'del' } : undefined,
          right: k < add.length ? { n: rn++, text: add[k]!, cls: 'ins' } : undefined,
        });
      }
    } else {
      for (const l of lines(c.value)) {
        unified.push({ sign: '+', text: l, cls: 'ins' });
        rows.push({ right: { n: rn++, text: l, cls: 'ins' } });
      }
    }
  }

  return (
    <div className="diff-block">
      <h4>
        {title} <span className={`badge diff-${status}`}>{t(`versions.status.${status as 'changed'}`)}</span>
      </h4>
      {mode === 'unified' ? (
        <pre className="diff-unified">
          {unified.map((l, i) => (
            <div key={i} className={`dl ${l.cls}`}>
              <span className="sign" aria-hidden="true">
                {l.sign}
              </span>
              <span className="visually-hidden">{l.cls === 'del' ? t('versions.before') : l.cls === 'ins' ? t('versions.after') : ''}</span>
              {l.text}
            </div>
          ))}
        </pre>
      ) : (
        <div className="table-wrap">
          <table className="diff-split">
            <thead>
              <tr>
                <th colSpan={2}>{t('versions.before')}</th>
                <th colSpan={2}>{t('versions.after')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td className="ln">{r.left?.n ?? ''}</td>
                  <td className={`dl ${r.left?.cls ?? 'empty'}`}>{r.left?.text ?? ''}</td>
                  <td className="ln">{r.right?.n ?? ''}</td>
                  <td className={`dl ${r.right?.cls ?? 'empty'}`}>{r.right?.text ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
