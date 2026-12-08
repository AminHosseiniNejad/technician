/**
 * Demo program for the mock API: a small conveyor/pump cell on an S7-1500 after migration.
 * variant 1 = handover after migration, variant 2 = after commissioning changes.
 * Generic names only.
 */
import type { Access, Block, HardwareItem, InterfaceSection, Network, ProgramModel, Tag } from '@technician/api-contract';
import { GraphBuilder, op } from '../../code/graphBuilder';

function graphNet(index: number, title: string, comment: string | undefined, language: 'LAD' | 'FBD', build: (g: GraphBuilder) => void): Network {
  const g = new GraphBuilder(21);
  build(g);
  return { index, title, comment, language, body: g.build(), accesses: g.accesses };
}

function textNet(index: number, title: string, comment: string | undefined, language: 'STL' | 'SCL', text: string, accesses: Access[]): Network {
  return { index, title, comment, language, body: { kind: 'text', text }, accesses };
}

const acc = (raw: string, kind: Access['kind'], line: number, extra: Partial<Access> = {}): Access => ({ operand: op(raw), kind, line, ...extra });

export const TAGS: Tag[] = [
  { name: 'Start_PB', address: '%I0.0', datatype: 'Bool', comment: 'Start push button, panel', table: 'IO' },
  { name: 'Stop_PB', address: '%I0.1', datatype: 'Bool', comment: 'Stop push button (NC)', table: 'IO' },
  { name: 'EStop_OK', address: '%I0.2', datatype: 'Bool', comment: 'Emergency stop circuit OK', table: 'IO' },
  { name: 'Motor1_Feedback', address: '%I0.3', datatype: 'Bool', comment: 'Contactor feedback motor 1', table: 'IO' },
  { name: 'Auto_Mode', address: '%I0.4', datatype: 'Bool', comment: 'Selector switch auto', table: 'IO' },
  { name: 'Jog_PB', address: '%I0.5', datatype: 'Bool', comment: 'Jog push button', table: 'IO' },
  { name: 'Level_High', address: '%I1.0', datatype: 'Bool', comment: 'Tank level high switch', table: 'IO' },
  { name: 'Guard_Closed', address: '%I1.1', datatype: 'Bool', comment: 'Guard door closed (F-DI)', table: 'IO' },
  { name: 'Speed_Actual', address: '%IW64', datatype: 'Int', comment: 'Drive actual speed, raw', table: 'IO' },
  { name: 'Motor1_Run', address: '%Q4.0', datatype: 'Bool', comment: 'Contactor motor 1', table: 'IO' },
  { name: 'Lamp_Fault', address: '%Q4.1', datatype: 'Bool', comment: 'Fault lamp, panel', table: 'IO' },
  { name: 'Valve_Open', address: '%Q4.2', datatype: 'Bool', comment: 'Inlet valve open', table: 'IO' },
  { name: 'Safe_Enable', address: '%Q5.0', datatype: 'Bool', comment: 'Safe enable to drive (F-DQ)', table: 'IO' },
  { name: 'Speed_Setpoint', address: '%QW64', datatype: 'Int', comment: 'Drive speed setpoint, raw', table: 'IO' },
  { name: 'Clock_1Hz', address: '%M0.5', datatype: 'Bool', comment: 'Clock memory 1 Hz', table: 'System' },
  { name: 'Status_Word', address: '%MW10', datatype: 'Word', comment: 'Status word for HMI (overlaps M10.x bits)', table: 'Memory' },
  { name: 'System_Running', address: '%M10.0', datatype: 'Bool', comment: 'System running', table: 'Memory' },
  { name: 'Fault_Ack', address: '%M10.1', datatype: 'Bool', comment: 'Fault acknowledge from HMI', table: 'Memory' },
  { name: 'Fault_Active', address: '%M10.2', datatype: 'Bool', comment: 'Any fault active', table: 'Memory' },
  { name: 'Start_Delay_Done', address: '%M10.3', datatype: 'Bool', comment: 'Start delay elapsed', table: 'Memory' },
  { name: 'Motor1_Fault', address: '%M10.4', datatype: 'Bool', comment: 'Motor 1 fault', table: 'Memory' },
  { name: 'Level_Alarm', address: '%M10.5', datatype: 'Bool', comment: 'Level alarm latched', table: 'Memory' },
  { name: 'Fault_Ack_Edge', address: '%M10.6', datatype: 'Bool', comment: 'Edge memory for Fault_Ack', table: 'Memory' },
  { name: 'Pointer_Index', address: '%MW20', datatype: 'Int', comment: 'Recipe index for indirect access', table: 'Memory' },
  { name: 'Start_Delay_ET', address: '%MD30', datatype: 'Time', comment: 'Start delay elapsed time', table: 'Memory' },
  { name: 'Speed_Percent', address: '%MD40', datatype: 'Real', comment: 'Speed setpoint in percent', table: 'Memory' },
];

