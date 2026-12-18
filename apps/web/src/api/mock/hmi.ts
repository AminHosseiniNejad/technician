/**
 * Mock of the v0.7 HMI routes: one synthetic Comfort panel (HMI_1, TP700, 800x480) on the conveyor demo
 * machine. HMI tags point at the demo program's PLC tags, so the R3 mock live stream (./plcSim) drives them.
 * Like the real API, nothing here accepts an HMI action.
 */
import type { HmiDevice, HmiDeviceSummary, HmiItem, HmiScreen, HmiScreenView, HmiTag, HmiUsage, User } from '@technician/api-contract';
import type { Api, ApiRequestError } from '../client';

type HmiApi = Pick<Api, 'hmiDevices' | 'hmiScreen' | 'hmiUsage'>;

export interface HmiDeps {
  needUser: () => User;
  delay: (ms?: number) => Promise<unknown>;
  notFound: (what: string) => ApiRequestError;
  /** Does this version carry the demo HMI? */
  hasHmi: (versionId: string) => boolean;
}

const CONN = 'HMI_Connection_1';

const TAGS: HmiTag[] = [
  { name: 'Conveyor_Running', table: 'Conveyor', dataType: 'Bool', connection: CONN, plcTag: 'Motor1_Run', address: '%Q4.0', plcKey: 'tag:Motor1_Run' },
  { name: 'Motor_Speed', table: 'Conveyor', dataType: 'Real', connection: CONN, plcTag: 'Speed_Percent', address: '%MD40', plcKey: 'tag:Speed_Percent' },
  { name: 'Speed_Raw', table: 'Conveyor', dataType: 'Int', connection: CONN, plcTag: 'Speed_Actual', address: '%IW64', plcKey: 'tag:Speed_Actual' },
  { name: 'Speed_Setpoint', table: 'Conveyor', dataType: 'Int', connection: CONN, plcTag: 'Speed_Setpoint', address: '%QW64', plcKey: 'tag:Speed_Setpoint' },
  { name: 'Start_PB', table: 'Conveyor', dataType: 'Bool', connection: CONN, plcTag: 'Start_PB', address: '%I0.0', plcKey: 'tag:Start_PB', comment: 'Start från panelen' },
  { name: 'Stop_PB', table: 'Conveyor', dataType: 'Bool', connection: CONN, plcTag: 'Stop_PB', address: '%I0.1', plcKey: 'tag:Stop_PB' },
  { name: 'Auto_Mode', table: 'Conveyor', dataType: 'Bool', connection: CONN, plcTag: 'Auto_Mode', address: '%I0.4', plcKey: 'tag:Auto_Mode' },
  { name: 'Start_Delay_ET', table: 'Conveyor', dataType: 'Time', connection: CONN, plcTag: 'Start_Delay_ET', address: '%MD30', plcKey: 'tag:Start_Delay_ET' },
  { name: 'Status_Word', table: 'Conveyor', dataType: 'Word', connection: CONN, plcTag: 'Status_Word', address: '%MW10', plcKey: 'tag:Status_Word' },
  { name: 'Fault_Active', table: 'Alarms', dataType: 'Bool', connection: CONN, plcTag: 'Fault_Active', address: '%M10.2', plcKey: 'tag:Fault_Active' },
  { name: 'Lamp_Fault', table: 'Alarms', dataType: 'Bool', connection: CONN, plcTag: 'Lamp_Fault', address: '%Q4.1', plcKey: 'tag:Lamp_Fault' },
  { name: 'Fault_Ack', table: 'Alarms', dataType: 'Bool', connection: CONN, plcTag: 'Fault_Ack', address: '%M10.1', plcKey: 'tag:Fault_Ack' },
  { name: 'Valve_Open', table: 'Pump', dataType: 'Bool', connection: CONN, plcTag: 'Valve_Open', address: '%Q4.2', plcKey: 'tag:Valve_Open' },
  { name: 'Level_High', table: 'Pump', dataType: 'Bool', connection: CONN, plcTag: 'Level_High', address: '%I1.0', plcKey: 'tag:Level_High' },
  { name: 'Drive_State', table: 'Pump', dataType: 'Int', connection: CONN, plcTag: '"Motor1_DB".State', plcKey: 'db:Motor1_DB.State' },
  // Not resolvable in this version: a DB the PLC program does not have.
  { name: 'Tank_Level', table: 'Pump', dataType: 'Real', connection: CONN, plcTag: '"Tank_DB".Level' },
  // Internal tag (no PLC connection).
  { name: 'Screen_Nr', table: 'System', dataType: 'Int' },
];

