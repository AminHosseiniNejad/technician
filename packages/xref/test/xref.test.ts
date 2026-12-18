import { describe, expect, it } from 'vitest';
import { emptyModel, type Access, type Block, type Network, type ProgramModel } from '@technician/program-model';
import { buildIndex, callTree, diffBlock, diffVersions, search, versionStats } from '../src/index.js';

const net = (index: number, text: string, accesses: Access[]): Network => ({
  index,
  language: 'STL',
  body: { kind: 'text', text },
  accesses,
});
const block = (b: Partial<Block> & Pick<Block, 'id' | 'kind' | 'name'>): Block => ({
  language: 'STL',
  protected: false,
  safety: false,
  interface: [],
  networks: [],
  ...b,
});

function fixture(): ProgramModel {
  const m = emptyModel('step7-classic');
  m.tags = [
    { name: 'Start_PB', address: '%I0.0', datatype: 'BOOL', comment: 'Start button' },
    { name: 'Motor_Run', address: '%Q4.0', datatype: 'BOOL' },
    { name: 'Speed_Word', address: '%MW10', datatype: 'INT' },
  ];
  m.blocks = [
    block({
      id: 'OB1',
      kind: 'OB',
      number: 1,
      name: 'Main',
      networks: [
        net(1, 'CALL "Motor_FB", "Motor_DB"', [
          { operand: { raw: '"Motor_FB"', kind: 'symbol', name: 'Motor_FB' }, kind: 'call', line: 1 },
          { operand: { raw: '"Motor_DB"', kind: 'symbol', name: 'Motor_DB' }, kind: 'call', line: 1 },
        ]),
        net(2, 'L M 11.3\nT DBW [AR1,P#0.0]', [
          { operand: { raw: 'M 11.3', kind: 'address', address: '%M11.3' }, kind: 'read', line: 1 },
          { operand: { raw: 'DBW [AR1,P#0.0]', kind: 'indirect' }, kind: 'write', line: 2, unresolved: true, note: 'register-indirect' },
        ]),
        net(3, 'CALL FC 5', [{ operand: { raw: 'FC 5', kind: 'block', name: 'FC5' }, kind: 'call', line: 1 }]),
      ],
    }),
    block({
      id: 'FB10',
      kind: 'FB',
      number: 10,
      name: 'Motor_FB',
      interface: [
        { section: 'Input', members: [{ name: 'Start', datatype: 'Bool' }] },
        { section: 'Static', members: [{ name: 'Valve', datatype: '"Valve_FB"' }] },
      ],
      networks: [
        net(1, 'A "Start_PB"\n= "Motor_Run"\nT "Data".Speed', [
          { operand: { raw: '"Start_PB"', kind: 'symbol', name: 'Start_PB' }, kind: 'read', line: 1 },
          { operand: { raw: '"Motor_Run"', kind: 'symbol', name: 'Motor_Run' }, kind: 'write', line: 2 },
          { operand: { raw: '"Data".Speed', kind: 'db-member', db: 'Data', name: 'Speed' }, kind: 'write', line: 3 },
          { operand: { raw: 'MW 10', kind: 'address', address: '%MW10' }, kind: 'write', line: 3 },
        ]),
        net(2, 'CALL #Valve', [{ operand: { raw: '#Valve', kind: 'local', name: 'Valve' }, kind: 'call', line: 1 }]),
      ],
    }),
    block({ id: 'FB11', kind: 'FB', number: 11, name: 'Valve_FB', networks: [net(1, 'A #Start', [{ operand: { raw: '#Start', kind: 'local', name: 'Start' }, kind: 'read', line: 1 }])] }),
    block({ id: 'FC5', kind: 'FC', number: 5, name: 'Scale', networks: [net(1, 'L DB10.Speed', [{ operand: { raw: 'DB10.Speed', kind: 'db-member', db: 'DB10', name: 'Speed' }, kind: 'read', line: 1 }])] }),
    block({ id: 'DB10', kind: 'DB', number: 10, name: 'Data', language: 'DB', interface: [{ section: 'None', members: [{ name: 'Speed', datatype: 'Int', comment: 'rpm' }] }] }),
    block({ id: 'DB11', kind: 'DB', number: 11, name: 'Motor_DB', language: 'DB', instanceOf: 'Motor_FB' }),
  ];
  return m;
}

