import { describe, expect, it } from 'vitest';
import type { HmiItem, HmiScreenView } from '@technician/api-contract';
import {
  applyHmiFormat,
  barFill,
  eventText,
  findPlaced,
  fitScale,
  groupScreens,
  hmiHref,
  isOperable,
  itemParam,
  nativeSize,
  placeItems,
  plcText,
  rendererOf,
  usageTarget,
  shownValue,
  visibilityOf,
  xrefHref,
  zoomStep,
  MAX_ZOOM,
  MIN_ZOOM,
} from './hmi/hmiUtil';
import { format } from './i18n';
import { sv } from './i18n/sv';
import { en } from './i18n/en';
import type { LiveCell } from './online/liveValues';
import { DEMO_HMI, createHmi } from './api/mock/hmi';
import { ApiRequestError, type Api } from './api/client';

const it0 = (over: Partial<HmiItem> = {}): HmiItem => ({ id: 'i', kind: 'io-field', type: 'Hmi.Screen.IOField', name: 'I', left: 0, top: 0, width: 10, height: 10, tags: [], ...over });
const cell = (key: string, value: LiveCell['value'], quality = 'Good'): LiveCell => ({ key, value, quality, ageMs: 0, receivedAt: 0 });
const tags: HmiScreenView['tags'] = {
  Speed: { name: 'Speed', connection: 'C', plcTag: 'Speed_Percent', address: '%MD40', plcKey: 'tag:Speed_Percent' },
  Run: { name: 'Run', connection: 'C', plcTag: 'Motor1_Run', plcKey: 'tag:Motor1_Run' },
  Internal: { name: 'Internal' },
  Lost: { name: 'Lost', connection: 'C', plcTag: '"Tank_DB".Level' },
};
const t = (key: string, vars?: Record<string, string | number>) => format((sv as Record<string, string>)[key] ?? key, vars);

describe('HMI output formats', () => {
  it('decimal patterns', () => {
    expect(applyHmiFormat(45.123, 's999.9')).toBe('45.1');
    expect(applyHmiFormat(-45.16, 's999.9')).toBe('-45.2');
    expect(applyHmiFormat(1450.6, 's99')).toBe('1451');
    expect(applyHmiFormat(12, '999.99')).toBe('12.00');
    expect(applyHmiFormat(7, '0999')).toBe('0007');
    expect(applyHmiFormat(-0.01, 's9.9')).toBe('0.0');
    expect(applyHmiFormat(3.25, 's9,99')).toBe('3.25');
  });
  it('hex and binary patterns', () => {
    expect(applyHmiFormat(255, 'FFFF')).toBe('00FF');
    expect(applyHmiFormat(5, '11111111')).toBe('00000101');
    expect(applyHmiFormat(5, '1111 1111')).toBe('00000101');
  });
  it('booleans, strings, null and unknown formats', () => {
    expect(applyHmiFormat(true, 's99')).toBe('1');
    expect(applyHmiFormat(false)).toBe('0');
    expect(applyHmiFormat('Auto', 's99')).toBe('Auto');
    expect(applyHmiFormat(null, 's99')).toBe('–');
    expect(applyHmiFormat(12.5, 'dd.MM.yyyy')).toBe('12.5');
    expect(applyHmiFormat(42)).toBe('42');
    expect(applyHmiFormat(1.23456, '')).toBe('1.235');
  });
});