function item(kind: HmiItem['kind'], type: string, name: string, left: number, top: number, width: number, height: number, extra: Partial<HmiItem> = {}): HmiItem {
  return { id: extra.id ?? name, kind, type: `Hmi.Screen.${type}`, name, left, top, width, height, tags: [], layer: 0, ...extra };
}
const nav = (name: string, text: string, left: number, target: string): HmiItem =>
  item('button', 'Button', name, left, 428, 140, 44, {
    text,
    navigateTo: target,
    backColor: '#3a4a5e',
    foreColor: '#ffffff',
    fontSize: 15,
    tags: [{ tag: 'Screen_Nr', role: 'event', event: 'Click', action: 'ActivateScreen' }],
  });

const TEMPLATE: HmiScreen = {
  name: 'Template_1',
  folder: '@Templates',
  width: 800,
  height: 480,
  backColor: '#dfe3e8',
  items: [
    item('rectangle', 'Rectangle', 'Header_Bar', 0, 0, 800, 48, { backColor: '#1d3f72', foreColor: '#1d3f72' }),
    item('text', 'TextField', 'Title', 16, 10, 420, 28, { text: 'Transportband TB-01', foreColor: '#ffffff', fontSize: 20, layer: 1 }),
    item('other', 'DateTimeField', 'Date_Time', 590, 10, 196, 28, { foreColor: '#ffffff', layer: 1 }),
    item('rectangle', 'Rectangle', 'Footer_Bar', 0, 420, 800, 60, { backColor: '#2a3442', foreColor: '#2a3442' }),
    { ...nav('Nav_Start', 'Start', 12, 'Start'), layer: 1 },
    { ...nav('Nav_Pump', 'Pump', 162, 'Pump'), layer: 1 },
    { ...nav('Nav_Alarms', 'Larm', 312, 'Alarms'), layer: 1 },
  ],
};

