/**
 * HMI pictures (v0.8): graphic views, graphic I/O fields with graphic lists, and the export helper's Graphics folder.
 * The item and list XML follow a real TIA Portal V20 Comfort export; the pictures are generated here.
 */
import { describe, expect, it } from 'vitest';
import { exportHash, hmiGraphicData, parseExport, sniffImage } from '../../src/index.js';
import type { InputFile } from '../../src/types.js';

const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const png = (w: number, h: number, salt = 0) => {
  const b = Buffer.from(PNG_1x1);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return Buffer.concat([b, Buffer.from([salt])]);
};
/** EMF header record: type 1, bounds, ' EMF' signature at 40. */
const emf = () => {
  const b = Buffer.alloc(88);
  b.writeUInt32LE(1, 0);
  b.writeUInt32LE(88, 4);
  b.writeInt32LE(0, 8);
  b.writeInt32LE(0, 12);
  b.writeInt32LE(99, 16);
  b.writeInt32LE(49, 20);
  b.write(' EMF', 40, 'latin1');
  return b;
};
const gif = Buffer.from('474946383961100020000000000000', 'hex');
const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0001108002a0040030122000211010311', 'hex');
const svg = Buffer.from('<?xml version="1.0"?>\n<!-- logo -->\n<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>');

const screen = `<?xml version="1.0" encoding="utf-8"?>
<Document>
  <Engineering version="V20" />
  <Hmi.Screen.Screen ID="0">
    <AttributeList><Height>480</Height><Name>Overview</Name><Number>1</Number><Width>800</Width></AttributeList>
    <ObjectList>
      <Hmi.Screen.ScreenLayer ID="1" CompositionName="Layers">
        <AttributeList><Index>0</Index></AttributeList>
        <ObjectList>
          <Hmi.Screen.GraphicView ID="2" CompositionName="ScreenItems">
            <AttributeList><AutoSizing>StretchPicture</AutoSizing><Height>100</Height><Left>10</Left><ObjectName>Logo view</ObjectName><Top>10</Top><Width>200</Width></AttributeList>
            <LinkList><Picture TargetID="@OpenLink"><Name>Plant.Logo: main</Name></Picture></LinkList>
          </Hmi.Screen.GraphicView>
          <Hmi.Screen.GraphicView ID="3" CompositionName="ScreenItems">
            <AttributeList><AutoSizing>None</AutoSizing><Height>50</Height><Left>10</Left><ObjectName>Gone view</ObjectName><Top>120</Top><Width>50</Width></AttributeList>
            <LinkList><Picture TargetID="@OpenLink"><Name>Not_Exported</Name></Picture></LinkList>
          </Hmi.Screen.GraphicView>
          <Hmi.Screen.GraphicIOField ID="4" CompositionName="ScreenItems">
            <AttributeList><AutoSizing>StretchPicture</AutoSizing><Height>24</Height><Left>300</Left><Mode>Output</Mode><ObjectName>Pump lamp</ObjectName><Top>160</Top><Width>24</Width></AttributeList>
            <LinkList><PictureList TargetID="@OpenLink"><Name>Lamps</Name></PictureList></LinkList>
            <ObjectList>
              <Hmi.Screen.Property ID="5" CompositionName="Properties">
                <AttributeList><Name>ProcessValue</Name></AttributeList>
                <ObjectList>
                  <Hmi.Dynamic.TagConnectionDynamic ID="6" CompositionName="Dynamic">
                    <LinkList><Tag TargetID="@OpenLink"><Name>Pump status</Name></Tag></LinkList>
                  </Hmi.Dynamic.TagConnectionDynamic>
                </ObjectList>
              </Hmi.Screen.Property>
            </ObjectList>
          </Hmi.Screen.GraphicIOField>
        </ObjectList>
      </Hmi.Screen.ScreenLayer>
    </ObjectList>
  </Hmi.Screen.Screen>
</Document>`;

const entry = (id: number, from: number, picture: string, isDefault = false) => `
      <Hmi.TextGraphicList.GraphicListEntry ID="${id}" CompositionName="Entries">
        <AttributeList><DefaultEntry>${isDefault}</DefaultEntry><EntryType>SingleValue</EntryType><From>${from}</From><To>${from}</To></AttributeList>
        <LinkList><Picture TargetID="@OpenLink"><Name>${picture}</Name></Picture></LinkList>
      </Hmi.TextGraphicList.GraphicListEntry>`;
const list = `<?xml version="1.0" encoding="utf-8"?>
<Document>
  <Engineering version="V20" />
  <Hmi.TextGraphicList.GraphicList ID="0">
    <AttributeList><ListRange>Decimal</ListRange><Mode>Simple</Mode><Name>Lamps</Name></AttributeList>
    <ObjectList>${entry(1, 0, 'Lamp_Off')}${entry(2, 1, 'Lamp_On')}${entry(3, 99, 'Lamp_Off', true)}
    </ObjectList>
  </Hmi.TextGraphicList.GraphicList>
</Document>`;

