import { describe, expect, it } from 'vitest';
import type { Access } from '@technician/program-model';
import { alarmCards, bitOfAddress, channelForAddress, cone, locationKey, networkText, programGraph, tagCard } from '../src/index.js';
import { block, model, op, textNet } from './build.js';
import { classicModel, tiaModel } from './fixtures.js';

const lines = (...l: string[]) => l.join('\n');

function plant() {
  const m = model(
    [
      block('FC1', [textNet('STL', lines('A(', 'O "Start_PB"', 'O "Motor_Run"', ')', 'A "Enable"', 'AN "Stop_PB"', '= "Motor_Run"'))], 'STL'),
      block('FC2', [textNet('STL', lines('A "Door_OK"', 'A "Air_OK"', '= "Enable"'))], 'STL'),
      block('FC3', [textNet('STL', lines('A "Air_Sw"', '= "Air_OK"'))], 'STL'),
    ],
    [
      ['Start_PB', '%I0.0'],
      ['Stop_PB', '%I0.1'],
      ['Door_OK', '%I0.2'],
      ['Air_Sw', '%I0.3'],
      ['Motor_Run', '%Q0.0'],
      ['Enable', '%M10.0'],
      ['Air_OK', '%M10.1'],
    ],
  );
  m.hardware = [{ id: 'h1', name: 'DI 16', type: 'io', station: 'S', rack: 0, slot: 2, addresses: [{ area: 'I', start: 0, length: 2 }] }];
  return m;
}

describe('cone', () => {
  it('follows writers in expression order, marks the seal-in cycle, flattens leaves', () => {
    const c = cone(plant(), 'tag:Motor_Run');
    expect(c.root.writers).toHaveLength(1);
    expect(c.root.kind).toBe('output');
    expect(c.root.children.map((n) => [n.key, n.negated, !!n.cycle])).toEqual([
      ['tag:Start_PB', false, false],
      ['tag:Motor_Run', false, true],
      ['tag:Enable', false, false],
      ['tag:Stop_PB', true, false],
    ]);
    const enable = c.root.children[2]!;
    expect(enable.kind).toBe('memory');
    expect(enable.children.map((n) => n.key)).toEqual(['tag:Door_OK', 'tag:Air_OK']);
    expect(enable.children[1]!.children[0]!.path).toEqual(['tag:Motor_Run', 'tag:Enable', 'tag:Air_OK', 'tag:Air_Sw']);
    expect(c.leaves).toEqual([
      { key: 'tag:Start_PB', label: '"Start_PB"', negated: false, depth: 1, channel: 'S/0/2//0' },
      { key: 'tag:Door_OK', label: '"Door_OK"', negated: false, depth: 2, channel: 'S/0/2//2' },
      { key: 'tag:Air_Sw', label: '"Air_Sw"', negated: false, depth: 3, channel: 'S/0/2//3' },
      { key: 'tag:Stop_PB', label: '"Stop_PB"', negated: true, depth: 1, channel: 'S/0/2//1' },
    ]);
    expect(c.root.children[0]!.kind).toBe('input');
    expect(c.truncated).toBe(false);
  });

  it('depth limit truncates', () => {
    const c = cone(plant(), 'tag:Motor_Run', 2);
    expect(c.truncated).toBe(true);
    expect(c.leaves.map((l) => l.key)).toEqual(['tag:Start_PB', 'tag:Door_OK', 'tag:Stop_PB']);
  });

  it('S and R both count as writers (TIA FB10 #Fault)', () => {
    const c = cone(tiaModel(), 'local:FB10.Fault');
    expect(c.root.writers.map((w) => w.network)).toEqual([2, 2]);
    expect(c.root.writers.map((w) => w.text)).toEqual(['SET #Fault IF TON(IN := #Running, PT := T#5S) AND NOT #Feedback', 'RESET #Fault IF #Reset']);
    expect(c.root.children.map((n) => n.key)).toEqual(['local:FB10.Running', 'local:FB10.Feedback', 'local:FB10.Reset']);
    const running = c.root.children[0]!;
    expect(running.children.find((n) => n.key === 'local:FB10.Running')?.cycle).toBe(true);
    expect(running.children.find((n) => n.key === 'local:FB10.Fault')?.cycle).toBe(true);
  });

  it('unknown key: root without writers', () => {
    const c = cone(tiaModel(), 'tag:Nope');
    expect(c.root.writers).toEqual([]);
    expect(c.leaves).toEqual([]);
  });
});

describe('program graph and I/O channels', () => {
  it('wired-to-channel on the Classic fixture (digital and analog)', () => {
    const c = classicModel();
    const g = programGraph(c);
    const wired = new Map(g.edges.filter((e) => e.kind === 'wired-to-channel').map((e) => [e.from, e.to]));
    expect(wired.get('tag:Start_PB')).toBe('channel:Conveyor_PLC/0/4//0');
    expect(wired.get('addr:%I1.2')).toBe('channel:Conveyor_PLC/0/4//10');
    expect(wired.get('tag:Motor1_Run')).toBe('channel:Conveyor_PLC/0/5//0'); // %Q4.0, module starts at 4
    expect(wired.get('tag:Level_Raw')).toBe('channel:Conveyor_PLC/0/6//0'); // %PIW256 on the AI 8 (6ES7331)
    expect(channelForAddress(c, '%IW258')).toMatchObject({ channel: 1, signal: 'analog', direction: 'input' });
    expect(channelForAddress(c, '%I10.3')).toMatchObject({ key: 'IM 153-1//4//3', signal: 'digital' });
    expect(channelForAddress(c, '%M0.0')).toBeUndefined();
    expect(locationKey({ station: 'S', rack: 0, slot: 3, subslot: 1 }, 7)).toBe('S/0/3/1/7');
  });

  it('reads, writes, calls and triggers-alarm edges', () => {
    const g = programGraph(classicModel());
    const has = (from: string, to: string, kind: string) => g.edges.some((e) => e.from === from && e.to === to && e.kind === kind);
    expect(has('block:OB1', 'block:FB10', 'calls')).toBe(true);
    expect(has('block:FC2', 'tag:EStop', 'reads')).toBe(true);
    expect(has('block:FC2', 'addr:%Q4.3', 'writes')).toBe(true);
    expect(has('block:FC2', 'alarm:2', 'triggers-alarm')).toBe(true);
    expect(g.nodes.find((n) => n.id === 'alarm:1')?.label).toBe('Motor overload');
  });
});

