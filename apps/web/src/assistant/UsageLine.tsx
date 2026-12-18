/** v0.15: tokens and cost of AI work, in one line like Claude Code's ("↑ 107.8k in · ↓ 2.5k out · $0.034"). */
import type { AiTokenUsage } from '@technician/api-contract';
import { useT } from '../i18n';

/** 950 · 12.3k · 1.25M */
export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** $0.0086 below a cent, $1.23 above. */
export function fmtUsd(usd: number): string {
  if (usd === 0) return '$0';
  if (Math.abs(usd) < 0.01) return `$${usd.toFixed(4)}`;
  if (Math.abs(usd) < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

export function UsageLine({ usage, label, className = '' }: { usage: AiTokenUsage; label?: string; className?: string }) {
  const t = useT();
  const cached = usage.cacheRead + usage.cacheWrite;
  const exact = [
    `${t('usage.col.input')}: ${usage.input.toLocaleString()}`,
    `${t('usage.col.cacheRead')}: ${usage.cacheRead.toLocaleString()}`,
    `${t('usage.col.cacheWrite')}: ${usage.cacheWrite.toLocaleString()}`,
    `${t('usage.col.output')}: ${usage.output.toLocaleString()}`,
    `${t('usage.col.total')}: ${usage.total.toLocaleString()}`,
    ...(usage.costUsd !== null ? [`${t('usage.col.cost')}: $${usage.costUsd.toFixed(6)}`] : []),
    '',
    t('usage.hint'),
  ].join('\n');
  return (
    <span className={`ai-usage small muted ${className}`} title={exact}>
      {label && <>{label}: </>}↑ {t('usage.in', { n: fmtTokens(usage.input + cached) })}
      {usage.cacheRead > 0 && <> ({t('usage.cached', { n: fmtTokens(usage.cacheRead) })})</>} · ↓ {t('usage.out', { n: fmtTokens(usage.output) })}
      {usage.costUsd !== null && <> · {fmtUsd(usage.costUsd)}</>}
      {usage.calls > 1 && <> · {t('usage.calls', { n: usage.calls })}</>}
    </span>
  );
}