const START: HmiScreen = {
  name: 'Start',
  number: 1,
  width: 800,
  height: 480,
  backColor: '#dfe3e8',
  template: 'Template_1',
  items: [
    item('text', 'TextField', 'Lbl_Conveyor', 24, 66, 200, 24, { text: 'Transportband', fontSize: 16, foreColor: '#15191f' }),
    item('rectangle', 'Rectangle', 'Conveyor_Indicator', 24, 96, 360, 60, {
      backColor: '#8c96a3',
      foreColor: '#15191f',
      tags: [{ tag: 'Conveyor_Running', role: 'appearance' }],
    }),
    item('text', 'TextField', 'Lbl_Speed', 24, 176, 160, 24, { text: 'Motorvarvtal', fontSize: 15, foreColor: '#15191f' }),
    item('io-field', 'IOField', 'Motorvarvtal', 190, 172, 120, 32, {
      format: 's999.9',
      mode: 'output',
      unit: '%',
      backColor: '#ffffff',
      foreColor: '#15191f',
      fontSize: 16,
      tags: [{ tag: 'Motor_Speed', role: 'value' }],
    }),
    item('text', 'TextField', 'Lbl_Speed_Raw', 24, 218, 160, 24, { text: 'Varvtal (rå)', fontSize: 15, foreColor: '#15191f' }),
    item('io-field', 'IOField', 'Speed_Raw_Field', 190, 214, 120, 32, {
      format: 's99999',
      mode: 'output',
      backColor: '#ffffff',
      foreColor: '#15191f',
      fontSize: 16,
      tags: [{ tag: 'Speed_Raw', role: 'value' }],
    }),
    item('bar', 'Bar', 'Bar_Speed', 330, 172, 54, 116, { backColor: '#ffffff', foreColor: '#1f6b3a', tags: [{ tag: 'Speed_Raw', role: 'value' }] }),
    item('text', 'TextField', 'Lbl_Setpoint', 24, 260, 160, 24, { text: 'Börvärde', fontSize: 15, foreColor: '#15191f' }),
    item('io-field', 'IOField', 'Speed_Setpoint_Field', 190, 256, 120, 32, {
      format: 's9999',
      mode: 'input',
      backColor: '#fffbe6',
      foreColor: '#15191f',
      fontSize: 16,
      tags: [{ tag: 'Speed_Setpoint', role: 'value' }],
    }),
    item('text', 'TextField', 'Lbl_Mode', 24, 302, 160, 24, { text: 'Driftläge', fontSize: 15, foreColor: '#15191f' }),
    item('symbolic-io', 'SymbolicIOField', 'Mode_Field', 190, 298, 120, 32, {
      mode: 'output',
      backColor: '#ffffff',
      foreColor: '#15191f',
      fontSize: 15,
      tags: [{ tag: 'Auto_Mode', role: 'value' }],
    }),
    item('text', 'TextField', 'Lbl_Delay', 24, 344, 160, 24, { text: 'Startfördröjning', fontSize: 15, foreColor: '#15191f' }),
    item('io-field', 'IOField', 'Delay_Field', 190, 340, 120, 32, {
      format: '99999',
      mode: 'output',
      unit: 'ms',
      backColor: '#ffffff',
      foreColor: '#15191f',
      fontSize: 15,
      tags: [{ tag: 'Start_Delay_ET', role: 'value' }],
    }),
    item('io-field', 'IOField', 'Status_Field', 330, 340, 90, 32, {
      format: 'FFFF',
      mode: 'output',
      backColor: '#ffffff',
      foreColor: '#15191f',
      fontSize: 15,
      tags: [{ tag: 'Status_Word', role: 'value' }],
    }),
    item('button', 'Button', 'Btn_Start', 460, 96, 150, 60, {
      text: 'Start',
      backColor: '#1f6b3a',
      foreColor: '#ffffff',
      fontSize: 18,
      layer: 1,
      tags: [
        { tag: 'Start_PB', role: 'event', event: 'Press', action: 'SetBit' },
        { tag: 'Start_PB', role: 'event', event: 'Release', action: 'ResetBit' },
      ],
    }),
    item('button', 'Button', 'Btn_Stop', 626, 96, 150, 60, {
      text: 'Stopp',
      backColor: '#b3261e',
      foreColor: '#ffffff',
      fontSize: 18,
      layer: 1,
      tags: [
        { tag: 'Stop_PB', role: 'event', event: 'Press', action: 'ResetBit' },
        { tag: 'Stop_PB', role: 'event', event: 'Release', action: 'SetBit' },
      ],
    }),
    item('circle', 'Circle', 'Fault_Lamp', 460, 182, 40, 40, {
      backColor: '#b3261e',
      foreColor: '#15191f',
      tags: [{ tag: 'Lamp_Fault', role: 'appearance' }],
    }),
    item('text', 'TextField', 'Fault_Text', 510, 188, 266, 28, {
      text: 'STÖRNING – se larmbilden',
      backColor: '#fdecea',
      foreColor: '#b3261e',
      fontSize: 16,
      tags: [{ tag: 'Fault_Active', role: 'visibility' }],
    }),
    item('button', 'Button', 'Btn_Ack', 460, 240, 150, 48, {
      text: 'Kvittera',
      backColor: '#3a4a5e',
      foreColor: '#ffffff',
      fontSize: 16,
      tags: [{ tag: 'Fault_Ack', role: 'event', event: 'Click', action: 'SetBit' }],
    }),
    item('button', 'Button', 'Btn_To_Pump', 626, 240, 150, 48, {
      text: 'Till pump ›',
      navigateTo: 'Pump',
      backColor: '#ffffff',
      foreColor: '#1d3f72',
      fontSize: 16,
      tags: [{ tag: 'Screen_Nr', role: 'event', event: 'Click', action: 'ActivateScreen' }],
    }),
    item('line', 'Line', 'Separator', 440, 70, 0, 330, { foreColor: '#8c96a3' }),
    item('io-field', 'IOField', 'Screen_Nr_Field', 700, 384, 76, 28, {
      format: '99',
      mode: 'output',
      backColor: '#ffffff',
      foreColor: '#535b67',
      fontSize: 13,
      tags: [{ tag: 'Screen_Nr', role: 'value' }],
    }),
  ],
};

const PUMP: HmiScreen = {
  name: 'Pump',
  number: 2,
  folder: 'Process',
  width: 800,
  height: 480,
  backColor: '#dfe3e8',
  template: 'Template_1',
  items: [
    item('graphic-view', 'GraphicView', 'Pump_Symbol', 40, 80, 160, 160, { layer: 0 }),
    item('rectangle', 'Rectangle', 'Valve_Indicator', 230, 120, 120, 40, {
      backColor: '#8c96a3',
      foreColor: '#15191f',
      tags: [{ tag: 'Valve_Open', role: 'appearance' }],
    }),
    item('text', 'TextField', 'Lbl_Valve', 230, 90, 160, 24, { text: 'Inloppsventil', fontSize: 15, foreColor: '#15191f' }),
    item('ellipse', 'Ellipse', 'Level_High_Lamp', 380, 120, 60, 40, {
      backColor: '#d48a00',
      foreColor: '#15191f',
      tags: [
        { tag: 'Level_High', role: 'appearance' },
        { tag: 'Level_High', role: 'visibility' },
      ],
    }),
    item('gauge', 'Gauge', 'Gauge_Level', 470, 70, 150, 150, { backColor: '#ffffff', foreColor: '#15191f', tags: [{ tag: 'Tank_Level', role: 'value' }] }),
    item('graphic-io', 'GraphicIOField', 'Drive_State_Graphic', 650, 90, 100, 100, { tags: [{ tag: 'Drive_State', role: 'value' }] }),
    item('faceplate', 'FaceplateInstance', 'Motor1_Faceplate', 40, 260, 300, 140, {}),
    item('trend-view', 'TrendView', 'Speed_Trend', 360, 240, 420, 170, { tags: [{ tag: 'Speed_Raw', role: 'value' }] }),
  ],
};