function upload(root = '', logo = png(200, 100)): InputFile[] {
  return [
    { path: `${root}HMI_1/Screens/Overview.xml`, data: Buffer.from(screen) },
    { path: `${root}HMI_1/Graphic lists/Lamps.xml`, data: Buffer.from(list) },
    // the helper writes safe file names and maps them in graphics.json
    { path: `${root}HMI_1/Graphics/Plant.Logo_ main.png`, data: logo },
    { path: `${root}HMI_1/Graphics/graphics.json`, data: Buffer.from(JSON.stringify({ graphics: [{ name: 'Plant.Logo: main', file: 'Plant.Logo_ main.png' }] })) },
    // a metafile with its PNG rendering: the PNG wins
    { path: `${root}HMI_1/Graphics/Lamp_On.emf`, data: emf() },
    { path: `${root}HMI_1/Graphics/Lamp_On.png`, data: png(24, 24, 1) },
    // language variants dropped in by hand: en-US wins
    { path: `${root}HMI_1/Graphics/Lamp_Off_de-DE.png`, data: png(24, 24, 2) },
    { path: `${root}HMI_1/Graphics/Lamp_Off.en-US.png`, data: png(24, 24, 3) },
    { path: `${root}HMI_1/Graphics/notes.png`, data: Buffer.from('not a picture') },
  ];
}

describe('sniffImage', () => {
  it('knows the picture types by their bytes, with sizes', () => {
    expect(sniffImage(png(200, 100))).toEqual({ mime: 'image/png', width: 200, height: 100 });
    expect(sniffImage(gif)).toEqual({ mime: 'image/gif', width: 16, height: 32 });
    expect(sniffImage(jpeg)).toEqual({ mime: 'image/jpeg', width: 64, height: 42 });
    expect(sniffImage(svg)).toEqual({ mime: 'image/svg+xml', width: 40, height: 20 });
    expect(sniffImage(emf())).toEqual({ mime: 'image/emf', width: 100, height: 50 });
    expect(sniffImage(Buffer.from('<html><script>'))).toBeUndefined();
    expect(sniffImage(Buffer.from('%PDF-1.7'))).toBeUndefined();
  });
});

describe('HMI pictures in the export', () => {
  const files = upload();
  const model = parseExport(files);
  const d = model.hmi![0]!;
  const item = (id: string) => d.screens[0]!.items.find((i) => i.id === id)!;

  it('links graphic views to their picture and graphic I/O fields to their list', () => {
    expect(item('Logo view')).toMatchObject({ kind: 'graphic-view', picture: 'Plant.Logo: main', pictureFit: 'stretch' });
    expect(item('Gone view')).toMatchObject({ picture: 'Not_Exported', pictureFit: 'contain' });
    expect(item('Pump lamp')).toMatchObject({ kind: 'graphic-io', pictureList: 'Lamps', tags: [{ tag: 'Pump status', role: 'value' }] });
    expect(item('Pump lamp').picture).toBeUndefined();
  });

  it('reads graphic lists', () => {
    expect(d.graphicLists).toEqual([
      {
        name: 'Lamps',
        listRange: 'decimal',
        entries: [
          { from: 0, to: 0, picture: 'Lamp_Off' },
          { from: 1, to: 1, picture: 'Lamp_On' },
          { from: 99, to: 99, isDefault: true, picture: 'Lamp_Off' },
        ],
      },
    ]);
  });

  it('takes one picture per name: index names, displayable before metafiles, en-US before other languages', () => {
    expect(d.graphics!.map((g) => [g.name, g.mime, g.path.split('/').pop(), g.width, g.height])).toEqual([
      ['Lamp_Off', 'image/png', 'Lamp_Off.en-US.png', 24, 24],
      ['Lamp_On', 'image/png', 'Lamp_On.png', 24, 24],
      ['Plant.Logo: main', 'image/png', 'Plant.Logo_ main.png', 200, 100],
    ]);
  });

  it('reports pictures used but not exported, and files that are no pictures', () => {
    const codes = model.diagnostics.map((x) => `${x.code}: ${x.message}`);
    expect(codes.some((c) => c.startsWith('hmi-graphic-missing') && c.includes('1 picture(s)') && c.includes('Not_Exported'))).toBe(true);
    expect(model.diagnostics.find((x) => x.code === 'hmi-graphic-skipped')?.file).toBe('HMI_1/Graphics/notes.png');
    expect(model.diagnostics.some((x) => x.code === 'unsupported-file' && /Graphics/.test(x.file ?? ''))).toBe(false);
    expect(model.source.files.filter((f) => f.path.includes('/Graphics/'))).toHaveLength(7);
  });

  it('hands out the bytes of the chosen pictures for storage', () => {
    const data = hmiGraphicData(files, model);
    expect(data.map((g) => g.name)).toEqual(['Lamp_Off', 'Lamp_On', 'Plant.Logo: main']);
    expect(Buffer.from(data[2]!.data).equals(png(200, 100))).toBe(true);
  });

  it('version identity: picture content counts, where the export sat does not', () => {
    const base = exportHash(model);
    expect(exportHash(parseExport(upload('export/')))).toBe(base);
    expect(exportHash(parseExport(upload('', png(201, 100))))).not.toBe(base);
  });

  it('without a Graphics folder nothing changes for the device', () => {
    const m = parseExport(upload().filter((f) => !f.path.includes('/Graphics/')));
    expect(m.hmi![0]!.graphics).toBeUndefined();
    expect(m.diagnostics.find((x) => x.code === 'hmi-graphic-missing')?.message).toMatch(/4 picture\(s\)/);
  });
});