export const HARDWARE: HardwareItem[] = [
  { id: 'hw1', name: 'PS 60W 24/48/60VDC', type: 'ps', station: 'PLC_1', rack: 0, slot: 0, orderNumber: '6ES7505-0RA00-0AB0', firmware: 'V1.0' },
  { id: 'hw2', name: 'CPU 1515-2 PN', type: 'cpu', station: 'PLC_1', rack: 0, slot: 1, orderNumber: '6ES7515-2AM02-0AB0', firmware: 'V2.9', networkAddress: 'plc-1 / 192.168.0.1' },
  { id: 'hw3', name: 'DI 32x24VDC HF', type: 'io', station: 'PLC_1', rack: 0, slot: 2, parentId: 'hw2', orderNumber: '6ES7521-1BL00-0AB0', firmware: 'V2.2', addresses: [{ area: 'I', start: 0, length: 4 }] },
  { id: 'hw4', name: 'DQ 32x24VDC/0.5A HF', type: 'io', station: 'PLC_1', rack: 0, slot: 3, parentId: 'hw2', orderNumber: '6ES7522-1BL01-0AB0', firmware: 'V1.1', addresses: [{ area: 'Q', start: 4, length: 4 }] },
  { id: 'hw5', name: 'IM 155-6 PN ST', type: 'im', station: 'ET200SP_1', rack: 0, slot: 0, orderNumber: '6ES7155-6AU01-0BN0', firmware: 'V4.2', networkAddress: 'et200sp-1 / 192.168.0.10' },
  { id: 'hw6', name: 'F-DI 8x24VDC HF', type: 'io', station: 'ET200SP_1', rack: 0, slot: 1, parentId: 'hw5', orderNumber: '6ES7136-6BA00-0CA0', firmware: 'V1.0', addresses: [{ area: 'I', start: 10, length: 6 }] },
  { id: 'hw7', name: 'F-DQ 4x24VDC/2A PM HF', type: 'io', station: 'ET200SP_1', rack: 0, slot: 2, parentId: 'hw5', orderNumber: '6ES7136-6DB00-0CA0', firmware: 'V1.0', addresses: [{ area: 'I', start: 16, length: 5 }, { area: 'Q', start: 16, length: 5 }] },
  { id: 'hw8', name: 'AI 4xU/I 2-wire ST', type: 'io', station: 'ET200SP_1', rack: 0, slot: 3, parentId: 'hw5', orderNumber: '6ES7134-6HD01-0BA1', firmware: 'V1.0', addresses: [{ area: 'I', start: 64, length: 8 }] },
  { id: 'hw9', name: 'AQ 2xU/I ST', type: 'io', station: 'ET200SP_1', rack: 0, slot: 4, parentId: 'hw5', orderNumber: '6ES7135-6HB00-0DA1', firmware: 'V1.0', addresses: [{ area: 'Q', start: 64, length: 4 }] },
  { id: 'hw10', name: 'Server module', type: 'other', station: 'ET200SP_1', rack: 0, slot: 5, parentId: 'hw5', orderNumber: '6ES7193-6PA00-0AA0', firmware: 'V1.1' },
];

