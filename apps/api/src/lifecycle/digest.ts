/**
 * F12 weekly digest: what changed for the installed base in a period (default the last 7 days), from data already
 * stored: advisories that are new in the period (published in it, or first delivered by a feed bundle uploaded in it),
 * the hardware they hit, open advisories, reviews made, feed uploads, program versions that changed the hardware,
 * and the obsolete hardware still installed. JSON for the UI, a printable HTML page for mail or the logbook.
 */
import type { AdvisoryHit, InstalledItem, LifecycleStatus } from '@technician/api-contract';
import type { Db } from '../db.js';
import type { VersionCache } from '../versionCache.js';
import { readAdvisory } from './csaf.js';
import { parseBundle } from './feed.js';
import { installedBase } from './installed.js';

export interface DigestAdvisory {
  id: string;
  title: string;
  cvss?: number;
  published?: string;
  url?: string;
  /** Why it is in the digest. */
  reason: 'published' | 'new-in-feed';
  hits: { machineId: string; machineName: string; item: string; orderNumber?: string; firmware?: string; match: AdvisoryHit['match']; reviewed: boolean }[];
}

export interface LifecycleDigest {
  from: string;
  to: string;
  newAdvisories: DigestAdvisory[];
  openAdvisories: number;
  reviews: { machineName: string; advisoryId: string; state: string; byName: string; at: string }[];
  feedUploads: { version: string; uploadedAt: string; advisories: number }[];
  newVersions: { machineName: string; seq: number; label?: string; at: string; hardwareItems: number }[];
  attention: { status: LifecycleStatus; count: number; machines: string[] }[];
  counts: Record<LifecycleStatus, number>;
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());

export async function lifecycleDigest(db: Db, versions: VersionCache, days = 7, now = new Date()): Promise<LifecycleDigest> {
  const d = Math.max(1, Math.min(92, Math.floor(days)));
  const to = now;
  const from = new Date(to.getTime() - d * 86400_000);
  const base = await installedBase(db, versions);

  // advisory ids delivered by bundles uploaded before the period (the previous state)
  const feeds = await db.query<{ version: string; uploaded_at: unknown; advisories: number | string; bundle_text: string }>(
    'SELECT version, uploaded_at, advisories, bundle_text FROM lifecycle_feeds ORDER BY uploaded_at',
  );
  const idsOf = (text: string): string[] => {
    try {
      return parseBundle(text).bundle.advisories.map((a) => readAdvisory(a)?.id ?? '').filter(Boolean);
    } catch {
      return [];
    }
  };
  const before = feeds.rows.filter((f) => new Date(iso(f.uploaded_at)) < from);
  const inPeriod = feeds.rows.filter((f) => new Date(iso(f.uploaded_at)) >= from && new Date(iso(f.uploaded_at)) <= to);
  const known = new Set(before.length ? idsOf(before[before.length - 1]!.bundle_text) : []);
  const newInFeed = new Set(inPeriod.flatMap((f) => idsOf(f.bundle_text)).filter((id) => !known.has(id)));

  const byAdvisory = new Map<string, DigestAdvisory>();
  for (const item of base.items) {
    for (const a of item.advisories) {
      const published = a.published ? Date.parse(a.published) : NaN;
      const isPublished = Number.isFinite(published) && published >= from.getTime() && published <= to.getTime();
      if (!isPublished && !newInFeed.has(a.id)) continue;
      let entry = byAdvisory.get(a.id);
      if (!entry) {
        entry = { id: a.id, title: a.title, reason: isPublished ? 'published' : 'new-in-feed', hits: [] };
        if (a.cvss !== undefined) entry.cvss = a.cvss;
        if (a.published) entry.published = a.published;
        if (a.url) entry.url = a.url;
        byAdvisory.set(a.id, entry);
      }
      entry.hits.push(hitOf(item, a));
    }
  }
  const newAdvisories = [...byAdvisory.values()].sort((a, b) => (b.cvss ?? 0) - (a.cvss ?? 0) || a.id.localeCompare(b.id));

  const reviews = await db.query<{ name: string; advisory_id: string; state: string; by_name: string; at: unknown }>(
    'SELECT m.name, r.advisory_id, r.state, r.by_name, r.at FROM advisory_reviews r JOIN machines m ON m.id = r.machine_id WHERE r.at >= $1 AND r.at <= $2 ORDER BY r.at',
    [from.toISOString(), to.toISOString()],
  );
  const vers = await db.query<{ name: string; seq: number; label: string | null; created_at: unknown; id: string }>(
    'SELECT m.name, v.seq, v.label, v.created_at, v.id FROM program_versions v JOIN machines m ON m.id = v.machine_id WHERE v.created_at >= $1 AND v.created_at <= $2 ORDER BY v.created_at',
    [from.toISOString(), to.toISOString()],
  );
  const newVersions = [];
  for (const v of vers.rows) {
    const { model } = await versions.get(v.id);
    const e: LifecycleDigest['newVersions'][number] = { machineName: v.name, seq: Number(v.seq), at: iso(v.created_at), hardwareItems: model.hardware.filter((h) => !!h.orderNumber).length };
    if (v.label) e.label = v.label;
    newVersions.push(e);
  }

  const attention: LifecycleDigest['attention'] = [];
  for (const status of ['end-of-support', 'discontinued', 'phase-out'] as LifecycleStatus[]) {
    const items = base.items.filter((i) => i.status === status);
    if (items.length) attention.push({ status, count: items.length, machines: [...new Set(items.map((i) => i.machineName))].sort() });
  }

  return {
    from: from.toISOString(),
    to: to.toISOString(),
    newAdvisories,
    openAdvisories: base.openAdvisories,
    reviews: reviews.rows.map((r) => ({ machineName: r.name, advisoryId: r.advisory_id, state: r.state, byName: r.by_name, at: iso(r.at) })),
    feedUploads: inPeriod.map((f) => ({ version: f.version, uploadedAt: iso(f.uploaded_at), advisories: Number(f.advisories) })),
    newVersions,
    attention,
    counts: base.counts,
  };
}

