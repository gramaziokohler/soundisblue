import { describe, expect, it } from 'vitest';
import { linearScale, nearestIndex, niceTicks } from './scale';

describe('linearScale', () => {
  it('maps the domain onto the range, also downwards (an SVG y axis)', () => {
    const y = linearScale([0, 10], [100, 0]);
    expect(y(0)).toBe(100);
    expect(y(10)).toBe(0);
    expect(y(2.5)).toBe(75);
  });

  it('extrapolates outside the domain and survives a zero-width domain', () => {
    expect(linearScale([0, 1], [0, 10])(2)).toBe(20);
    expect(linearScale([3, 3], [5, 9])(3)).toBe(5);
  });
});

describe('niceTicks', () => {
  it('uses 1, 2 or 5 steps and covers the data with 3 to 5 ticks', () => {
    const cases: Array<[number, number]> = [
      [0, 1.87], [0, 1], [-3, 2.8], [0.81, 1.87], [0, 66], [-60, 0], [-80, 0], [0, 0.0043], [-1, 1], [12.9, 15.1], [0, 1000],
    ];
    for (const [min, max] of cases) {
      const { ticks, lo, hi, step } = niceTicks(min, max);
      expect(ticks.length, `${min}..${max}`).toBeGreaterThanOrEqual(3);
      expect(ticks.length, `${min}..${max}`).toBeLessThanOrEqual(5);
      expect(lo).toBeLessThanOrEqual(min);
      expect(hi).toBeGreaterThanOrEqual(max);
      const mantissa = step / 10 ** Math.floor(Math.log10(step));
      expect([1, 2, 5].some((m) => Math.abs(m - mantissa) < 1e-9)).toBe(true);
    }
  });

  it('gives the expected axes for common ranges', () => {
    expect(niceTicks(0, 1.87).ticks).toEqual([0, 0.5, 1, 1.5, 2]);
    expect(niceTicks(-60, 0).ticks).toEqual([-60, -40, -20, 0]);
    expect(niceTicks(-1, 1).ticks).toEqual([-1, -0.5, 0, 0.5, 1]);
  });

  it('prints ticks without floating-point noise and reports the decimals', () => {
    const axis = niceTicks(0, 0.7);
    expect(axis.ticks).toEqual([0, 0.2, 0.4, 0.6, 0.8]);
    expect(axis.decimals).toBe(1);
    expect(niceTicks(0, 66).decimals).toBe(0);
  });

  it('widens a zero-width range and accepts reversed arguments', () => {
    const flat = niceTicks(2, 2);
    expect(flat.lo).toBeLessThan(2);
    expect(flat.hi).toBeGreaterThan(2);
    expect(niceTicks(1, 0).ticks).toEqual(niceTicks(0, 1).ticks);
    expect(niceTicks(0, 0).ticks.length).toBeGreaterThanOrEqual(3);
    expect(niceTicks(Number.NaN, 3).ticks).toEqual(niceTicks(0, 1).ticks);
  });
});

describe('nearestIndex', () => {
  it('rounds to the nearest of the evenly spread points and clamps', () => {
    expect(nearestIndex(0, 0, 100, 11)).toBe(0);
    expect(nearestIndex(100, 0, 100, 11)).toBe(10);
    expect(nearestIndex(34, 0, 100, 11)).toBe(3);
    expect(nearestIndex(36, 0, 100, 11)).toBe(4);
    expect(nearestIndex(-20, 0, 100, 11)).toBe(0);
    expect(nearestIndex(500, 0, 100, 11)).toBe(10);
  });

  it('is 0 without a span or with a single point', () => {
    expect(nearestIndex(5, 10, 10, 8)).toBe(0);
    expect(nearestIndex(5, 0, 10, 1)).toBe(0);
  });
});