const ALARMS: HmiScreen = {
  name: 'Alarms',
  number: 3,
  folder: 'Process',
  width: 800,
  height: 480,
  backColor: '#dfe3e8',
  template: 'Template_1',
  items: [
    item('alarm-view', 'AlarmView', 'Alarm_View', 16, 60, 768, 300, {}),
    item('button', 'Button', 'Btn_Ack_Alarms', 634, 368, 150, 44, {
      text: 'Kvittera',
      backColor: '#3a4a5e',
      foreColor: '#ffffff',
      fontSize: 16,
      tags: [{ tag: 'Fault_Ack', role: 'event', event: 'Click', action: 'SetBit' }],
    }),
  ],
};

export const DEMO_HMI: HmiDevice = {
  name: 'HMI_1',
  deviceType: 'TP700 Comfort',
  orderNumber: '6AV2124-0GC01-0AX0',
  width: 800,
  height: 480,
  startScreen: 'Start',
  connections: [{ name: CONN, plcName: 'PLC_1' }],
  tags: TAGS,
  // Like the parser: templates are stored among the screens, in the @Templates folder.
  screens: [START, PUMP, ALARMS, TEMPLATE],
};

function screenView(dev: HmiDevice, screen: HmiScreen): HmiScreenView {
  const template = screen.template ? dev.screens.find((tp) => tp.name === screen.template) : undefined;
  const used = new Set([...(template?.items ?? []), ...screen.items].flatMap((i) => i.tags.map((r) => r.tag)));
  const tags: HmiScreenView['tags'] = {};
  for (const t of dev.tags) {
    if (!used.has(t.name)) continue;
    const { name, dataType, connection, plcTag, address, plcKey, comment } = t;
    tags[name] = { name, dataType, connection, plcTag, address, plcKey, comment };
  }
  const liveKeys = [...new Set(Object.values(tags).flatMap((t) => (t.plcKey ? [t.plcKey] : [])))].sort();
  return {
    device: { name: dev.name, deviceType: dev.deviceType, width: dev.width, height: dev.height },
    screen: structuredClone(screen),
    template: template ? structuredClone(template) : undefined,
    tags,
    liveKeys,
  };
}

export function createHmi(d: HmiDeps): { api: HmiApi } {
  const devices = (vid: string): HmiDevice[] => (d.hasHmi(vid) ? [DEMO_HMI] : []);
  return {
    api: {
      async hmiDevices(vid) {
        await d.delay();
        d.needUser();
        return devices(vid).map(
          (dev): HmiDeviceSummary => ({
            name: dev.name,
            deviceType: dev.deviceType,
            orderNumber: dev.orderNumber,
            width: dev.width,
            height: dev.height,
            startScreen: dev.startScreen,
            screens: dev.screens.map((s) => ({ name: s.name, number: s.number, folder: s.folder, itemCount: s.items.length })),
            tagCount: dev.tags.length,
            unresolvedTagCount: dev.tags.filter((t) => t.connection && !t.plcKey).length,
          }),
        );
      },
      async hmiScreen(vid, device, screen) {
        await d.delay();
        d.needUser();
        const dev = devices(vid).find((x) => x.name === device);
        const s = dev?.screens.find((x) => x.name === screen);
        if (!dev || !s) throw d.notFound('HMI screen');
        return screenView(dev, s);
      },
      async hmiUsage(vid, key) {
        await d.delay(60);
        d.needUser();
        const out: HmiUsage[] = [];
        for (const dev of devices(vid)) {
          const byName = new Map(dev.tags.map((t) => [t.name, t]));
          const add = (screen: string, it: HmiItem) => {
            for (const r of it.tags) {
              if (byName.get(r.tag)?.plcKey !== key) continue;
              out.push({ device: dev.name, screen, itemId: it.id, itemName: it.name, itemKind: it.kind, hmiTag: r.tag, role: r.role, event: r.event, action: r.action });
            }
          };
          // Template items are reported on the template screen (as the parser does); the web app maps them.
          for (const s of dev.screens) for (const it of s.items) add(s.name, it);
        }
        return out;
      },
    },
  };
}