describe('kind -> renderer', () => {
  it('maps every kind', () => {
    expect(rendererOf('text')).toBe('text');
    expect(rendererOf('io-field')).toBe('value');
    expect(rendererOf('symbolic-io')).toBe('value');
    expect(rendererOf('button')).toBe('button');
    expect(rendererOf('switch')).toBe('button');
    expect(rendererOf('bar')).toBe('bar');
    expect(rendererOf('gauge')).toBe('bar');
    expect(rendererOf('rectangle')).toBe('shape');
    expect(rendererOf('circle')).toBe('shape');
    expect(rendererOf('ellipse')).toBe('shape');
    expect(rendererOf('line')).toBe('line');
    for (const k of ['graphic-view', 'graphic-io', 'faceplate', 'alarm-view', 'trend-view', 'polyline', 'other'] as const) expect(rendererOf(k)).toBe('placeholder');
  });
  it('operable items: buttons, switches, input fields, anything with events', () => {
    expect(isOperable(it0({ kind: 'button' }))).toBe(true);
    expect(isOperable(it0({ mode: 'input' }))).toBe(true);
    expect(isOperable(it0({ mode: 'output' }))).toBe(false);
    expect(isOperable(it0({ kind: 'rectangle', tags: [{ tag: 'Run', role: 'event', event: 'Click', action: 'SetBit' }] }))).toBe(true);
  });
  it('every kind has a label in both languages', () => {
    for (const k of ['io-field', 'symbolic-io', 'text', 'button', 'switch', 'bar', 'gauge', 'graphic-view', 'graphic-io', 'rectangle', 'circle', 'ellipse', 'line', 'polyline', 'alarm-view', 'trend-view', 'faceplate', 'other']) {
      expect(sv).toHaveProperty(`hmi.kind.${k}`);
      expect(en).toHaveProperty(`hmi.kind.${k}`);
    }
  });
});

describe('values and visibility', () => {
  const field = it0({ format: 's999.9', unit: 'rpm', tags: [{ tag: 'Speed', role: 'value' }] });
  const cells = new Map([['tag:Speed_Percent', cell('tag:Speed_Percent', 1450.04)]]);
  it('offline shows the HMI tag name', () => {
    expect(shownValue(field, tags, false, () => undefined)).toEqual({ state: 'offline', text: 'Speed' });
  });
  it('online formats the value with unit; stale is flagged', () => {
    expect(shownValue(field, tags, true, (k) => cells.get(k))).toMatchObject({ state: 'ok', text: '1450.0', value: '1450.0 rpm' });
    expect(shownValue(field, tags, true, (k) => cells.get(k), () => true).state).toBe('stale');
  });
  it('bad quality, internal / unresolved tags and waiting', () => {
    expect(shownValue(field, tags, true, () => cell('x', 1, 'Bad_NotMapped'))).toMatchObject({ state: 'bad', text: '–', quality: 'Bad_NotMapped' });
    expect(shownValue(it0({ tags: [{ tag: 'Internal', role: 'value' }] }), tags, true, () => undefined)).toMatchObject({ state: 'unmapped', text: '–' });
    expect(shownValue(it0({ tags: [{ tag: 'Lost', role: 'value' }] }), tags, true, () => undefined).state).toBe('unmapped');
    expect(shownValue(field, tags, true, () => undefined).state).toBe('wait');
  });
  it('visibility: hidden at FALSE / 0, unknown offline or without a good value', () => {
    const v = it0({ kind: 'text', tags: [{ tag: 'Run', role: 'visibility' }] });
    expect(visibilityOf(it0(), tags, true, () => undefined)).toBe('visible');
    expect(visibilityOf(v, tags, false, () => cell('k', false))).toBe('unknown');
    expect(visibilityOf(v, tags, true, () => cell('k', false))).toBe('hidden');
    expect(visibilityOf(v, tags, true, () => cell('k', 0))).toBe('hidden');
    expect(visibilityOf(v, tags, true, () => cell('k', true))).toBe('visible');
    expect(visibilityOf(v, tags, true, () => cell('k', 3))).toBe('visible');
    expect(visibilityOf(v, tags, true, () => cell('k', false, 'Bad_X'))).toBe('unknown');
    expect(visibilityOf(it0({ tags: [{ tag: 'Internal', role: 'visibility' }] }), tags, true, () => undefined)).toBe('unknown');
  });
  it('bar fill only with limits', () => {
    expect(barFill(50)).toBeUndefined();
    expect(barFill(50, 0, 200)).toBe(0.25);
    expect(barFill(500, 0, 200)).toBe(1);
    expect(barFill(5, 10, 10)).toBeUndefined();
  });
  it('event text and PLC text', () => {
    expect(eventText(t as never, { event: 'Click', action: 'SetBit', tag: 'Start_PB' })).toBe('Klick: SetBit Start_PB');
    expect(eventText(t as never, { event: 'Wiggle', action: 'SetValue', tag: 'X' })).toBe('Wiggle: SetValue X');
    expect(plcText(tags.Speed)).toBe('Speed_Percent (%MD40)');
    expect(plcText({ address: '%MW10' })).toBe('%MW10');
    expect(plcText(undefined)).toBe('');
  });
});

