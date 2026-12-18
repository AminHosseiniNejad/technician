/**
 * Printable maintenance annex. AI Act Art. 50 marking: a visible notice, an "AI" mark on every AI-drafted
 * paragraph, and machine-readable metadata (meta tags and a JSON-LD block) naming the model and the reviewers.
 */
import type { MaintenanceAnnex } from '@technician/api-contract';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const md = (s: string) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');

const L = {
  en: {
    title: 'Maintenance annex',
    status: { draft: 'DRAFT', 'in-review': 'IN REVIEW', approved: 'APPROVED', rejected: 'REJECTED' },
    stale: 'A newer program version exists: this annex must be reviewed again.',
    ai: (m: string) => `Parts of this annex marked "AI" were drafted by an AI system (${m}) from the machine's records and checked and signed by the people below. The machine builder is responsible for its content.`,
    noAi: 'No part of this annex was drafted by AI.',
    sources: 'Sources',
    signatures: 'Review and approval',
    role: { author: 'Author', technical: 'Technical review', safety: 'Safety review', approver: 'Approval' },
    cols: ['Role', 'Name', 'Decision', 'Date', 'Comment'],
    decision: { approve: 'approved', reject: 'rejected' },
    empty: '(not written)',
    safety: 'Safety-relevant',
    online: 'Current version online:',
    hash: 'Content SHA-256',
  },
  sv: {
    title: 'Underhållsbilaga',
    status: { draft: 'UTKAST', 'in-review': 'UNDER GRANSKNING', approved: 'GODKÄND', rejected: 'AVVISAD' },
    stale: 'Det finns en nyare programversion: bilagan måste granskas igen.',
    ai: (m: string) => `Delar av bilagan märkta "AI" har utkastats av ett AI-system (${m}) utifrån maskinens uppgifter och har granskats och signerats av personerna nedan. Maskinbyggaren ansvarar för innehållet.`,
    noAi: 'Ingen del av bilagan har utkastats av AI.',
    sources: 'Källor',
    signatures: 'Granskning och godkännande',
    role: { author: 'Författare', technical: 'Teknisk granskning', safety: 'Säkerhetsgranskning', approver: 'Godkännande' },
    cols: ['Roll', 'Namn', 'Beslut', 'Datum', 'Kommentar'],
    decision: { approve: 'godkänd', reject: 'avvisad' },
    empty: '(inte skrivet)',
    safety: 'Säkerhetsrelevant',
    online: 'Aktuell version online:',
    hash: 'Innehållets SHA-256',
  },
} as const;

export function annexHtml(a: MaintenanceAnnex, ctx: { machineName: string; publicUrl?: string; qrSvg?: string; brand?: string }): string {
  const l = L[a.language];
  const sigs = a.signatures;
  const meta = {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    name: `${l.title}: ${ctx.machineName}`,
    inLanguage: a.language,
    dateCreated: a.createdAt,
    creativeWorkStatus: a.status,
    sha256: a.contentHash,
    aiGenerated: a.aiGenerated,
    ...(a.model ? { aiModel: a.model } : {}),
    reviewedBy: sigs.filter((s) => s.decision === 'approve').map((s) => ({ role: s.role, name: s.displayName, date: s.signedAt })),
  };
  const body = a.sections
    .map((s, i) => {
      const table = s.table
        ? `<table><thead><tr>${s.table.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${s.table.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
        : '';
      const paras = s.paragraphs
        .map(
          (p) =>
            `<p class="${p.origin}${p.safety ? ' safety' : ''}">${p.origin === 'ai' ? '<span class="mark">AI</span> ' : ''}${p.safety ? `<span class="warn" title="${l.safety}">⚠</span> ` : ''}${md(p.text)}${p.sources.length ? ` <span class="src">[${p.sources.map(esc).join(', ')}]</span>` : ''}</p>`,
        )
        .join('');
      const empty = !table && !paras && s.kind !== 'fixed' ? `<p class="empty">${l.empty}</p>` : '';
      return `<section><h2>${i + 1}. ${esc(s.title)}</h2>${table}${paras}${empty}</section>`;
    })
    .join('\n');
  const usedSources = new Set(a.sections.flatMap((s) => s.paragraphs.flatMap((p) => p.sources)));
  const sources = a.sources.filter((s) => usedSources.has(s.id));
  return `<!DOCTYPE html>
<html lang="${a.language}">
<head>
<meta charset="utf-8">
<title>${esc(l.title)} – ${esc(ctx.machineName)}</title>
<meta name="ai-generated" content="${a.aiGenerated ? 'partially' : 'false'}">
${a.model ? `<meta name="ai-model" content="${esc(a.model)}">` : ''}
<meta name="generator" content="Technician maintenance annex">
<script type="application/ld+json">${JSON.stringify(meta).replace(/</g, '\\u003c')}</script>
<style>
body{font:11pt/1.4 system-ui,sans-serif;margin:16mm;color:#111}
h1{font-size:18pt;margin:0}h2{font-size:13pt;margin:18px 0 6px;border-bottom:1px solid #999}
table{border-collapse:collapse;width:100%;font-size:9pt}th,td{border:1px solid #bbb;padding:2px 4px;text-align:left;vertical-align:top}
.mark{font-size:8pt;border:1px solid #555;border-radius:3px;padding:0 3px}.src{color:#555;font-size:8pt}
.safety{border-left:3px solid #b3261e;padding-left:6px}.empty{color:#888;font-style:italic}
.notice{border:1px solid #c90;background:#fff8e0;padding:6px 8px;font-size:9pt}.stale{border:2px solid #b3261e;padding:6px 8px}
.head{display:flex;justify-content:space-between;gap:12px}.qr svg{width:28mm;height:auto}
code{font-family:ui-monospace,Consolas,monospace;font-size:0.92em}
@media print{.noprint{display:none}}
</style>
</head>
<body>
<div class="head"><div>
<h1>${esc(l.title)}: ${esc(ctx.machineName)}</h1>
<p><strong>${l.status[a.status]}</strong> · ${a.language.toUpperCase()} · ${esc(a.createdAt.slice(0, 10))} · v${a.versionSeq}${ctx.brand ? ` · ${esc(ctx.brand)}` : ''}</p>
${ctx.publicUrl ? `<p class="small">${l.online} ${esc(ctx.publicUrl)}</p>` : ''}
</div>${ctx.qrSvg ? `<div class="qr">${ctx.qrSvg}</div>` : ''}</div>
${a.stale ? `<p class="stale">${l.stale}</p>` : ''}
<p class="notice">${a.aiGenerated ? esc(l.ai(a.model ?? 'AI')) : esc(l.noAi)}</p>
${body}
<section><h2>${l.signatures}</h2><table><thead><tr>${l.cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>
${sigs.map((s) => `<tr><td>${l.role[s.role]}</td><td>${esc(s.displayName)}</td><td>${l.decision[s.decision]}</td><td>${esc(s.signedAt.slice(0, 16).replace('T', ' '))}</td><td>${esc(s.comment ?? '')}</td></tr>`).join('')}
</tbody></table><p class="src">${l.hash}: ${esc(a.contentHash)}</p></section>
${sources.length ? `<section><h2>${l.sources}</h2><ul>${sources.map((s) => `<li>[${esc(s.id)}] ${esc(s.title)}</li>`).join('')}</ul></section>` : ''}
</body>
</html>`;
}