describe('tag and alarm cards', () => {
  it('tag card: writers as text, readers, address, channel, logbook count', () => {
    const t = tiaModel();
    const card = tagCard(t, 'tag:Motor_Run', 3);
    expect(card.address).toBe('%Q0.0');
    expect(card.datatype).toBe('Bool');
    expect(card.channel).toBe('S71500/ET200MP station_1/0/3//0');
    expect(card.writers.map((w) => [w.blockId, w.network, w.kind])).toEqual([['OB1', 1, 'call-out']]);
    expect(card.readers).toContainEqual({ blockId: 'OB1', network: 2 });
    expect(card.logbookEntries).toBe(3);
  });

  it('program alarm cards (one per id) and HMI alarms with trigger bits', () => {
    const c = classicModel();
    const cards = alarmCards(c, undefined, { '1': 4 });
    expect(cards.map((x) => [x.id, x.text, x.source, x.occurrences])).toEqual([
      ['1', 'Motor overload', 'program', 4],
      ['2', 'Emergency stop pressed', 'program', 0],
    ]);

    const t = tiaModel();
    const hmi = alarmCards(t, [{ id: 'H1', text: 'Motor fault', alarmClass: 'Errors', triggerTag: 'Motor_Fault' }], new Map([['H1', 2]]));
    expect(hmi[0]).toMatchObject({ id: 'H1', source: 'hmi', alarmClass: 'Errors', occurrences: 2, trigger: { key: 'tag:Motor_Fault' } });
    expect(hmi[0]!.writers).toHaveLength(1);
    expect(tagCard(t, 'tag:Motor_Fault', 0, [{ id: 'H1', text: 'Motor fault', triggerTag: 'Motor_Fault' }]).alarms).toEqual([{ id: 'H1', text: 'Motor fault' }]);

    const p = plant();
    p.tags.push({ name: 'Alarm_Word', address: '%MW20', datatype: 'Word' }, { name: 'Door_Alarm', address: '%M21.3', datatype: 'Bool' });
    const w = alarmCards(p, [{ id: 'H2', text: 'Door open', triggerTag: 'Alarm_Word', triggerBit: 3 }]);
    expect(w[0]!.trigger).toEqual({ key: 'tag:Door_Alarm', label: '"Door_Alarm"' });
    expect(bitOfAddress('%MW20', 9)).toBe('%M20.1');
    expect(bitOfAddress('%MD20', 0)).toBe('%M23.0');
  });
});

describe('performance', () => {
  it('300 blocks: cone and tag card well under 100 ms after the first build', () => {
    const blocks = [];
    const tags: [string, string?][] = [];
    for (let b = 0; b < 300; b++) {
      const nets = [];
      for (let n = 0; n < 15; n++) {
        const prev = n === 0 ? (b === 0 ? 'In_0' : `T${b - 1}_14`) : `T${b}_${n - 1}`;
        const other = `In_${(b * 15 + n) % 64}`;
        const target = `T${b}_${n}`;
        const accesses: Access[] = [
          { operand: op(prev), kind: 'read', line: 1 },
          { operand: op(other), kind: 'read', line: 2 },
          { operand: op(target), kind: 'read', line: 3 },
          { operand: op(target), kind: 'write', line: 4 },
        ];
        nets.push(textNet('STL', lines(`A "${prev}"`, `A "${other}"`, `O "${target}"`, `= "${target}"`), accesses));
      }
      blocks.push(block(`FC${b + 1}`, nets, 'STL'));
    }
    for (let i = 0; i < 64; i++) tags.push([`In_${i}`, `%I${Math.floor(i / 8)}.${i % 8}`]);
    const m = model(blocks, tags);
    m.hardware = [{ id: 'h', name: 'DI 64', type: 'io', station: 'S', rack: 0, slot: 1, addresses: [{ area: 'I', start: 0, length: 8 }] }];

    const t0 = performance.now();
    cone(m, 'tag:T299_14');
    const first = performance.now() - t0;

    // Best of 5: when the whole suite runs in parallel, one round can be paused by the scheduler.
    let again = Infinity;
    let c = cone(m, 'tag:T150_7', 4);
    for (let round = 0; round < 5; round++) {
      const t1 = performance.now();
      c = cone(m, 'tag:T150_7', 4);
      tagCard(m, 'tag:T10_3');
      networkText(m, 'FC42');
      again = Math.min(again, performance.now() - t1);
    }
    expect(c.root.children.length).toBeGreaterThan(0);
    expect(again).toBeLessThan(100);
    expect(first).toBeLessThan(5000);
  });
});
