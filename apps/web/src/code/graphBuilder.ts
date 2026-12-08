/**
 * Tiny builder for GraphBody values (LAD/FBD networks). Used by the mock API and by tests.
 * Accesses are derived from operand wires the way the parser fills them.
 */
import type { Access, AccessKind, CallInfo, Endpoint, GraphBody, Operand, Part } from '@technician/api-contract';

export function op(raw: string): Operand {
  const s = raw.trim();
  if (s.startsWith('#')) return { raw: s, kind: 'local', name: s.slice(1).replace(/"/g, '') };
  const dbm = /^"([^"]+)"\.(.+)$/.exec(s);
  if (dbm) return { raw: s, kind: 'db-member', db: dbm[1], name: dbm[2]!.replace(/"/g, '') };
  const dbn = /^(DB\d+)\.([A-Za-z_].*)$/.exec(s);
  if (dbn && !/^DB[XBWD]\d/.test(dbn[2]!)) return { raw: s, kind: 'db-member', db: dbn[1], name: dbn[2] };
  if (/^"[^"]+"$/.test(s)) return { raw: s, kind: 'symbol', name: s.slice(1, -1) };
  if (s.startsWith('%')) return { raw: s, kind: 'address', address: s.toUpperCase() };
  if (/^(TRUE|FALSE|T#|S5T#|16#|2#|'|-?\d)/i.test(s)) return { raw: s, kind: 'literal' };
  if (/^(FB|FC|SFB|SFC|DB)\d+$/.test(s)) return { raw: s, kind: 'block', name: s };
  if (s.includes('[')) return { raw: s, kind: 'indirect' };
  return { raw: s, kind: 'symbol', name: s };
}

const WRITE_PARTS = new Set(['coil', 'scoil', 'rcoil', 'pcoil', 'ncoil', 'sr', 'rs']);

/** "12.in" -> pin endpoint; "rail" -> power rail; anything else is parsed as an operand. */
type EndSpec = string | Operand;

export class GraphBuilder {
  private n = 0;
  readonly parts: Part[] = [];
  readonly wires: GraphBody['wires'] = [];
  readonly accesses: Access[] = [];

  constructor(startUid = 21) {
    this.n = startUid;
  }

  part(name: string, extra: Partial<Omit<Part, 'uid' | 'name'>> = {}): string {
    const uid = String(this.n++);
    this.parts.push({ uid, name, ...extra });
    if (name === 'Call' && extra.call) {
      const blk: Operand = { raw: extra.call.block, kind: 'block', name: extra.call.block.replace(/"/g, '') };
      this.accesses.push({ operand: blk, kind: 'call', part: uid });
      if (extra.call.instance) this.accesses.push({ operand: extra.call.instance, kind: 'open', part: uid });
    }
    return uid;
  }

  call(block: string, instance?: string, blockKind?: CallInfo['blockKind']): string {
    const call: CallInfo = { block, blockKind, instance: instance ? { ...op(instance), kind: instance.startsWith('#') ? 'local' : 'block', name: instance.replace(/["#]/g, '') } : undefined };
    return this.part('Call', { call });
  }

  /** Box like TON with an instance shown above it (instance access recorded as readwrite). */
  instanceBox(name: string, instance: string, templateValues?: Record<string, string>): string {
    const inst = op(instance);
    const uid = this.part(name, { templateValues, call: { block: name, instance: inst } });
    this.accesses.push({ operand: inst, kind: 'readwrite', part: uid });
    return uid;
  }

  private end(s: EndSpec): Endpoint {
    if (typeof s !== 'string') return { kind: 'operand', operand: s };
    if (s === 'rail') return { kind: 'powerrail' };
    const m = /^(\d+)\.(.+)$/.exec(s);
    if (m) return { kind: 'pin', part: m[1]!, pin: m[2]! };
    return { kind: 'operand', operand: op(s) };
  }

  wire(from: EndSpec, ...to: EndSpec[]): this {
    const f = this.end(from);
    const ts = to.map((t) => this.end(t));
    this.wires.push({ uid: String(this.n++), from: f, to: ts });
    if (f.kind === 'operand') {
      for (const t of ts) {
        if (t.kind !== 'pin' || f.operand.kind === 'literal') continue;
        const part = this.parts.find((p) => p.uid === t.part);
        const kind: AccessKind = part && WRITE_PARTS.has(part.name.toLowerCase()) && t.pin === 'operand' ? 'write' : 'read';
        this.accesses.push({ operand: f.operand, kind, part: t.part });
      }
    } else if (f.kind === 'pin') {
      for (const t of ts) if (t.kind === 'operand') this.accesses.push({ operand: t.operand, kind: 'write', part: f.part });
    }
    return this;
  }

  /** Contact with its operand: returns uid. */
  contact(raw: string, opts: { negated?: boolean; name?: string } = {}): string {
    const uid = this.part(opts.name ?? 'Contact', opts.negated ? { negated: true } : {});
    this.wire(raw, `${uid}.operand`);
    return uid;
  }

  coil(raw: string, name = 'Coil'): string {
    const uid = this.part(name);
    this.wire(raw, `${uid}.operand`);
    return uid;
  }

  build(): GraphBody {
    return { kind: 'graph', parts: this.parts, wires: this.wires };
  }
}
