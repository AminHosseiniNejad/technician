import { describe, expect, it } from 'vitest';
import { normalizeAddress, parseAddress, addressesOverlap, parseBlockRef } from '../src/index.js';

describe('normalizeAddress', () => {
  it.each([
    ['E 0.0', '%I0.0'],
    ['I0.0', '%I0.0'],
    ['%I0.0', '%I0.0'],
    ['A 4.7', '%Q4.7'],
    ['AW 4', '%QW4'],
    ['QW4', '%QW4'],
    ['PEW 256', '%PIW256'],
    ['PIW256', '%PIW256'],
    ['%IW256:P', '%PIW256'],
    ['%I1.2:P', '%PI1.2'],
    ['PAW 512', '%PQW512'],
    ['MW 10', '%MW10'],
    ['MD20', '%MD20'],
    ['M 10.1', '%M10.1'],
    ['Z 3', '%C3'],
    ['C3', '%C3'],
    ['T 5', '%T5'],
    ['DB10.DBX 2.1', '%DB10.DBX2.1'],
    ['%DB10.DBW4', '%DB10.DBW4'],
    ['DBW 4', '%DBW4'],
    ['DIX 0.3', '%DIX0.3'],
    ['L 0.0', '%L0.0'],
    ['LW2', '%LW2'],
  ])('%s -> %s', (input, expected) => {
    expect(normalizeAddress(input)).toBe(expected);
  });

  it.each(['Motor_Run', 'FC5', 'M10', 'MW10.1', 'I0.8', 'TRUE', '16#FF'])('rejects %s', (input) => {
    expect(normalizeAddress(input)).toBeUndefined();
  });
});

describe('addressesOverlap', () => {
  it('word covers its bits', () => {
    expect(addressesOverlap(parseAddress('MW10')!, parseAddress('M11.7')!)).toBe(true);
    expect(addressesOverlap(parseAddress('MW10')!, parseAddress('M12.0')!)).toBe(false);
  });
  it('peripheral shares process image space', () => {
    expect(addressesOverlap(parseAddress('PIW256')!, parseAddress('I257.0')!)).toBe(true);
  });
  it('different DBs do not overlap', () => {
    expect(addressesOverlap(parseAddress('DB1.DBW0')!, parseAddress('DB2.DBW0')!)).toBe(false);
  });
});

describe('parseBlockRef', () => {
  it('reads block refs', () => {
    expect(parseBlockRef('FC 5')).toEqual({ kind: 'FC', number: 5 });
    expect(parseBlockRef('Motor')).toBeUndefined();
  });
});
