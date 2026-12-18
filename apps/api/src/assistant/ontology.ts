/**
 * A small machine ontology for finding signals by what they mean: classes of devices and signals (a pump is a
 * kind of drive, a light curtain is a safety device), each with Swedish and English labels and the name parts that
 * PLC programmers use for them. "fläkt" or "blower" then finds `Fan_3_Run` although no tag says "fläkt".
 *
 * Classification is by name and comment patterns, so it is a guess about each tag: tools say which pattern
 * matched, and the answer must still cite the tag's own record.
 */
import { stem, words } from './search.js';

export interface OntClass {
  id: string;
  parent?: string;
  label: { en: string; sv: string };
  /** Other words people use, both languages. */
  alt: string[];
  /** Name or comment parts that mark a tag of this class (matched against identifier words). */
  parts: string[];
}

export const CLASSES: OntClass[] = [
  { id: 'Device', label: { en: 'device', sv: 'enhet' }, alt: ['equipment', 'utrustning'], parts: [] },
  { id: 'Drive', parent: 'Device', label: { en: 'drive', sv: 'drivning' }, alt: ['actuator', 'ställdon'], parts: ['drive', 'drv', 'vfd', 'fu', 'inverter', 'frekvensomriktare'] },
  { id: 'Motor', parent: 'Drive', label: { en: 'motor', sv: 'motor' }, alt: ['mtr'], parts: ['motor', 'mtr', 'mot', 'm'] },
  { id: 'Pump', parent: 'Drive', label: { en: 'pump', sv: 'pump' }, alt: ['pumpe'], parts: ['pump', 'pmp', 'p'] },
  { id: 'Fan', parent: 'Drive', label: { en: 'fan', sv: 'fläkt' }, alt: ['blower', 'ventilator', 'ventilation'], parts: ['fan', 'flakt', 'fläkt', 'blower'] },
  { id: 'Conveyor', parent: 'Drive', label: { en: 'conveyor', sv: 'transportör' }, alt: ['belt', 'band', 'transportband', 'bandtransportör'], parts: ['conveyor', 'conv', 'belt', 'band', 'transp'] },
  { id: 'Valve', parent: 'Device', label: { en: 'valve', sv: 'ventil' }, alt: ['solenoid', 'magnetventil', 'damper', 'spjäll'], parts: ['valve', 'vlv', 'ventil', 'yv', 'sol', 'mv'] },
  { id: 'Cylinder', parent: 'Device', label: { en: 'cylinder', sv: 'cylinder' }, alt: ['piston', 'kolv', 'pneumatic', 'pneumatik'], parts: ['cyl', 'cylinder', 'piston'] },
  { id: 'Heater', parent: 'Device', label: { en: 'heater', sv: 'värmare' }, alt: ['heating', 'värme', 'element'], parts: ['heater', 'heat', 'varme', 'värme'] },
  { id: 'Sensor', parent: 'Device', label: { en: 'sensor', sv: 'givare' }, alt: ['transmitter', 'detector', 'switch', 'gauge', 'mätare', 'sensor'], parts: ['sensor', 'sens', 'tx', 'gt', 'switch', 'sw'] },
  { id: 'LevelSensor', parent: 'Sensor', label: { en: 'level', sv: 'nivå' }, alt: ['tank level', 'nivågivare', 'fill'], parts: ['level', 'lvl', 'niva', 'nivå', 'lt', 'ls', 'lsh', 'lsl'] },
  { id: 'PressureSensor', parent: 'Sensor', label: { en: 'pressure', sv: 'tryck' }, alt: ['tryckgivare', 'vacuum', 'vakuum'], parts: ['pressure', 'press', 'pt', 'tryck', 'bar', 'pa'] },
  { id: 'TemperatureSensor', parent: 'Sensor', label: { en: 'temperature', sv: 'temperatur' }, alt: ['temp', 'thermometer', 'termoelement', 'pt100'], parts: ['temp', 'temperature', 'tt', 'pt100', 'tc'] },
  { id: 'FlowSensor', parent: 'Sensor', label: { en: 'flow', sv: 'flöde' }, alt: ['flödesgivare', 'flowmeter'], parts: ['flow', 'flode', 'flöde', 'ft'] },
  { id: 'PositionSensor', parent: 'Sensor', label: { en: 'position sensor', sv: 'lägesgivare' }, alt: ['limit switch', 'gränsläge', 'proximity', 'induktiv', 'photocell', 'fotocell', 'encoder', 'pulsgivare'], parts: ['limit', 'prox', 'pos', 'gl', 'encoder', 'enc', 'photo', 'pe', 'bs'] },
  { id: 'Safety', parent: 'Device', label: { en: 'safety function', sv: 'säkerhetsfunktion' }, alt: ['safety', 'säkerhet', 'interlock', 'förregling', 'protection', 'skydd'], parts: ['safety', 'safe', 'sak', 'f', 'interlock', 'ilk'] },
  { id: 'EmergencyStop', parent: 'Safety', label: { en: 'emergency stop', sv: 'nödstopp' }, alt: ['e-stop', 'estop', 'nödstoppsknapp', 'emergency'], parts: ['estop', 'es', 'nodstopp', 'nödstopp', 'emergency', 'nstop'] },
  { id: 'Guard', parent: 'Safety', label: { en: 'guard', sv: 'skydd' }, alt: ['door', 'dörr', 'lucka', 'hatch', 'gate', 'grind', 'guard door', 'skyddsdörr'], parts: ['guard', 'door', 'dorr', 'dörr', 'gate', 'lucka', 'hatch'] },
  { id: 'LightCurtain', parent: 'Safety', label: { en: 'light curtain', sv: 'ljusridå' }, alt: ['ljusbom', 'light grid', 'curtain'], parts: ['curtain', 'lc', 'ljusrida', 'ljusridå', 'aopd'] },
  { id: 'Operator', parent: 'Device', label: { en: 'operator control', sv: 'manöverdon' }, alt: ['button', 'knapp', 'tryckknapp', 'push button', 'selector', 'väljare', 'lamp', 'lampa', 'indicator'], parts: ['pb', 'btn', 'button', 'knapp', 'lamp', 'light', 'sel', 'hl', 'sb'] },
  { id: 'Signal', label: { en: 'signal', sv: 'signal' }, alt: [], parts: [] },
  { id: 'Command', parent: 'Signal', label: { en: 'command', sv: 'kommando' }, alt: ['start', 'run', 'kör', 'on', 'enable', 'order', 'setpoint', 'börvärde'], parts: ['run', 'start', 'cmd', 'on', 'enable', 'en', 'sp', 'set', 'kor', 'kör', 'order'] },
  { id: 'Feedback', parent: 'Signal', label: { en: 'feedback', sv: 'återkoppling' }, alt: ['readback', 'running', 'går', 'status', 'confirmation', 'kvittens', 'actual', 'ärvärde'], parts: ['fbk', 'fb', 'feedback', 'running', 'rb', 'act', 'status', 'sts', 'pv', 'ok'] },
  { id: 'Fault', parent: 'Signal', label: { en: 'fault', sv: 'fel' }, alt: ['alarm', 'larm', 'error', 'trip', 'utlöst', 'störning', 'warning', 'varning'], parts: ['fault', 'flt', 'err', 'error', 'alarm', 'alm', 'trip', 'fel', 'larm', 'warn'] },
  { id: 'Mode', parent: 'Signal', label: { en: 'operating mode', sv: 'driftläge' }, alt: ['auto', 'manual', 'manuell', 'hand', 'setup', 'inställning', 'service', 'läge'], parts: ['auto', 'manual', 'man', 'hand', 'mode', 'setup', 'service', 'lage', 'läge'] },
  { id: 'Speed', parent: 'Signal', label: { en: 'speed', sv: 'hastighet' }, alt: ['varvtal', 'rpm', 'frequency', 'frekvens', 'velocity'], parts: ['speed', 'spd', 'rpm', 'hz', 'freq', 'hast', 'varvtal'] },
  { id: 'Counter', parent: 'Signal', label: { en: 'counter', sv: 'räknare' }, alt: ['count', 'hours', 'drifttid', 'timmar', 'cycles'], parts: ['count', 'cnt', 'ctr', 'hours', 'hrs', 'cycles'] },
];

