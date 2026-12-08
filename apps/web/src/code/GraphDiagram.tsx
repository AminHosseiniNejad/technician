import { useMemo, type KeyboardEvent } from 'react';
import type { Access, GraphBody, Operand } from '@technician/api-contract';
import { useT } from '../i18n';
import { layoutFbd, layoutLad, type Prim } from './ladLayout';

/** SVG rendering of a LAD/FBD network from the pure layout. Operands are focusable tokens. */
export function GraphDiagram({
  body,
  language,
  accesses,
  highlightPart,
  onOperand,
}: {
  body: GraphBody;
  language: 'LAD' | 'FBD';
  accesses: Access[];
  highlightPart?: string;
  onOperand: (operand: Operand) => void;
}) {
  const t = useT();
  const layout = useMemo(() => (language === 'FBD' ? layoutFbd(body) : layoutLad(body)), [body, language]);

  if (layout.mode === 'empty') return <p className="muted">{t('code.diagramEmpty')}</p>;

  const accessFor = (uid: string, op: Operand) => accesses.find((a) => a.part === uid && a.operand.raw === op.raw);

  const renderPrim = (p: Prim, key: string | number, uid?: string) => {
    switch (p.t) {
      case 'line':
        return <line key={key} x1={p.x1} y1={p.y1} x2={p.x2} y2={p.y2} className={p.cls === 'sym' ? 'g-sym' : 'g-wire'} />;
      case 'path':
        return <path key={key} d={p.d} className="g-sym" />;
      case 'rect':
        return <rect key={key} x={p.x} y={p.y} width={p.w} height={p.h} rx={3} className="g-box" />;
      case 'circle':
        return <circle key={key} cx={p.cx} cy={p.cy} r={p.r} className="g-neg" />;
      case 'text': {
        if (!p.operand || p.operand.kind === 'literal' || !uid) {
          return (
            <text key={key} x={p.x} y={p.y} textAnchor={p.anchor} className={`g-text g-${p.cls}`}>
              {p.text}
            </text>
          );
        }
        const op = p.operand;
        const a = accessFor(uid, op);
        const w = (p.width ?? 40) + 8;
        const x0 = p.anchor === 'start' ? p.x - 4 : p.anchor === 'middle' ? p.x - w / 2 : p.x - w + 4;
        const activate = () => onOperand(op);
        const onKey = (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate();
          }
        };
        return (
          <g
            key={key}
            className={`g-op access-${a?.kind ?? 'read'}${a?.unresolved ? ' is-unresolved' : ''}`}
            tabIndex={0}
            role="button"
            aria-label={t('code.operand', { raw: op.raw })}
            onClick={activate}
            onKeyDown={onKey}
          >
            <rect x={x0} y={p.y - 17} width={w} height={24} rx={4} className="g-op-hit" />
            <text x={p.x} y={p.y} textAnchor={p.anchor} className="g-text g-operand">
              {p.text}
            </text>
          </g>
        );
      }
    }
  };

  return (
    <div className="diagram-wrap">
      {(layout.mode === 'grid' || (layout.mode === 'layered' && language === 'LAD')) && <p className="muted small">{t('code.diagramFallback')}</p>}
      <svg
        className={`diagram diagram-${language.toLowerCase()}`}
        width={layout.width}
        height={layout.height}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        role="group"
        aria-label={language}
      >
        {layout.rail && <line x1={layout.rail.x} y1={layout.rail.y1} x2={layout.rail.x} y2={layout.rail.y2} className="g-rail" />}
        <g>{layout.wires.map((w, i) => renderPrim(w, i))}</g>
        {layout.parts.map((pp) => (
          <g key={pp.uid} transform={`translate(${pp.x} ${pp.y})`} className={`g-part${pp.uid === highlightPart ? ' is-target' : ''}`} data-part={pp.uid}>
            {pp.uid === highlightPart && <rect x={-4} y={-2} width={pp.geom.w + 8} height={pp.geom.h + 4} rx={6} className="g-highlight" />}
            {pp.geom.prims.map((p, i) => renderPrim(p, i, pp.uid))}
          </g>
        ))}
      </svg>
    </div>
  );
}