function hitOf(item: InstalledItem, a: AdvisoryHit): DigestAdvisory['hits'][number] {
  const h: DigestAdvisory['hits'][number] = { machineId: item.machineId, machineName: item.machineName, item: item.name, match: a.match, reviewed: !!a.review };
  if (item.orderNumber) h.orderNumber = item.orderNumber;
  if (item.firmware) h.firmware = item.firmware;
  return h;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const day = (t: string) => t.slice(0, 10);

export function digestHtml(g: LifecycleDigest, siteName = 'Technician'): string {
  const adv = g.newAdvisories.length
    ? `<table><thead><tr><th>Advisory</th><th>CVSS</th><th>Why listed</th><th>Hits</th></tr></thead><tbody>${g.newAdvisories
        .map(
          (a) =>
            `<tr><td><b>${esc(a.id)}</b> ${esc(a.title)}${a.url ? `<br><span class="m">${esc(a.url)}</span>` : ''}</td><td>${a.cvss ?? ''}</td><td>${a.reason === 'published' ? `published ${esc(day(a.published ?? ''))}` : 'new in feed'}</td><td>${a.hits
              .map((h) => `${esc(h.machineName)}: ${esc(h.item)} ${esc(h.orderNumber ?? '')} ${h.firmware ? `FW ${esc(h.firmware)}` : ''} (${esc(h.match)}${h.reviewed ? ', reviewed' : ''})`)
              .join('<br>')}</td></tr>`,
        )
        .join('')}</tbody></table>`
    : '<p>No new advisories for the installed hardware in this period.</p>';
  const list = (rows: string[], empty: string) => (rows.length ? `<ul>${rows.map((r) => `<li>${r}</li>`).join('')}</ul>` : `<p class="m">${empty}</p>`);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Lifecycle digest ${esc(day(g.from))} to ${esc(day(g.to))}</title>
<style>body{font-family:Arial,Helvetica,sans-serif;font-size:12px;margin:14mm;color:#222}h1{font-size:18px}h2{font-size:14px;margin-top:18px}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #bbb;padding:4px;text-align:left;vertical-align:top}th{background:#eee}.m{color:#666}</style></head><body>
<h1>Lifecycle digest: ${esc(siteName)}</h1>
<p class="m">${esc(day(g.from))} to ${esc(day(g.to))} · ${g.openAdvisories} hardware item(s) with an open advisory · status counts: ${Object.entries(g.counts)
    .map(([k, v]) => `${esc(k)} ${v}`)
    .join(', ')}</p>
<h2>New advisories for installed hardware</h2>${adv}
<h2>Hardware that needs a plan</h2>${list(
    g.attention.map((a) => `${esc(a.status)}: ${a.count} item(s) on ${esc(a.machines.join(', '))}`),
    'Nothing discontinued or at end of support.',
  )}
<h2>Advisory reviews in the period</h2>${list(
    g.reviews.map((r) => `${esc(day(r.at))} ${esc(r.machineName)} ${esc(r.advisoryId)}: ${esc(r.state)} (${esc(r.byName)})`),
    'No reviews.',
  )}
<h2>Feed updates</h2>${list(
    g.feedUploads.map((f) => `${esc(day(f.uploadedAt))} bundle ${esc(f.version)} (${f.advisories} advisories)`),
    'No feed bundle uploaded in the period. Advisories are only as current as the last bundle.',
  )}
<h2>New program versions</h2>${list(
    g.newVersions.map((v) => `${esc(day(v.at))} ${esc(v.machineName)} version ${v.seq}${v.label ? ` "${esc(v.label)}"` : ''}: ${v.hardwareItems} hardware item(s)`),
    'No new versions.',
  )}
<p class="m">Generated by Technician from the stored exports and the signed lifecycle feed. Status and advisories are matched by order number and firmware; confirm in the manufacturer's sources before acting.</p>
</body></html>`;
}
