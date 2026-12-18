/**
 * A plot the assistant drew from stored samples: one panel per signal (own value axis, shared time axis), logbook
 * entries in the window as dashed markers. The data behind the answer, shown with it.
 */
import type { AssistantChart as Chart } from '@technician/api-contract';
import { useT } from '../i18n';

const W = 640;
const PANEL = 110;
const PAD = { l: 64, r: 12, t: 18, b: 6 };
const AXIS = 26;
const COLORS = ['#1f6fb2', '#c0392b', '#2e7d32', '#8e44ad', '#b9770e', '#00838f'];

const hhmm = (ms: number, span: number) => {
  const d = new Date(ms);
  return span > 2 * 86400_000 ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', ...(span < 600_000 ? { second: '2-digit' } : {}) });
};
const fmt = (v: number) => (Math.abs(v) >= 1e5 || (Math.abs(v) < 1e-2 && v !== 0) ? v.toExponential(2) : String(Number(v.toPrecision(4))));

export function AssistantChart({ chart, id }: { chart: Chart; id: string }) {
  const t = useT();
  const from = Date.parse(chart.from);
  const to = Date.parse(chart.to);
  const span = Math.max(to - from, 1);
  const x = (ms: number) => PAD.l + ((ms - from) / span) * (W - PAD.l - PAD.r);
  const series = chart.series.filter((s) => s.points.some((p) => p.v !== null));
  const H = series.length * PANEL + AXIS;
  const ticks = Array.from({ length: 5 }, (_, i) => from + (span * i) / 4);
  return (
    <figure className="ai-chart" aria-labelledby={`${id}-cap`}>
      <figcaption id={`${id}-cap`}>
        <strong>{id}</strong> {chart.title}
      </figcaption>
      {series.length === 0 ? (
        <p className="small muted">{t('ai.chart.noData')}</p>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={chart.title} width="100%">
          {series.map((s, i) => {
            const pts = s.points.filter((p): p is { t: string; v: number } => p.v !== null);
            let lo = Math.min(...pts.map((p) => p.v));
            let hi = Math.max(...pts.map((p) => p.v));
            if (hi === lo) {
              hi += 1;
              lo -= 1;
            }
            const top = i * PANEL + PAD.t;
            const h = PANEL - PAD.t - PAD.b;
            const y = (v: number) => top + h - ((v - lo) / (hi - lo)) * h;
            const d = pts.map((p, k) => `${k ? 'L' : 'M'}${x(Date.parse(p.t)).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
            const color = COLORS[i % COLORS.length];
            return (
              <g key={s.key}>
                <text x={PAD.l} y={top - 5} className="ai-chart-label" fill={color}>
                  {s.label !== s.key ? `${s.label} (${s.key})` : s.key}
                </text>
                <rect x={PAD.l} y={top} width={W - PAD.l - PAD.r} height={h} className="ai-chart-frame" />
                <text x={PAD.l - 4} y={top + 9} className="ai-chart-tick" textAnchor="end">
                  {fmt(hi)}
                </text>
                <text x={PAD.l - 4} y={top + h} className="ai-chart-tick" textAnchor="end">
                  {fmt(lo)}
                </text>
                <path d={d} fill="none" stroke={color} strokeWidth={1.4} />
              </g>
            );
          })}
          {chart.markers.map((m, i) => {
            const mx = x(Date.parse(m.t));
            return (
              <g key={i} className="ai-chart-marker">
                <line x1={mx} x2={mx} y1={PAD.t} y2={H - AXIS} strokeDasharray="4 3" />
                <title>{`${t('ai.chart.logbook')}: ${m.label} (${new Date(m.t).toLocaleString()})`}</title>
                <text x={mx + 3} y={PAD.t + 10 + (i % 3) * 11} className="ai-chart-tick">
                  {m.label.slice(0, 28)}
                </text>
              </g>
            );
          })}
          {ticks.map((ms) => (
            <text key={ms} x={x(ms)} y={H - 8} className="ai-chart-tick" textAnchor="middle">
              {hhmm(ms, span)}
            </text>
          ))}
        </svg>
      )}
    </figure>
  );
}