const fbMotorInterface = (variant: 1 | 2): InterfaceSection[] => [
  {
    section: 'Input',
    members: [
      { name: 'Enable', datatype: 'Bool', comment: 'Release from sequence' },
      { name: 'Feedback', datatype: 'Bool', comment: 'Contactor feedback' },
      { name: 'Ack', datatype: 'Bool', comment: 'Acknowledge fault' },
    ],
  },
  {
    section: 'Output',
    members: [
      { name: 'Run', datatype: 'Bool', comment: 'Run command to contactor' },
      { name: 'Fault', datatype: 'Bool', comment: 'Feedback fault' },
    ],
  },
  {
    section: 'Static',
    members: [
      {
        name: 'FeedbackTimer',
        datatype: 'TON_TIME',
        comment: 'Feedback supervision',
        members: [
          { name: 'PT', datatype: 'Time' },
          { name: 'ET', datatype: 'Time' },
          { name: 'IN', datatype: 'Bool' },
          { name: 'Q', datatype: 'Bool' },
        ],
      },
      { name: 'State', datatype: 'Int', initial: '0', comment: '0 = stopped, 1 = running, 9 = fault' },
      ...(variant === 2 ? [{ name: 'RunTime', datatype: 'Time', initial: 'T#0ms', comment: 'Accumulated run time' }] : []),
    ],
  },
  { section: 'Temp', members: [{ name: 'tmpRun', datatype: 'Bool' }] },
];

function fbMotor(variant: 1 | 2): Block {
  const pt = variant === 1 ? 'T#2s' : 'T#3s';
  return {
    id: 'FB10',
    kind: 'FB',
    number: 10,
    name: 'Motor_FB',
    title: 'Direct-on-line motor with feedback supervision',
    comment: 'Starts a contactor and supervises the feedback contact. Fault latches until Ack.',
    language: 'LAD',
    author: 'Engineering',
    family: 'Drives',
    version: variant === 1 ? '1.0' : '1.1',
    protected: false,
    safety: false,
    interface: fbMotorInterface(variant),
    networks: [
      graphNet(1, 'Run command', 'Run while enabled and no fault.', 'LAD', (g) => {
        const a = g.contact('#Enable');
        const b = g.contact('#Fault', { negated: true });
        const c = g.coil('#Run');
        g.wire('rail', `${a}.in`).wire(`${a}.out`, `${b}.in`).wire(`${b}.out`, `${c}.in`);
      }),
      graphNet(2, 'Feedback supervision', `Fault when the contactor does not confirm within ${pt}.`, 'LAD', (g) => {
        const a = g.contact('#Run');
        const b = g.contact('#Feedback', { negated: true });
        const t = g.instanceBox('TON', '#FeedbackTimer', { time_type: 'Time' });
        const s = g.coil('#Fault', 'SCoil');
        g.wire('rail', `${a}.in`).wire(`${a}.out`, `${b}.in`).wire(`${b}.out`, `${t}.IN`).wire(pt, `${t}.PT`).wire(`${t}.Q`, `${s}.in`);
      }),
      graphNet(3, 'Reset fault', undefined, 'LAD', (g) => {
        const a = g.contact('#Ack');
        const r = g.coil('#Fault', 'RCoil');
        g.wire('rail', `${a}.in`).wire(`${a}.out`, `${r}.in`);
      }),
    ],
  };
}

