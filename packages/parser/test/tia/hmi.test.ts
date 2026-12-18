/**
 * HMI (WinCC Comfort) parsing, v0.7. The HMI_1 fixture is SYNTHETIC (see fixtures/tia/conveyor-pump-line/HMI_1/README.md):
 * these tests pin the assumed SimaticML shape until a real TIA Portal V20 export replaces it.
 */
import { describe, expect, it } from 'vitest';
import type { HmiDevice, HmiScreen } from '@technician/program-model';
import { detectHmiFile, exportHash, hmiColor, HMI_TEMPLATE_FOLDER, parseExport, resolvePlcKey } from '../../src/index.js';
import type { InputFile } from '../../src/types.js';
import { loadFixtureFolder } from './helpers.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

describe('HMI: synthetic HMI_1 in conveyor-pump-line', () => {
  const files = loadFixtureFolder();
  const model = parseExport(files);
  const device = model.hmi?.[0] as HmiDevice;
  const screen = (name: string) => device.screens.find((s) => s.name === name) as HmiScreen;
  const item = (s: string, id: string) => screen(s).items.find((i) => i.id === id)!;
  const tag = (name: string) => device.tags.find((t) => t.name === name)!;

  it('finds one device with type, order number, resolution, start screen and connection', () => {
    expect(model.hmi).toHaveLength(1);
    expect(device).toMatchObject({
      name: 'HMI_1',
      deviceType: 'TP700 Comfort',
      orderNumber: '6AV2124-0GC01-0AX0',
      width: 800,
      height: 480,
      startScreen: 'Start',
      connections: [{ name: 'HMI_Connection_1', plcName: 'PLC_1' }],
    });
    // HMI files are listed as 'unknown' source files (no HMI SourceFileKind) and not reported as unsupported.
    const hmiPaths = model.source.files.filter((f) => f.path.startsWith('HMI_1/')).map((f) => f.path);
    expect(hmiPaths).toHaveLength(7);
    expect(model.diagnostics.filter((d) => d.code === 'unsupported-file' && d.file?.startsWith('HMI_1/'))).toEqual([]);
    // The PLC part keeps its tool version (V18) although the HMI files say V20.
    expect(model.source.toolVersion).toBe('TIA Portal V18');
  });

  it('lists screens by number with folders, templates last', () => {
    expect(device.screens.map((s) => `${s.folder ?? ''}/${s.name}:${s.number ?? '-'}`)).toEqual([
      '/Start:1',
      'Process/Pump:2',
      '/Alarms:3',
      `${HMI_TEMPLATE_FOLDER}/Template_1:-`,
    ]);
    expect(screen('Start')).toMatchObject({ width: 800, height: 480, backColor: '#b6b6b6', template: 'Template_1' });
    expect(screen('Template_1').template).toBeUndefined();
  });

  it('maps item kinds, positions, layers and texts', () => {
    expect(screen('Start').items.map((i) => `${i.id}:${i.kind}`)).toEqual([
      'Conveyor_Label:text',
      'Motor_Lamp:circle',
      'Fault_Text:text',
      'Pump_Label:text',
      'Pump_Speed_IO:io-field',
      'Level_Bar:bar',
      'Start_Button:button',
      'Stop_Button:button',
      'To_Pump:button',
      'To_Alarms:button',
    ]);
    expect(new Set(device.screens.flatMap((s) => s.items.map((i) => i.kind)))).toEqual(
      new Set(['text', 'circle', 'io-field', 'bar', 'button', 'rectangle', 'gauge', 'switch', 'alarm-view', 'date-time']),
    );
    expect(item('Start', 'Level_Bar')).toMatchObject({ type: 'Hmi.Screen.Bar', left: 420, top: 70, width: 40, height: 200, layer: 0 });
    expect(item('Start', 'To_Alarms').layer).toBe(1);
    // Rich text (<body><p>) in en-US wins over de-DE; entities decoded.
    expect(item('Template_1', 'Title_Text')).toMatchObject({ text: 'Conveyor & Pump Line', fontSize: 19, foreColor: '#ffffff' });
    expect(item('Template_1', 'Clock')).toMatchObject({ kind: 'date-time', type: 'Hmi.Screen.DateTimeField' });
    expect(item('Start', 'Start_Button')).toMatchObject({ text: 'Start', backColor: '#009900', foreColor: '#ffffff', fontSize: 13 });
    expect(item('Alarms', 'Alarm_View')).toMatchObject({ kind: 'alarm-view', left: 10, top: 60, width: 780, height: 310 });
  });

  it('reads IO field format, mode and unit', () => {
    expect(item('Start', 'Pump_Speed_IO')).toMatchObject({ format: 's999.9', mode: 'output', unit: '%' });
    expect(item('Pump', 'Speed_Setpoint').mode).toBe('input-output');
    expect(item('Pump', 'Max_Level_IO').mode).toBe('input');
  });

  it('reads tag references: process value, visibility, appearance, events and navigation', () => {
    expect(item('Start', 'Pump_Speed_IO').tags).toEqual([{ tag: 'Pump_Speed', role: 'value' }]);
    expect(item('Start', 'Fault_Text').tags).toEqual([{ tag: 'Motor_Fault', role: 'visibility' }]);
    expect(item('Start', 'Motor_Lamp').tags).toEqual([{ tag: 'Motor_Running', role: 'appearance' }]);
    expect(item('Start', 'Start_Button').tags).toEqual([
      { tag: 'HMI_Start_PB', role: 'event', event: 'Press', action: 'SetBit' },
      { tag: 'HMI_Start_PB', role: 'event', event: 'Release', action: 'ResetBit' },
    ]);
    expect(item('Start', 'Stop_Button').tags.map((t) => t.action)).toEqual(['SetBit', 'ResetBit']);
    // ActivateScreen with a screen link and with a plain parameter value.
    expect(item('Start', 'To_Pump')).toMatchObject({ navigateTo: 'Pump', tags: [] });
    expect(item('Start', 'To_Alarms').navigateTo).toBe('Alarms');
    expect(item('Pump', 'Back_Button').navigateTo).toBe('Start');
    expect(item('Start', 'Level_Bar').navigateTo).toBeUndefined();
  });

  it('resolves HMI tags to PLC operand keys in the xref format', () => {
    expect(device.tags).toHaveLength(14);
    expect(tag('Motor_Running')).toMatchObject({ connection: 'HMI_Connection_1', plcTag: 'Motor_Run', dataType: 'Bool', plcKey: 'tag:Motor_Run', comment: 'Conveyor motor contactor', table: 'Default tag table' });
    expect(tag('HMI_Start_PB').plcKey).toBe('tag:Start_PB');
    expect(tag('Conveyor_Running').plcKey).toBe('db:Plant_Data.Conveyor.Running');
    expect(tag('Pump_Speed').plcKey).toBe('db:Plant_Data.Pump_Speed'); // unquoted DB name
    expect(tag('Max_Level').plcKey).toBe('db:Plant_Data.Limits.Max_Level');
    expect(tag('Level_Raw_Abs')).toMatchObject({ address: '%IW64', plcKey: 'tag:Level_Raw' }); // absolute address -> PLC tag
    expect(tag('Operator_Note').connection).toBeUndefined(); // internal tag
    expect(tag('Operator_Note').plcKey).toBeUndefined();
    expect(tag('Old_Valve_Cmd')).toMatchObject({ connection: 'HMI_Connection_1', plcTag: 'Valve_Cmd' });
    expect(tag('Old_Valve_Cmd').plcKey).toBeUndefined();
  });

  it('reports the unresolved PLC tag once per device, and nothing else', () => {
    const hmiDiags = model.diagnostics.filter((d) => d.code.startsWith('hmi'));
    expect(hmiDiags).toEqual([
      { severity: 'warning', code: 'hmi-unresolved-tag', message: expect.stringContaining('1 HMI tag(s)') },
    ]);
    expect(hmiDiags[0]!.message).toContain('Old_Valve_Cmd (Valve_Cmd)');
  });

  it('changes the export hash when a screen item moves, not when IDs or timestamps change', () => {
    const base = exportHash(model);
    const rewrite = (from: RegExp, to: string): InputFile[] =>
      files.map((f) => (f.path === 'HMI_1/Screens/Start.xml' ? { ...f, data: enc.encode(dec.decode(f.data).replace(from, to)) } : f));
    expect(exportHash(parseExport(rewrite(/<Left>420<\/Left>/, '<Left>421</Left>')))).not.toBe(base);
    expect(exportHash(parseExport(rewrite(/ID="(\w+)"/g, 'ID="X$1"')))).toBe(base);
    expect(exportHash(parseExport(rewrite(/<Created>[^<]*<\/Created>/, '<Created>2027-01-01T00:00:00Z</Created>')))).toBe(base);
  });

  it('an export without the HMI folder has no hmi field', () => {
    const plcOnly = parseExport(files.filter((f) => !f.path.startsWith('HMI_1/')));
    expect(plcOnly.hmi).toBeUndefined();
  });
});

