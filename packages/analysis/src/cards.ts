import type { AlarmCard, Assignment, TagCard } from '@technician/api-contract';
import { formatAddress, parseAddress, type ProgramModel } from '@technician/program-model';
import { analysisFor, type Analysis } from './analysis.js';
import { classify, labelForKey } from './operands.js';

/** HMI alarm definition as read from an HMI alarm export. */
export interface HmiAlarmInput {
  id: string;
  text: string;
  alarmClass?: string;
  triggerTag: string;
  triggerBit?: number;
}

export type OccurrenceCounts = Record<string, number> | Map<string, number>;

function countOf(counts: OccurrenceCounts | undefined, id: string): number {
  if (!counts) return 0;
  return (counts instanceof Map ? counts.get(id) : counts[id]) ?? 0;
}

/**
 * Bit `bit` of a byte/word/dword address, HMI numbering: bit 0 is the least significant bit,
 * which in S7 (big-endian) lives in the last byte: bit 0 of %MW10 is %M11.0.
 */
export function bitOfAddress(address: string, bit: number): string | undefined {
  const p = parseAddress(address);
  if (!p || p.area === 'T' || p.area === 'C' || !Number.isInteger(bit) || bit < 0) return undefined;
  if (p.width === 'X') return bit === 0 ? address : undefined;
  const bytes = p.width === 'B' ? 1 : p.width === 'W' ? 2 : 4;
  if (bit >= bytes * 8) return undefined;
  return formatAddress({ ...p, width: 'X', byte: p.byte + bytes - 1 - Math.floor(bit / 8), bit: bit % 8 });
}

function hmiTrigger(a: Analysis, h: HmiAlarmInput): { key: string; label: string } | undefined {
  const name = h.triggerTag?.trim();
  if (!name) return undefined;
  const tag = a.tagsByName.get(name.replace(/^"(.*)"$/, '$1').toLowerCase());
  if (tag) {
    if (h.triggerBit !== undefined && tag.address) {
      const bitAddr = bitOfAddress(tag.address, h.triggerBit);
      if (bitAddr) {
        const key = a.index.keyFor({ raw: bitAddr, kind: 'address', address: bitAddr }, '');
        if (key) return { key, label: labelForKey(key) };
      }
    }
    const key = `tag:${tag.name}`;
    return { key, label: h.triggerBit !== undefined ? `${labelForKey(key)} bit ${h.triggerBit}` : labelForKey(key) };
  }
  const op = classify(name.includes('"') || name.startsWith('%') || name.startsWith('#') ? name : `"${name}"`);
  if (op.kind === 'address' && op.address && h.triggerBit !== undefined) {
    const bitAddr = bitOfAddress(op.address, h.triggerBit);
    if (bitAddr) op.address = bitAddr;
  }
  const key = a.index.keyFor(op, '');
  if (!key) return undefined;
  const bitNote = h.triggerBit !== undefined && op.kind !== 'address' ? ` bit ${h.triggerBit}` : '';
  return { key, label: `${labelForKey(key)}${bitNote}` };
}

function writersOf(a: Analysis, key: string, also?: string): Assignment[] {
  const w = a.writers();
  const out = [...(w.get(key) ?? [])];
  if (also && also !== key) for (const x of w.get(also) ?? []) if (!out.includes(x)) out.push(x);
  return out;
}

/**
 * Alarm cards: program alarms (Classic message texts, TIA Program_Alarm; one card per id,
 * the first language wins) and HMI alarms when given.
 */
export function alarmCards(model: ProgramModel, hmiAlarms?: HmiAlarmInput[], occurrenceCounts?: OccurrenceCounts): AlarmCard[] {
  const a = analysisFor(model);
  const out: AlarmCard[] = [];
  const seen = new Set<string>();
  for (const al of model.alarms) {
    if (seen.has(al.id)) continue;
    seen.add(al.id);
    const card: AlarmCard = { id: al.id, text: al.text, source: 'program', writers: [], occurrences: countOf(occurrenceCounts, al.id) };
    if (al.alarmClass) card.alarmClass = al.alarmClass;
    if (al.trigger) {
      const blockId = al.block ? (a.index.findBlock(al.block)?.id ?? '') : '';
      const key = a.index.keyFor(al.trigger, blockId);
      if (key) {
        card.trigger = { key, label: labelForKey(key) };
        card.writers = writersOf(a, key);
      }
    }
    out.push(card);
  }
  for (const h of hmiAlarms ?? []) {
    const card: AlarmCard = { id: h.id, text: h.text, source: 'hmi', writers: [], occurrences: countOf(occurrenceCounts, h.id) };
    if (h.alarmClass) card.alarmClass = h.alarmClass;
    const t = hmiTrigger(a, h);
    if (t) {
      card.trigger = t;
      const tag = a.tagsByName.get(h.triggerTag.replace(/^"(.*)"$/, '$1').toLowerCase());
      card.writers = writersOf(a, t.key, tag ? `tag:${tag.name}` : undefined);
    }
    out.push(card);
  }
  return out;
}

/** Everything about one operand: where it is written (as text), read, wired and alarmed. */
export function tagCard(model: ProgramModel, key: string, logbookCount = 0, hmiAlarms?: HmiAlarmInput[]): TagCard {
  const a = analysisFor(model);
  const target = a.index.target(key);
  const card: TagCard = {
    key,
    label: labelForKey(key),
    writers: a.writers().get(key) ?? [],
    readers: a.readers().get(key) ?? [],
    alarms: [],
    logbookEntries: logbookCount,
  };
  const address = a.addressOf(key);
  if (address) card.address = address;
  if (target?.datatype) card.datatype = target.datatype;
  if (target?.comment) card.comment = target.comment;
  const ch = a.channelOf(key);
  if (ch) card.channel = ch;
  for (const al of alarmCards(model, hmiAlarms)) if (al.trigger?.key === key) card.alarms.push({ id: al.id, text: al.text });
  return card;
}
