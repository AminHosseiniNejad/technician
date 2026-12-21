import { describe, expect, it } from 'vitest';
import { MAX_SPAN_MS, MIN_SPAN_MS, timeAtX, valueAt, valueAtY, xOf, yOf, zoomTime, zoomValue, type Frame } from './online/trendChart';

describe('v0.17 plot tools', () => {
  it('zooms time around a point that stays in place', () => {
    expect(zoomTime(0, 1000_000, 0.5)).toEqual([250_000, 750_000]);
    // the pointer at 20 % of the window stays at 20 %
    const [a, b] = zoomTime(0, 1000_000, 0.5, 200_000);
    expect([a, b]).toEqual([100_000, 600_000]);
    expect((200_000 - a) / (b - a)).toBeCloseTo(0.2);
    expect(zoomTime(0, 1000_000, 2)).toEqual([-500_000, 1500_000]);
  });

  it('keeps the span between one second and 400 days', () => {
    const [a, b] = zoomTime(0, 2000, 0.01);
    expect(b - a).toBe(MIN_SPAN_MS);
    const [c, d] = zoomTime(0, MAX_SPAN_MS, 10);
    expect(d - c).toBe(MAX_SPAN_MS);
  });

  it('zooms values around a point', () => {
    expect(zoomValue(0, 100, 0.5)).toEqual([25, 75]);
    expect(zoomValue(0, 100, 2, 0)).toEqual([0, 200]);
  });

  it('maps pixels back to time and value', () => {
    const f: Frame = { t0: 1000, t1: 2000, x0: 100, x1: 300, yTop: 10, yBottom: 110, vMin: -5, vMax: 5 };
    expect(timeAtX(f, xOf(f, 1500))).toBe(1500);
    expect(timeAtX(f, 400)).toBe(2500); // dragging past the edge pans further
    expect(valueAtY(f, yOf(f, 2.5))).toBeCloseTo(2.5);
  });

  it('reads the held value at the cursor', () => {
    const pts = [
      { t: 10, v: 1 },
      { t: 20, v: null },
      { t: 30, v: 3 },
    ];
    expect(valueAt(pts, 5)).toBeUndefined();
    expect(valueAt(pts, 10)).toBe(1);
    expect(valueAt(pts, 19)).toBe(1);
    expect(valueAt(pts, 25)).toBeNull();
    expect(valueAt(pts, 99)).toBe(3);
  });
});