describe('xref index', () => {
  const idx = buildIndex(fixture());

  it('joins symbol and address to one tag key', () => {
    const r = idx.xref('tag:Motor_Run')!;
    expect(r.target.label).toBe('Motor_Run (%Q4.0)');
    expect(r.locations).toHaveLength(1);
    expect(r.locations[0]!.kind).toBe('write');
  });

  it('joins "Data".Speed and DB10.Speed', () => {
    const r = idx.xref('db:Data.Speed')!;
    expect(r.locations.map((l) => l.blockId).sort()).toEqual(['FB10', 'FC5']);
    expect(r.target.comment).toBe('rpm');
  });

  it('finds overlapping addresses', () => {
    // %MW10 (tag Speed_Word) covers %M11.3
    const r = idx.xref('tag:Speed_Word')!;
    expect(r.locations.some((l) => l.overlap && l.raw === 'M 11.3')).toBe(true);
  });

  it('lists unresolved places', () => {
    expect(idx.unresolved).toHaveLength(1);
    expect(idx.unresolved[0]).toMatchObject({ blockId: 'OB1', network: 2, kind: 'write', unresolved: true });
  });

  it('resolves raw operand text in a block context', () => {
    expect(idx.resolve('"Motor_Run"', 'FB10')?.key).toBe('tag:Motor_Run');
    expect(idx.resolve('#Start', 'FB11')?.key).toBe('local:FB11.Start');
    expect(idx.resolve('Q4.0', 'OB1')?.key).toBe('tag:Motor_Run');
  });
});

describe('AT overlays', () => {
  it('links a member and its AT views', () => {
    const m = fixture();
    m.blocks.push(
      block({
        id: 'FB30',
        kind: 'FB',
        number: 30,
        name: 'Pack',
        interface: [{ section: 'Static', members: [{ name: 'MyWord', datatype: 'Word' }, { name: 'Bits', datatype: 'Array[0..15] of Bool', at: 'MyWord' }] }],
        networks: [
          net(1, '#Bits[8] := TRUE;', [{ operand: { raw: '#Bits[8]', kind: 'local', name: 'Bits[8]' }, kind: 'write', line: 1 }]),
          net(2, 'x := #MyWord;', [{ operand: { raw: '#MyWord', kind: 'local', name: 'MyWord' }, kind: 'read', line: 1 }]),
        ],
      }),
    );
    const idx = buildIndex(m);
    const word = idx.xref('local:FB30.MyWord')!;
    expect(word.locations).toEqual(expect.arrayContaining([expect.objectContaining({ raw: '#Bits[8]', kind: 'write', overlap: true })]));
    const bits = idx.xref('local:FB30.Bits')!;
    expect(bits.locations.some((l) => l.raw === '#MyWord' && l.overlap)).toBe(true);
  });
});

describe('call tree', () => {
  it('resolves instance DBs and multi-instances, merges CALL FB, DB', () => {
    const tree = callTree(buildIndex(fixture()));
    const ob1 = tree.find((n) => n.blockId === 'OB1')!;
    expect(ob1.children.map((c) => c.blockId)).toEqual(['FB10', 'FC5']);
    expect(ob1.children[0]!.instance).toBe('Motor_DB');
    expect(ob1.children[0]!.children[0]).toMatchObject({ blockId: 'FB11', instance: '#Valve' });
    expect(tree.some((n) => n.blockId === 'FB10')).toBe(false);
  });
});

describe('search', () => {
  it('finds tags, blocks and code', () => {
    const hits = search(buildIndex(fixture()), 'motor');
    expect(hits[0]!.type).toBe('block');
    expect(hits.some((h) => h.type === 'tag' && h.label === 'Motor_Run')).toBe(true);
    expect(hits.some((h) => h.type === 'code')).toBe(true);
  });
});