function ob1(variant: 1 | 2): Block {
  const speed = variant === 1 ? '1000' : '1200';
  const networks: Network[] = [
    graphNet(1, 'System enable', 'Start latches the system; E-stop and any fault drop it.', 'LAD', (g) => {
      const start = g.contact('"Start_PB"');
      const hold = g.contact('"System_Running"');
      const estop = g.contact('"EStop_OK"');
      const fault = g.contact('"Fault_Active"', { negated: true });
      const stop = g.contact('"Stop_PB"');
      const run = g.coil('"System_Running"');
      g.wire('rail', `${start}.in`, `${hold}.in`)
        .wire(`${start}.out`, `${stop}.in`)
        .wire(`${hold}.out`, `${stop}.in`)
        .wire(`${stop}.out`, `${estop}.in`)
        .wire(`${estop}.out`, `${fault}.in`)
        .wire(`${fault}.out`, `${run}.in`);
    }),
    graphNet(2, 'Fault latch', 'Motor fault sets the common fault; acknowledge from HMI resets it.', 'LAD', (g) => {
      const f = g.contact('"Motor1_Fault"');
      const lamp = g.coil('"Lamp_Fault"');
      const set = g.coil('"Fault_Active"', 'SCoil');
      const ack = g.contact('"Fault_Ack"', { name: 'PContact' });
      g.wire('"Fault_Ack_Edge"', `${ack}.bit`);
      const reset = g.coil('"Fault_Active"', 'RCoil');
      g.wire('rail', `${f}.in`, `${ack}.in`).wire(`${f}.out`, `${set}.in`, `${lamp}.in`).wire(`${ack}.out`, `${reset}.in`);
    }),
    graphNet(3, 'Start delay', 'Horn period before the motor starts.', 'LAD', (g) => {
      const a = g.contact('"System_Running"');
      const t = g.instanceBox('TON', '"IEC_Timer_Start"', { time_type: 'Time' });
      const q = g.coil('"Start_Delay_Done"');
      g.wire('rail', `${a}.in`).wire(`${a}.out`, `${t}.IN`).wire('T#5s', `${t}.PT`).wire(`${t}.Q`, `${q}.in`).wire(`${t}.ET`, '"Start_Delay_ET"');
    }),
    graphNet(4, 'Speed setpoint', 'Fixed speed in auto mode.', 'LAD', (g) => {
      const a = g.contact('"Auto_Mode"');
      const m = g.part('Move', { templateValues: { Card: '1' } });
      g.wire('rail', `${a}.in`).wire(`${a}.out`, `${m}.en`).wire(speed, `${m}.in`).wire(`${m}.out1`, '"Speed_Setpoint"');
    }),
    graphNet(5, 'Motor 1', 'Conveyor motor, direct on line.', 'LAD', (g) => {
      const a = g.contact('"Start_Delay_Done"');
      const c = g.call('"Motor_FB"', '"Motor1_DB"', 'FB');
      g.wire('rail', `${a}.in`)
        .wire(`${a}.out`, `${c}.en`)
        .wire('"System_Running"', `${c}.Enable`)
        .wire('"Motor1_Feedback"', `${c}.Feedback`)
        .wire('"Fault_Ack"', `${c}.Ack`)
        .wire(`${c}.Run`, '"Motor1_Run"')
        .wire(`${c}.Fault`, '"Motor1_Fault"');
    }),
    graphNet(6, 'Inlet valve', 'Open on high level unless the system runs; jog overrides.', 'FBD', (g) => {
      const and = g.part('A', { negatedPins: ['in2'], templateValues: { Card: '2' } });
      const or = g.part('O', { templateValues: { Card: '2' } });
      const asg = g.coil('"Valve_Open"');
      const sr = g.part('Sr');
      g.wire('"Level_Alarm"', `${sr}.operand`);
      g.wire('"Level_High"', `${and}.in1`)
        .wire('"System_Running"', `${and}.in2`)
        .wire(`${and}.out`, `${or}.in1`)
        .wire('"Jog_PB"', `${or}.in2`)
        .wire(`${or}.out`, `${asg}.in`)
        .wire('"Level_High"', `${sr}.s`)
        .wire('"Fault_Ack"', `${sr}.r1`);
    }),
    graphNet(7, 'Drive control (vendor block)', 'Vendor block, know-how protected.', 'LAD', (g) => {
      const a = g.contact('"System_Running"');
      const c = g.call('"Vendor_Drive_Ctrl"', '"Drive_DB"', 'FB');
      g.wire('rail', `${a}.in`).wire(`${a}.out`, `${c}.en`).wire('"Speed_Setpoint"', `${c}.Setpoint`).wire('"Speed_Actual"', `${c}.Actual`);
    }),
  ];
  if (variant === 2) {
    networks.push(
      graphNet(8, 'Scaling and recipe', 'Added during commissioning.', 'LAD', (g) => {
        const c1 = g.call('"Scale_Speed"', undefined, 'FC');
        const c2 = g.call('"Copy_Recipe"', undefined, 'FC');
        g.wire('rail', `${c1}.en`).wire('"Speed_Actual"', `${c1}.Raw`).wire(`${c1}.Scaled`, '"Speed_Percent"').wire(`${c1}.eno`, `${c2}.en`).wire('3', `${c2}.Index`);
      }),
    );
  }
  return {
    id: 'OB1',
    kind: 'OB',
    number: 1,
    name: 'Main',
    title: 'Main program cycle',
    comment: 'Migrated from S7-300 (OB1). Networks keep the original order.',
    language: 'LAD',
    author: 'Engineering',
    version: variant === 1 ? '1.0' : '1.1',
    protected: false,
    safety: false,
    interface: [{ section: 'Temp', members: [{ name: 'Info', datatype: 'Struct', comment: 'Start information' }] }],
    networks,
  };
}

