import { useMemo, type KeyboardEvent, type ReactNode } from 'react';
import type { Access, GraphBody, Operand } from '@technician/api-contract';
import { useT } from '../i18n';
import { useLive } from '../online/LiveContext';
import { boolOf, formatLive, isGood, isWaiting, type LiveCell } from '../online/liveValues';
import { staleIn } from '../online/useLive';
import { layoutFbd, layoutLad, shapeOf, type Prim } from './ladLayout';
import { isLiveKey } from './onlineKeys';

const BADGE_H = 14;
const badgeW = (s: string) => Math.max(14, s.length * 6.4 + 8);

/** SVG rendering of a LAD/FBD network from the pure layout. Operands are focusable tokens. */
export function GraphDiagram({
  body,
  language,
  accesses,
  highlightPart,
  onOperand,
  blockId,
}: {
  body: GraphBody;
  language: 'LAD' | 'FBD';
  accesses: Access[];
  highlightPart?: string;
  onOperand: (operand: Operand) => void;
  /** Block of the network: needed to name operands for online values. */
  blockId?: string;
}) {
  const t = useT();
  const live = useLive();
  const layout = useMemo(() => (language === 'FBD' ? layoutFbd(body) : layoutLad(body)), [body, language]);

  if (layout.mode === 'empty') return <p className="muted">{t('code.diagramEmpty')}</p>;

  const accessFor = (uid: string, op: Operand) => accesses.find((a) => a.part === uid && a.operand.raw === op.raw);

  /** Live cell of an operand, when online mode is on and the operand has a node. */
  const cellOf = (op: Operand | undefined): { cell?: LiveCell; stale: boolean } | undefined => {
    if (!live || !op || !blockId || op.kind === 'literal') return undefined;
    const key = live.keyOf(op, blockId);
    if (!isLiveKey(key)) return undefined;
    const cell = live.state.values.get(key);
    return { cell, stale: cell ? staleIn(live.state, cell, live.samplingMs) : false };
  };

  /** Value badge (text, never colour only) at x/y (top), aligned by anchor. */
  const badge = (key: string, c: { cell?: LiveCell; stale: boolean }, x: number, y: number, anchor: 'start' | 'middle' | 'end'): ReactNode => {
    const waiting = !c.cell || isWaiting(c.cell.quality);
    const good = !waiting && c.cell && isGood(c.cell.quality);
    const text = waiting ? '…' : !good ? '?' : formatLive(c.cell!.value).slice(0, 14);
    const w = badgeW(text) + (c.stale ? 10 : 0);
    const x0 = anchor === 'start' ? x : anchor === 'middle' ? x - w / 2 : x - w;
    const b = good ? boolOf(c.cell!.value) : undefined;
    const cls = `g-live${waiting ? ' g-live-wait' : !good ? ' g-live-bad' : b === true ? ' g-live-true' : b === false ? ' g-live-false' : ''}${c.stale ? ' is-stale' : ''}`;
    const title = waiting
      ? t('online.waiting')
      : !good
        ? t('online.quality', { q: c.cell!.quality })
        : c.stale
          ? `${text} · ${t('online.staleShort')}`
          : `${text}${b !== undefined ? ` (${b ? t('online.true') : t('online.false')})` : ''}`;
    return (
      <g key={key} className={cls}>
        <title>{title}</title>
        <rect x={x0} y={y} width={w} height={BADGE_H} rx={3} className="g-live-bg" />
        {c.stale && (
          <g transform={`translate(${x0 + 2} ${y + 2})`} className="g-live-clock">
            <circle cx={5} cy={5} r={4.2} />
            <path d="M5 2.8 V5 L6.6 6.2" />
          </g>
        )}
        <text x={x0 + (c.stale ? 10 : 0) + (w - (c.stale ? 10 : 0)) / 2} y={y + 10.5} textAnchor="middle" className="g-live-text">
          {text}
        </text>
      </g>
    );
  };

  const renderPrim = (p: Prim, key: string | number, uid?: string, liveLabel?: Operand) => {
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
        // Pin operands of boxes (and extra operands of contacts) get a value badge below the text;
        // the label of a contact/coil gets its badge next to the symbol instead (see parts).
        const c = op !== liveLabel ? cellOf(op) : undefined;
        return (
          <g key={key}>
            <g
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
            {c && badge(`live-${key}`, c, p.x, p.y + 5, p.anchor)}
          </g>
        );
      }
    }
  };

  const mode = language === 'FBD' ? 'fbd' : 'lad';
  const extraH = live ? BADGE_H + 4 : 0;

  return (
    <div className="diagram-wrap">
      {(layout.mode === 'grid' || (layout.mode === 'layered' && language === 'LAD')) && <p className="muted small">{t('code.diagramFallback')}</p>}
      <svg
        className={`diagram diagram-${language.toLowerCase()}${live ? ' is-online' : ''}`}
        width={layout.width}
        height={layout.height + extraH}
        viewBox={`0 0 ${layout.width} ${layout.height + extraH}`}
        role="group"
        aria-label={language}
      >
        {layout.rail && <line x1={layout.rail.x} y1={layout.rail.y1} x2={layout.rail.x} y2={layout.rail.y2} className="g-rail" />}
        <g>{layout.wires.map((w, i) => renderPrim(w, i))}</g>
        {layout.parts.map((pp) => {
          const shape = shapeOf(pp.part, mode);
          const symbol = shape === 'contact' || shape === 'coil';
          const labelPrim = symbol ? pp.geom.prims.find((p): p is Extract<Prim, { t: 'text' }> => p.t === 'text' && !!p.operand && p.cls === 'operand') : undefined;
          const label = labelPrim?.operand;
          const c = symbol ? cellOf(label) : undefined;
          const good = c?.cell && isGood(c.cell.quality);
          const b = good ? boolOf(c!.cell!.value) : undefined;
          // Contacts are highlighted when they conduct (normally open: operand 1; negated: operand 0),
          // coils when their operand is 1. The badge always shows the operand's own value.
          const on = b === undefined ? undefined : shape === 'contact' ? b !== !!pp.part.negated : b;
          const liveCls = c ? (on === true && !c.stale ? ' is-live-on' : on === false ? ' is-live-off' : ' is-live-unknown') : '';
          return (
            <g key={pp.uid} transform={`translate(${pp.x} ${pp.y})`} className={`g-part${pp.uid === highlightPart ? ' is-target' : ''}${liveCls}`} data-part={pp.uid}>
              {pp.uid === highlightPart && <rect x={-4} y={-2} width={pp.geom.w + 8} height={pp.geom.h + 4} rx={6} className="g-highlight" />}
              {pp.geom.prims.map((p, i) => renderPrim(p, i, pp.uid, label))}
              {c && label && badge(`sym-${pp.uid}`, c, pp.geom.w / 2 + 12, pp.geom.flowY + 3, 'start')}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
