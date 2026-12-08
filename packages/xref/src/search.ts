import type { SearchHit } from '@technician/api-contract';
import type { XrefIndex } from './xrefIndex.js';

/**
 * Case-insensitive search over blocks, tags, code, hardware and alarms.
 * Ordered by type (blocks, tags, hardware, alarms, then code lines) and
 * by how well the name matches (exact, prefix, contains).
 */
export function search(index: XrefIndex, query: string, limit = 50): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const model = index.model;
  const scored: { hit: SearchHit; score: number }[] = [];

  const rank = (name: string) => {
    const n = name.toLowerCase();
    return n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : 3;
  };
  const has = (...fields: (string | undefined)[]) => fields.some((f) => f?.toLowerCase().includes(q));

  for (const b of model.blocks) {
    if (has(b.name, b.id, b.title, b.comment, b.number !== undefined ? `${b.kind} ${b.number}` : undefined)) {
      scored.push({
        hit: { type: 'block', label: `${b.id} ${b.name}`, detail: b.title ?? b.comment, blockId: b.id, xrefKey: `block:${b.id}` },
        score: 0 + Math.min(rank(b.name), rank(b.id)) / 10,
      });
    }
  }
  for (const t of model.tags) {
    if (has(t.name, t.address, t.comment)) {
      scored.push({
        hit: { type: 'tag', label: t.name, detail: [t.address, t.datatype, t.comment].filter(Boolean).join(' · '), xrefKey: `tag:${t.name}` },
        score: 1 + Math.min(rank(t.name), t.address ? rank(t.address) : 3) / 10,
      });
    }
  }
  for (const h of model.hardware) {
    if (has(h.name, h.orderNumber, h.comment)) {
      scored.push({ hit: { type: 'hardware', label: h.name, detail: [h.orderNumber, h.firmware].filter(Boolean).join(' · ') }, score: 2 + rank(h.name) / 10 });
    }
  }
  for (const a of model.alarms) {
    if (has(a.text, a.id)) scored.push({ hit: { type: 'alarm', label: a.text, detail: a.id, blockId: a.block }, score: 3 });
  }
  for (const b of model.blocks) {
    for (const net of b.networks) {
      if (net.body.kind === 'text') {
        const lines = net.body.text.split(/\r?\n/);
        lines.forEach((line, i) => {
          if (line.toLowerCase().includes(q)) {
            scored.push({
              hit: { type: 'code', label: `${b.id} ${b.name} · NW ${net.index}`, detail: line.trim(), blockId: b.id, network: net.index, line: i + 1 },
              score: 4,
            });
          }
        });
      } else {
        const ops = new Set<string>();
        for (const acc of net.accesses) if (acc.operand.raw.toLowerCase().includes(q)) ops.add(acc.operand.raw);
        if (ops.size) {
          scored.push({
            hit: { type: 'code', label: `${b.id} ${b.name} · NW ${net.index}`, detail: [...ops].join(', '), blockId: b.id, network: net.index },
            score: 4,
          });
        }
      }
    }
  }

  return scored.sort((a, b) => a.score - b.score).slice(0, limit).map((s) => s.hit);
}