const SCL_TEXT = `// Scale raw drive value 0..27648 to 0..100 %
IF #Raw < 0 THEN
    #Scaled := 0.0;
ELSE
    #Scaled := INT_TO_REAL(#Raw) * 100.0 / 27648.0;
END_IF;
"Speed_Percent" := #Scaled;`;

const fc20: Block = {
  id: 'FC20',
  kind: 'FC',
  number: 20,
  name: 'Scale_Speed',
  title: 'Scale drive speed to percent',
  language: 'SCL',
  author: 'Engineering',
  version: '1.0',
  protected: false,
  safety: false,
  interface: [
    { section: 'Input', members: [{ name: 'Raw', datatype: 'Int', comment: 'Raw analog value' }] },
    { section: 'Output', members: [{ name: 'Scaled', datatype: 'Real', comment: 'Percent' }] },
  ],
  networks: [
    textNet(1, 'Scaling', undefined, 'SCL', SCL_TEXT, [
      acc('#Raw', 'read', 2),
      acc('#Scaled', 'write', 3),
      acc('#Scaled', 'write', 5),
      acc('#Raw', 'read', 5),
      acc('"Speed_Percent"', 'write', 7),
      acc('#Scaled', 'read', 7),
    ]),
  ],
};

const STL_TEXT = `      OPN   "Recipe_DB"
      L     "Pointer_Index"
      SLW   3
      LAR1
      L     #Value
      T     DBW [AR1,P#0.0]     // write via pointer
      L     %MW10
      T     #Status`;

const fc30: Block = {
  id: 'FC30',
  kind: 'FC',
  number: 30,
  name: 'Copy_Recipe',
  title: 'Copy value into recipe slot (indirect)',
  comment: 'Kept in STL from the S7-300 program. Uses register-indirect addressing.',
  language: 'STL',
  author: 'Engineering',
  version: '0.3',
  protected: false,
  safety: false,
  interface: [
    { section: 'Input', members: [{ name: 'Index', datatype: 'Int' }] },
    { section: 'Temp', members: [{ name: 'Value', datatype: 'Int' }, { name: 'Status', datatype: 'Word' }] },
  ],
  networks: [
    textNet(1, 'Indirect write into recipe', 'AR1 points into "Recipe_DB"; the target slot is only known at runtime.', 'STL', STL_TEXT, [
      { operand: { raw: '"Recipe_DB"', kind: 'block', name: 'Recipe_DB' }, kind: 'open', line: 1 },
      acc('"Pointer_Index"', 'read', 2),
      acc('#Value', 'read', 5),
      { operand: { raw: 'DBW [AR1,P#0.0]', kind: 'indirect' }, kind: 'write', line: 6, unresolved: true, note: 'STL pointer (AR1)' },
      acc('%MW10', 'read', 7),
      acc('#Status', 'write', 8),
    ]),
  ],
};