describe('diff', () => {
  it('reports added, removed and changed blocks', () => {
    const before = fixture();
    const after = fixture();
    after.blocks = after.blocks.filter((b) => b.id !== 'FC5');
    const fb10 = after.blocks.find((b) => b.id === 'FB10')!;
    fb10.networks[0] = net(1, 'A "Start_PB"\nAN "Stop_PB"\n= "Motor_Run"', []);
    after.blocks.push(block({ id: 'FC6', kind: 'FC', number: 6, name: 'New' }));

    const d = diffVersions(after, before);
    expect(d.find((x) => x.blockId === 'FB10')).toMatchObject({ status: 'changed', networksChanged: [1] });
    expect(d.find((x) => x.blockId === 'FC5')?.status).toBe('removed');
    expect(d.find((x) => x.blockId === 'FC6')?.status).toBe('added');
    expect(d.find((x) => x.blockId === 'OB1')?.status).toBe('unchanged');

    const bd = diffBlock(after, before, 'FB10')!;
    expect(bd.networks[0]!.status).toBe('changed');
    expect(bd.networks[0]!.after).toContain('AN "Stop_PB"');
  });

  it('stats count unresolved and kinds', () => {
    const s = versionStats(fixture());
    expect(s.unresolved).toBe(1);
    expect(s.blocksByKind.FB).toBe(2);
  });
});

describe('DB and UDT members', () => {
  const model = () => {
    const m = emptyModel('tia-portal');
    m.blocks = [
      block({ id: 'UDT:typeMotor', kind: 'UDT', name: 'typeMotor', language: 'UDT', interface: [{ section: 'None', members: [{ name: 'Run', datatype: 'Bool' }, { name: 'Speed', datatype: 'Real' }] }] }),
      block({
        id: 'DB1',
        kind: 'DB',
        number: 1,
        name: 'Plant',
        language: 'DB',
        interface: [{ section: 'Static', members: [{ name: 'M1', datatype: '"typeMotor"' }, { name: 'Pumps', datatype: 'Array[1..4] of "typeMotor"' }, { name: 'Spare', datatype: 'Int' }] }],
      }),
      block({
        id: 'FB2',
        kind: 'FB',
        number: 2,
        name: 'Ctl',
        language: 'SCL',
        interface: [{ section: 'InOut', members: [{ name: 'motor', datatype: '"typeMotor"' }] }],
        networks: [net(1, '#motor.Run := TRUE;', [{ operand: { raw: '#motor.Run', kind: 'local', name: 'motor.Run' }, kind: 'write', line: 1 }])],
      }),
      block({
        id: 'OB1',
        kind: 'OB',
        number: 1,
        name: 'Main',
        language: 'SCL',
        networks: [
          net(1, '"Plant".M1.Run := TRUE; "Plant".Pumps[2].Run := FALSE; x := "Plant".M1;', [
            { operand: { raw: '"Plant".M1.Run', kind: 'db-member', db: 'Plant', name: 'M1.Run' }, kind: 'write', line: 1 },
            { operand: { raw: '"Plant".Pumps[2].Run', kind: 'db-member', db: 'Plant', name: 'Pumps[2].Run' }, kind: 'write', line: 1 },
            { operand: { raw: '"Plant".M1', kind: 'db-member', db: 'Plant', name: 'M1' }, kind: 'read', line: 1 },
          ]),
        ],
      }),
    ];
    return buildIndex(m);
  };

  it('lists a structure member with the uses of its sub-members', () => {
    const r = model().xref('db:Plant.M1')!;
    expect(r.locations.map((l) => l.raw).sort()).toEqual(['"Plant".M1', '"Plant".M1.Run']);
  });

  it('shows whole-structure accesses on a sub-member as overlap', () => {
    const r = model().xref('db:Plant.M1.Run')!;
    expect(r.target.datatype).toBe('Bool');
    expect(r.locations).toEqual(expect.arrayContaining([expect.objectContaining({ raw: '"Plant".M1', overlap: true })]));
  });

  it('answers an unused declared member with an empty list, not "not found"', () => {
    expect(model().xref('db:Plant.Spare')).toMatchObject({ locations: [] });
    expect(model().xref('db:Plant.Nope')).toBeUndefined();
  });

  it('cross-references a UDT element through every DB and block member of that type', () => {
    const r = model().xref('udt:typeMotor.Run')!;
    expect(r.target).toMatchObject({ kind: 'udt-member', label: '"typeMotor".Run', datatype: 'Bool' });
    expect(r.locations.map((l) => `${l.blockId} ${l.raw}`).sort()).toEqual(['FB2 #motor.Run', 'OB1 "Plant".M1.Run', 'OB1 "Plant".Pumps[2].Run']);
    expect(model().xref('udt:typeMotor.Speed')!.locations).toEqual([]);
  });
});