const byId = new Map(CLASSES.map((c) => [c.id, c]));

export function ancestors(id: string): string[] {
  const out: string[] = [];
  for (let c = byId.get(id); c?.parent; c = byId.get(c.parent)) out.push(c.parent);
  return out;
}
export function descendants(id: string): string[] {
  const out = [id];
  for (let i = 0; i < out.length; i++) for (const c of CLASSES) if (c.parent === out[i]) out.push(c.id);
  return out;
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const one = (s: string) => stem(norm(s));

/** Classes a query names, with the word that named it ("steerer"-style alt labels included), most specific first. */
export function classesInQuery(query: string): { id: string; via: string }[] {
  const q = norm(query);
  const qWords = new Set(words(q).map(stem));
  const out: { id: string; via: string }[] = [];
  for (const c of CLASSES) {
    for (const lab of [c.label.en, c.label.sv, c.id, ...c.alt]) {
      const l = norm(lab);
      const hit = l.includes(' ') ? q.includes(l) : qWords.has(one(l));
      if (hit) {
        out.push({ id: c.id, via: lab });
        break;
      }
    }
  }
  // a more specific class named in the query wins over its parent named by the same word
  return out.filter((o) => !out.some((p) => p.id !== o.id && ancestors(p.id).includes(o.id) && p.via === o.via));
}

/** Classes of one tag by its name and comment, with the part that matched. */
export function classify(name: string, comment = ''): { id: string; via: string }[] {
  const nameParts = words(name).map(norm);
  const commentWords = new Set(words(comment).map((w) => one(w)));
  const out: { id: string; via: string }[] = [];
  for (const c of CLASSES) {
    let via: string | undefined;
    for (const p of c.parts) {
      const np = norm(p);
      // one-letter parts only count as a whole name part followed by a number (M1, P_2)
      if (np.length === 1 ? new RegExp(`(^|[_\\W])${np}[_]?\\d`, 'i').test(name) : nameParts.includes(np)) {
        via = `name part "${p}"`;
        break;
      }
    }
    if (!via) for (const lab of [c.label.en, c.label.sv, ...c.alt]) if (!lab.includes(' ') && commentWords.has(one(lab))) {
      via = `comment word "${lab}"`;
      break;
    }
    if (via) out.push({ id: c.id, via });
  }
  return out;
}

export const classLabel = (id: string, locale: 'sv' | 'en' = 'en') => byId.get(id)?.label[locale] ?? id;
