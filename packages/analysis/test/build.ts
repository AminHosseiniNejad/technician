import { emptyModel, type Access, type Block, type Endpoint, type Language, type Network, type Operand, type Part, type ProgramModel, type Wire } from '@technician/program-model';

/** Operand from short text: "Start" -> symbol, "#x" -> local, "%I0.0" -> address, "5" -> literal. */
export function op(text: string): Operand {
  if (text.startsWith('#')) return { raw: text, kind: 'local', name: text.slice(1) };
  if (text.startsWith('%')) return { raw: text, kind: 'address', address: text };
  if (/^(\d|T#|TRUE|FALSE)/.test(text)) return { raw: text, kind: 'literal' };
  return { raw: `"${text}"`, kind: 'symbol', name: text };
}

let wireId = 0;
export const rail = (...to: [string, string][]): Wire => ({ uid: `w${wireId++}`, from: { kind: 'powerrail' }, to: to.map(([part, pin]) => ({ kind: 'pin', part, pin })) });
export const pin = (part: string, p: string, ...to: [string, string][]): Wire => ({
  uid: `w${wireId++}`,
  from: { kind: 'pin', part, pin: p },
  to: to.map(([part2, pin2]): Endpoint => ({ kind: 'pin', part: part2, pin: pin2 })),
});
export const opIn = (text: string, part: string, p = 'operand'): Wire => ({ uid: `w${wireId++}`, from: { kind: 'operand', operand: op(text) }, to: [{ kind: 'pin', part, pin: p }] });
export const opOut = (part: string, p: string, text: string): Wire => ({ uid: `w${wireId++}`, from: { kind: 'pin', part, pin: p }, to: [{ kind: 'operand', operand: op(text) }] });

export function graphNet(language: Language, parts: Part[], wires: Wire[], accesses: Access[] = []): Network {
  return { index: 1, language, body: { kind: 'graph', parts, wires }, accesses };
}

export function textNet(language: Language, text: string, accesses: Access[] = []): Network {
  return { index: 1, language, body: { kind: 'text', text }, accesses };
}

export function block(id: string, networks: Network[], language: Language = 'LAD', members: string[] = []): Block {
  const m = /^([A-Z]+)(\d+)$/.exec(id)!;
  return {
    id,
    kind: m[1] as Block['kind'],
    number: Number(m[2]),
    name: id,
    language,
    protected: false,
    safety: false,
    interface: [{ section: 'Static', members: members.map((name) => ({ name, datatype: 'Bool' })) }],
    networks: networks.map((n, i) => ({ ...n, index: i + 1 })),
  };
}

export function model(blocks: Block[], tags: [string, string?][] = []): ProgramModel {
  const m = emptyModel('tia-portal');
  m.blocks = blocks;
  m.tags = tags.map(([name, address]) => ({ name, address, datatype: 'Bool' }));
  return m;
}