describe('layers, layout and scaling', () => {
  const view = {
    device: { name: 'HMI_1', width: 800, height: 480 },
    template: { name: 'T', width: 800, height: 480, items: [it0({ id: 'hdr', top: 0, layer: 0 }), it0({ id: 'a', top: 0, left: 5, layer: 1 })] },
    screen: { name: 'S', width: 800, height: 480, template: 'T', items: [it0({ id: 'top', top: 0, left: 50, layer: 2 }), it0({ id: 'a', top: 100, layer: 0 }), it0({ id: 'bg', top: 0, left: 0, layer: 0 })] },
  } as Pick<HmiScreenView, 'device' | 'template' | 'screen'>;
  it('template underneath, layers ascending, reading order for the DOM', () => {
    const p = placeItems(view);
    const z = Object.fromEntries(p.map((x) => [`${x.source}:${x.item.id}`, x.z]));
    expect(z['template:hdr']).toBeLessThan(z['template:a']!);
    expect(z['template:a']).toBeLessThan(z['screen:bg']!);
    expect(z['screen:bg']).toBeLessThan(z['screen:top']!);
    expect(p.map((x) => x.item.id)).toEqual(['hdr', 'bg', 'a', 'top', 'a']);
  });
  it('item URL values resolve screen first, template with prefix', () => {
    const p = placeItems(view);
    expect(findPlaced(p, 'a')?.source).toBe('screen');
    expect(findPlaced(p, 'template:a')?.source).toBe('template');
    expect(findPlaced(p, 'hdr')?.source).toBe('template');
    expect(findPlaced(p, 'nope')).toBeUndefined();
    expect(itemParam(findPlaced(p, 'template:a')!)).toBe('template:a');
  });
  it('native size and fit scale', () => {
    expect(nativeSize(view)).toEqual({ width: 800, height: 480 });
    expect(fitScale(400, 800)).toBe(0.5);
    expect(fitScale(1200, 800)).toBe(1.5);
    expect(fitScale(4000, 800)).toBe(2);
    expect(fitScale(10, 800)).toBe(MIN_ZOOM);
    expect(fitScale(0, 800)).toBe(1);
    expect(zoomStep(1, 1)).toBe(1.25);
    expect(zoomStep(1, -1)).toBe(0.8);
    expect(zoomStep(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
  });
  it('screens grouped by folder, sorted by number', () => {
    const g = groupScreens([
      { name: 'B', folder: 'Process', number: 3, itemCount: 0 },
      { name: 'Start', number: 1, itemCount: 0 },
      { name: 'A', folder: 'Process', number: 2, itemCount: 0 },
      { name: 'Z', itemCount: 0 },
    ]);
    expect(g.map((x) => x.folder)).toEqual(['', 'Process']);
    expect(g[0]!.screens.map((s) => s.name)).toEqual(['Start', 'Z']);
    expect(g[1]!.screens.map((s) => s.name)).toEqual(['A', 'B']);
  });
});

describe('usage links', () => {
  it('viewer and xref links', () => {
    expect(hmiHref('m1', 'm1-v2', { device: 'HMI_1', screen: 'Start', item: 'Btn Start' })).toBe('/machines/m1/versions/m1-v2/hmi?device=HMI_1&screen=Start&item=Btn+Start');
    expect(hmiHref('m1', 'v')).toBe('/machines/m1/versions/v/hmi');
    expect(xrefHref('m1', 'v', 'db:Motor1_DB.State')).toBe('/machines/m1/versions/v/blocks?xref=db%3AMotor1_DB.State');
  });
  it('the mock reports usages that resolve in the viewer', async () => {
    const hmi = createHmi({
      needUser: () => ({ id: 'u', username: 'u', displayName: 'U', role: 'admin', locale: 'sv' }),
      delay: async () => undefined,
      notFound: (w) => new ApiRequestError(404, 'not-found', w),
      hasHmi: (v) => v === 'v2',
    }).api as Pick<Api, 'hmiDevices' | 'hmiScreen' | 'hmiUsage'>;
    expect(await hmi.hmiDevices('v1')).toEqual([]);
    const [dev] = await hmi.hmiDevices('v2');
    expect(dev).toMatchObject({ name: 'HMI_1', width: 800, height: 480, unresolvedTagCount: 1 });
    expect(groupScreens(dev!.screens).flatMap((g) => g.screens.map((x) => x.name))).toEqual(['Start', 'Pump', 'Alarms']);
    const usage = await hmi.hmiUsage('v2', 'tag:Start_PB');
    expect(usage.map((u) => `${u.screen}/${u.itemId}/${u.event}/${u.action}`)).toEqual(['Start/Btn_Start/Press/SetBit', 'Start/Btn_Start/Release/ResetBit']);
    for (const u of [...usage, ...(await hmi.hmiUsage('v2', 'tag:Fault_Ack'))]) {
      const view = await hmi.hmiScreen('v2', u.device, u.screen);
      expect(findPlaced(placeItems(view), u.itemId)?.item.name).toBe(u.itemName);
    }
    // A template usage opens the start screen with the template item selected.
    const tu = { device: 'HMI_1', screen: 'Template_1', itemId: 'Nav_Pump' };
    const target = usageTarget(tu, [dev!]);
    expect(target).toEqual({ device: 'HMI_1', screen: 'Start', item: 'template:Nav_Pump' });
    const startView = await hmi.hmiScreen('v2', 'HMI_1', target.screen!);
    expect(findPlaced(placeItems(startView), target.item)?.source).toBe('template');
    expect(usageTarget({ device: 'HMI_1', screen: 'Pump', itemId: 'x' }, [dev!])).toEqual({ device: 'HMI_1', screen: 'Pump', item: 'x' });
    expect(usageTarget({ device: 'HMI_1', screen: 'Pump', itemId: 'x' }, undefined).screen).toBe('Pump');
    const start = await hmi.hmiScreen('v2', 'HMI_1', 'Start');
    expect(start.template?.name).toBe('Template_1');
    expect(start.liveKeys).toContain('tag:Speed_Percent');
    expect(start.liveKeys.every((k) => DEMO_HMI.tags.some((tg) => tg.plcKey === k))).toBe(true);
  });
});

describe('hmiWrites', () => {
  it('counts button events that change the value, not displays or screen changes', async () => {
    const { hmiWrites } = await import('./hmi/hmiUtil');
    const u = [
      { role: 'event', action: 'SetBit' },
      { role: 'event', action: 'resetbit' },
      { role: 'event', action: 'ActivateScreen' },
      { role: 'value' },
      { role: 'visibility' },
      { role: 'event' },
    ];
    expect(hmiWrites(u)).toHaveLength(2);
    expect(hmiWrites(undefined)).toEqual([]);
  });
});

describe('HMI pictures (v0.8): graphic lists and shown picture', async () => {
  const { graphicListEntry, shownPicture } = await import('./hmi/hmiUtil');
  const list = {
    name: 'Lamps',
    listRange: 'decimal' as const,
    entries: [
      { from: 0, to: 0, picture: 'Off' },
      { from: 1, to: 1, picture: 'On' },
      { from: 2, to: 5, picture: 'Fault' },
      { isDefault: true, picture: 'Unknown' },
    ],
  };

  it('picks the entry by value range, else the default entry', () => {
    expect(graphicListEntry(list, 0)?.picture).toBe('Off');
    expect(graphicListEntry(list, true)?.picture).toBe('On');
    expect(graphicListEntry(list, 4)?.picture).toBe('Fault');
    expect(graphicListEntry(list, 9)?.picture).toBe('Unknown');
    expect(graphicListEntry(list, 'x')?.picture).toBe('Unknown');
    expect(graphicListEntry({ ...list, listRange: 'binary', entries: [{ from: 0, picture: 'Off' }, { from: 1, picture: 'On' }] }, 7)?.picture).toBe('On');
    const bits = { name: 'B', listRange: 'bit' as const, entries: [{ from: 0, picture: 'b0' }, { from: 3, picture: 'b3' }] };
    expect(graphicListEntry(bits, 0b1000)?.picture).toBe('b3');
    expect(graphicListEntry(bits, 0b1001)?.picture).toBe('b0');
    expect(graphicListEntry(bits, 0)).toBeUndefined();
  });

  const view: Pick<HmiScreenView, 'tags' | 'pictures' | 'graphicLists'> = {
    tags: { Status: { name: 'Status', plcKey: 'db:Pump.Status' } },
    pictures: { On: { url: '/on.png' }, Off: { url: '/off.png' }, Unknown: { missing: true }, Logo: { url: '/logo.png' } },
    graphicLists: { Lamps: list },
  };
  const lamp = { pictureList: 'Lamps', tags: [{ tag: 'Status', role: 'value' as const }] };
  const cell = (value: number, quality = 'Good') => ({ value, quality, sourceTime: '', ageMs: 0, receivedAt: 0 }) as never;

  it('graphic view: its own picture; graphic I/O field: the picture for the live value', () => {
    expect(shownPicture({ picture: 'Logo', tags: [] }, view, false, () => undefined)).toEqual({ name: 'Logo', picture: { url: '/logo.png' } });
    expect(shownPicture({ tags: [] }, view, true, () => undefined)).toBeUndefined();
    expect(shownPicture(lamp, view, true, (k) => (k === 'db:Pump.Status' ? cell(1) : undefined))?.picture).toEqual({ url: '/on.png' });
    // offline or bad value: the resting picture (default entry), here missing from the export
    expect(shownPicture(lamp, view, false, () => undefined)).toEqual({ name: 'Unknown', picture: { missing: true } });
    expect(shownPicture(lamp, view, true, () => cell(1, 'Bad_CommunicationError'))?.name).toBe('Unknown');
    expect(shownPicture({ ...lamp, pictureList: 'Nope' }, view, true, () => cell(1))).toEqual({ name: undefined });
  });
});

// ---------------------------------------------------------------- v0.17 panel clock and conditional items

describe('HMI clock and conditional items', () => {
  const base = { id: 'c', name: 'Clock', left: 0, top: 0, width: 100, height: 20, tags: [] } as const;

  it('draws a date/time field as the local clock, older versions included', async () => {
    const { kindOf, isClock, rendererOfItem } = await import('./hmi/hmiUtil');
    const now: HmiItem = { ...base, kind: 'date-time', type: 'Hmi.Screen.DateTimeField', tags: [] };
    const old: HmiItem = { ...base, kind: 'io-field', type: 'Hmi.Screen.DateTimeField', tags: [] };
    const field: HmiItem = { ...base, kind: 'io-field', type: 'Hmi.Screen.IOField', tags: [] };
    const fromPlc: HmiItem = { ...now, tags: [{ tag: 'PLC_Time', role: 'value' }] };
    expect(kindOf(old)).toBe('date-time');
    expect(kindOf(field)).toBe('io-field');
    expect([isClock(now), isClock(old), isClock(field), isClock(fromPlc)]).toEqual([true, true, false, false]);
    expect([rendererOfItem(now), rendererOfItem(old), rendererOfItem(fromPlc)]).toEqual(['clock', 'clock', 'value']);
  });

  it('formats the clock with date and seconds', async () => {
    const { formatPanelClock } = await import('./hmi/hmiUtil');
    const s = formatPanelClock(new Date(2026, 11, 18, 19, 50, 14), 'en-US');
    expect(s).toContain('12/18/2026');
    expect(s).toMatch(/7:50:14\s?PM/);
    expect(formatPanelClock(new Date(2026, 11, 18, 19, 50, 14), 'sv-SE')).toContain('19:50:14');
  });

  it('hides conditional items like the panel unless asked to show them', async () => {
    const { drawModeOf } = await import('./hmi/hmiUtil');
    expect(drawModeOf('visible', false, false)).toBe('normal');
    // offline: fault texts and trip banners stay hidden, as on a panel without PLC values
    expect(drawModeOf('unknown', false, false)).toBe('skip');
    expect(drawModeOf('unknown', false, true)).toBe('conditional');
    // online: hidden by the condition, or drawn normally when the condition cannot be read
    expect(drawModeOf('hidden', true, false)).toBe('skip');
    expect(drawModeOf('hidden', true, true)).toBe('conditional');
    expect(drawModeOf('unknown', true, false)).toBe('normal');
  });
});