const screenXml = (items: string, root = 'Hmi.Screen.Screen') => `<?xml version="1.0" encoding="utf-8"?>
<Document>
  <Engineering version="V20" />
  <${root} ID="0">
    <AttributeList><Name>S1</Name><Number>4</Number><Width>1024</Width><Height>600</Height><Wobble>1</Wobble></AttributeList>
    <ObjectList>
      <Hmi.Screen.ScreenLayer ID="1" CompositionName="Layers">
        <AttributeList><Index>2</Index></AttributeList>
        <ObjectList>${items}</ObjectList>
      </Hmi.Screen.ScreenLayer>
    </ObjectList>
  </${root}>
</Document>`;

const file = (path: string, text: string): InputFile => ({ path, data: enc.encode(text) });

describe('HMI: tolerant parsing of unknown shapes', () => {
  it('turns unknown item types into "other" and reports unknown types and attributes once each, with counts', () => {
    const items = `
      <Hmi.Screen.SuperWidget ID="2" CompositionName="ScreenItems">
        <AttributeList><ObjectName>W1</ObjectName><Left>5</Left><Top>6</Top><Width>7</Width><Height>8</Height><Sparkle>yes</Sparkle></AttributeList>
        <ObjectList>
          <Hmi.Dynamic.MagicDynamic ID="3" CompositionName="Magic">
            <LinkList><Tag TargetID="@OpenLink"><Name>T1</Name></Tag></LinkList>
          </Hmi.Dynamic.MagicDynamic>
        </ObjectList>
      </Hmi.Screen.SuperWidget>
      <Hmi.Screen.SuperWidget ID="4" CompositionName="ScreenItems">
        <AttributeList><Left>1</Left><Top>1</Top><Width>1</Width><Height>1</Height><Sparkle>no</Sparkle></AttributeList>
      </Hmi.Screen.SuperWidget>
      <Hmi.Screen.Group ID="5" CompositionName="ScreenItems">
        <AttributeList><ObjectName>G</ObjectName></AttributeList>
        <ObjectList>
          <Hmi.Screen.Rectangle ID="6" CompositionName="ScreenItems">
            <AttributeList><ObjectName>W1</ObjectName><Left>10</Left><Top>20</Top><Width>30</Width><Height>40</Height><BackColor>#FF8000</BackColor></AttributeList>
          </Hmi.Screen.Rectangle>
        </ObjectList>
      </Hmi.Screen.Group>`;
    const m = parseExport([file('Panel_2/Screens/S1.xml', screenXml(items))]);
    const s = m.hmi![0]!.screens[0]!;
    expect(m.hmi![0]!.name).toBe('Panel_2');
    expect(s).toMatchObject({ name: 'S1', number: 4, width: 1024, height: 600 });
    expect(s.items.map((i) => `${i.id}:${i.kind}:${i.layer}`)).toEqual(['W1:other:2', 'SuperWidget_2:other:2', 'W1~2:rectangle:2']);
    expect(s.items[0]!.tags).toEqual([{ tag: 'T1', role: 'value' }]);
    expect(s.items[2]).toMatchObject({ left: 10, top: 20, backColor: '#ff8000' });

    const infos = m.diagnostics.filter((d) => d.code.startsWith('hmi-unknown'));
    expect(infos.every((d) => d.severity === 'info')).toBe(true);
    expect(infos.map((d) => d.message)).toEqual([
      'Panel_2: element type Hmi.Dynamic.MagicDynamic not understood (1x); shown as "other" or ignored',
      'Panel_2: element type Hmi.Screen.SuperWidget not understood (2x); shown as "other" or ignored',
      'Panel_2: Hmi.Screen.Screen attributes not read: Wobble (1)',
      'Panel_2: Hmi.Screen.SuperWidget attributes not read: Sparkle (2)',
    ]);
    expect(m.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('detects HMI files by root element and by path segment', () => {
    expect(detectHmiFile('HMI_1/Screens/Main/Overview.xml', screenXml(''))).toMatchObject({ kind: 'screen', device: 'HMI_1', folder: 'Main' });
    expect(detectHmiFile('Line/HMI_1/Templates/T.xml', screenXml('', 'Hmi.Screen.ScreenTemplate'))).toMatchObject({ kind: 'template', device: 'HMI_1' });
    expect(detectHmiFile('HMI_1/Connections/c.xml', '<Document><Hmi.Communication.Thing/></Document>')).toMatchObject({ kind: 'connection', device: 'HMI_1' });
    expect(detectHmiFile('HMI_1/Text lists/Modes.xml', '<Document><Hmi.TextGraphicList.TextList/></Document>')).toMatchObject({ kind: 'text-list' });
    expect(detectHmiFile('HMI_1/Other/x.xml', '<Document><Hmi.Something.New/></Document>')).toMatchObject({ kind: 'other', device: 'HMI_1' });
    expect(detectHmiFile('PLC_1/Program blocks/Main.xml', '<Document><SW.Blocks.OB/></Document>')).toBeUndefined();
    expect(detectHmiFile('HMI_1/Screens/readme.txt', screenXml(''))).toBeUndefined();
  });

  it('resolves PLC operands like the cross-reference does', () => {
    const plc = parseExport(loadFixtureFolder().filter((f) => f.path.startsWith('PLC_1/')));
    const key = (plcTag: string | undefined, address?: string) => resolvePlcKey(plc, { connection: 'C', plcTag, address });
    expect(key('"Motor_Run"')).toBe('tag:Motor_Run');
    expect(key('motor_run')).toBe('tag:Motor_Run');
    expect(key('"Plant_Data"."Conveyor".Running')).toBe('db:Plant_Data.Conveyor.Running');
    expect(key('"Plant_Data".Limits[2].Max_Level')).toBe('db:Plant_Data.Limits.Max_Level'); // indices stripped
    expect(key('DB1.Pump_Speed')).toBe('db:Plant_Data.Pump_Speed');
    expect(key('%Q0.0')).toBe('tag:Motor_Run');
    expect(key(undefined, 'Q0.0')).toBe('tag:Motor_Run');
    expect(key(undefined, '%MW200')).toBeUndefined();
    expect(key('"Nope".X')).toBeUndefined();
    expect(resolvePlcKey(plc, { plcTag: 'Motor_Run' })).toBeUndefined(); // no connection = internal
  });

  it('converts colors', () => {
    expect(hmiColor('182, 182, 182')).toBe('#b6b6b6');
    expect(hmiColor('#00FF7F')).toBe('#00ff7f');
    expect(hmiColor('255, 1, 2, 3')).toBe('#010203');
    expect(hmiColor('Transparent')).toBeUndefined();
  });
});

describe('HMI: TIA V1x Comfort event format (Hmi.Event.Event > FunctionListEntry > parameter <Value> link)', () => {
  const fn = (name: string, params: string) => `
              <Hmi.Event.Event ID="3" CompositionName="Events">
                <AttributeList><Name>Click</Name></AttributeList>
                <ObjectList>
                  <Hmi.Event.FunctionListEventHandler ID="4" CompositionName="EventHandler">
                    <ObjectList>
                      <Hmi.Event.FunctionListEntry ID="5" CompositionName="FunctionListEntries">
                        <AttributeList><Name>${name}</Name><Type>SystemFunction</Type></AttributeList>
                        <ObjectList>${params}</ObjectList>
                      </Hmi.Event.FunctionListEntry>
                    </ObjectList>
                  </Hmi.Event.FunctionListEventHandler>
                </ObjectList>
              </Hmi.Event.Event>`;
  const param = (name: string, link: string) => `
                          <Hmi.Event.FunctionListEntryParameter ID="6" CompositionName="Parameters">
                            <AttributeList><Name>${name}</Name></AttributeList>
                            <LinkList><Value TargetID="@OpenLink"><Name>${link}</Name></Value></LinkList>
                          </Hmi.Event.FunctionListEntryParameter>`;
  const button = (id: string, events: string) => `
          <Hmi.Screen.Button ID="${id}" CompositionName="ScreenItems">
            <AttributeList><Height>32</Height><Left>16</Left><ObjectName>${id}</ObjectName><Top>440</Top><Width>140</Width></AttributeList>
            <ObjectList>${events}</ObjectList>
          </Hmi.Screen.Button>`;
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<Document>
  <Engineering version="V17" />
  <Hmi.Screen.Screen ID="0">
    <AttributeList><Height>480</Height><Name>Home</Name><Number>1</Number><Width>800</Width></AttributeList>
    <ObjectList>
      <Hmi.Screen.ScreenLayer ID="1" CompositionName="Layers">
        <AttributeList><Index>0</Index><Name>Layer_0</Name></AttributeList>
        <ObjectList>${button('To_Overview', fn('ActivateScreen', param('Screen name', 'Graphic Overview')))}${button('Reset', fn('SetBit', param('Tag', 'RESET')))}
        </ObjectList>
      </Hmi.Screen.ScreenLayer>
    </ObjectList>
  </Hmi.Screen.Screen>
</Document>`;
  const model = parseExport([{ path: 'HMI_9/Screens/Home.xml', data: Buffer.from(xml) }]);
  const items = model.hmi?.[0]?.screens[0]?.items ?? [];

  it('reads ActivateScreen targets from the parameter link', () => {
    expect(items.find((i) => i.id === 'To_Overview')).toMatchObject({ navigateTo: 'Graphic Overview', tags: [] });
  });

  it('reads tag arguments of other functions with the event name', () => {
    const reset = items.find((i) => i.id === 'Reset')!;
    expect(reset.navigateTo).toBeUndefined();
    expect(reset.tags).toEqual([{ tag: 'RESET', role: 'event', event: 'Click', action: 'SetBit' }]);
  });
});