const fc40: Block = {
  id: 'FC40',
  kind: 'FC',
  number: 40,
  name: 'Lamp_Test',
  title: 'Lamp test (removed after commissioning)',
  language: 'LAD',
  protected: false,
  safety: false,
  interface: [],
  networks: [
    graphNet(1, 'Lamp test', undefined, 'LAD', (g) => {
      const a = g.contact('"Clock_1Hz"');
      const q = g.coil('"Lamp_Fault"');
      g.wire('rail', `${a}.in`).wire(`${a}.out`, `${q}.in`);
    }),
  ],
};

const fb50: Block = {
  id: 'FB50',
  kind: 'FB',
  number: 50,
  name: 'Vendor_Drive_Ctrl',
  title: 'Drive control (vendor library)',
  language: 'SCL',
  author: 'Vendor',
  family: 'VendorLib',
  version: '3.2',
  protected: true,
  safety: false,
  interface: [
    { section: 'Input', members: [{ name: 'Setpoint', datatype: 'Int' }, { name: 'Actual', datatype: 'Int' }] },
    { section: 'Output', members: [{ name: 'Ready', datatype: 'Bool' }, { name: 'Error', datatype: 'Word' }] },
  ],
  networks: [],
};

const fb100: Block = {
  id: 'FB100',
  kind: 'FB',
  number: 100,
  name: 'F_Main',
  title: 'Safety program: E-stop and guard door',
  language: 'LAD',
  author: 'Safety engineering',
  version: '1.0',
  protected: false,
  safety: true,
  interface: [{ section: 'Static', members: [{ name: 'EStop_Released', datatype: 'Bool' }] }],
  networks: [
    graphNet(1, 'Safe enable', 'F-logic: E-stop and closed guard give the safe enable.', 'LAD', (g) => {
      const a = g.contact('"EStop_OK"');
      const b = g.contact('"Guard_Closed"');
      const q = g.coil('"Safe_Enable"');
      const r = g.coil('#EStop_Released');
      g.wire('rail', `${a}.in`).wire(`${a}.out`, `${b}.in`).wire(`${b}.out`, `${q}.in`, `${r}.in`);
    }),
  ],
};

const ob30: Block = {
  id: 'OB30',
  kind: 'OB',
  number: 30,
  name: 'Cyclic interrupt',
  title: 'F-runtime group call (100 ms)',
  language: 'LAD',
  protected: false,
  safety: false,
  interface: [],
  networks: [
    graphNet(1, 'Safety program', undefined, 'LAD', (g) => {
      const c = g.call('"F_Main"', '"F_Main_DB"', 'FB');
      g.wire('rail', `${c}.en`);
    }),
  ],
};

const udt: Block = {
  id: 'UDT:RecipeData',
  kind: 'UDT',
  name: 'RecipeData',
  title: 'One recipe',
  language: 'UDT',
  protected: false,
  safety: false,
  interface: [
    {
      section: 'None',
      members: [
        { name: 'Speed', datatype: 'Int', initial: '0', comment: 'Raw speed' },
        { name: 'FillTime', datatype: 'Time', initial: 'T#10s' },
        { name: 'Name', datatype: 'String[16]' },
      ],
    },
  ],
  networks: [],
};

const dbs = (): Block[] => [
  {
    id: 'DB1',
    kind: 'DB',
    number: 1,
    name: 'IEC_Timer_Start',
    language: 'DB',
    protected: false,
    safety: false,
    instanceOf: 'TON_TIME',
    interface: [{ section: 'Static', members: [{ name: 'PT', datatype: 'Time' }, { name: 'ET', datatype: 'Time' }, { name: 'IN', datatype: 'Bool' }, { name: 'Q', datatype: 'Bool' }] }],
    networks: [],
  },
  {
    id: 'DB10',
    kind: 'DB',
    number: 10,
    name: 'Motor1_DB',
    title: 'Instance motor 1',
    language: 'DB',
    protected: false,
    safety: false,
    instanceOf: 'FB10',
    interface: fbMotorInterface(2).filter((s) => s.section !== 'Temp'),
    networks: [],
  },
  {
    id: 'DB20',
    kind: 'DB',
    number: 20,
    name: 'Recipe_DB',
    title: 'Recipes',
    language: 'DB',
    protected: false,
    safety: false,
    interface: [
      {
        section: 'None',
        members: [
          { name: 'Active', datatype: 'Int', offset: '0.0', initial: '0' },
          {
            name: 'Recipe',
            datatype: 'Array[0..9] of "RecipeData"',
            offset: '2.0',
            members: [
              { name: 'Speed', datatype: 'Int' },
              { name: 'FillTime', datatype: 'Time' },
              { name: 'Name', datatype: 'String[16]' },
            ],
          },
        ],
      },
    ],
    networks: [],
  },
  {
    id: 'DB50',
    kind: 'DB',
    number: 50,
    name: 'Drive_DB',
    language: 'DB',
    protected: false,
    safety: false,
    instanceOf: 'FB50',
    interface: [],
    networks: [],
  },
  {
    id: 'DB100',
    kind: 'DB',
    number: 100,
    name: 'F_Main_DB',
    language: 'DB',
    protected: false,
    safety: true,
    instanceOf: 'FB100',
    interface: [{ section: 'Static', members: [{ name: 'EStop_Released', datatype: 'Bool' }] }],
    networks: [],
  },
];

export function buildProgram(variant: 1 | 2): ProgramModel {
  const blocks: Block[] = [ob1(variant), ob30, fbMotor(variant), fb50, fb100, ...(variant === 2 ? [fc20] : [fc40]), fc30, ...dbs(), udt];
  const prefix = 'PLC_1/Program blocks/';
  return {
    modelVersion: '1',
    source: {
      tool: 'tia-portal',
      toolVersion: 'TIA Portal V19',
      files: blocks.map((b, i) => ({
        path: `${prefix}${b.name}.xml`,
        kind: b.kind === 'UDT' ? 'simaticml-type' : 'simaticml-block',
        sha256: (variant * 7919 + i * 104729).toString(16).padStart(64, 'a'),
        bytes: 4000 + i * 731,
      })),
    },
    plc: { name: 'PLC_1', cpuOrderNumber: '6ES7515-2AM02-0AB0', firmware: 'V2.9' },
    blocks,
    tags: variant === 2 ? TAGS : TAGS.filter((t) => t.name !== 'Speed_Percent'),
    hardware: HARDWARE,
    alarms: [],
    diagnostics: [
      { severity: 'info', code: 'protected-block', message: 'FB50 "Vendor_Drive_Ctrl" is know-how protected; only the interface was exported.', block: 'FB50' },
      { severity: 'warning', code: 'indirect-access', message: 'FC30 network 1 line 6: write through STL pointer AR1 cannot be resolved statically.', block: 'FC30', line: 6 },
      ...(variant === 1 ? [{ severity: 'warning' as const, code: 'unknown-instruction', message: 'FC40: instruction "LampTest" is not in the instruction table; shown as a box.', block: 'FC40' }] : []),
    ],
  };
}
