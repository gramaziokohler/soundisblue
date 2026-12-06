import { describe, expect, it } from 'vitest';
import { CHART } from '@/utils/constants';
import { groupedBars, linePath } from './svg-layout';

describe('linePath', () => {
  it('joins consecutive points into one stroke', () => {
    expect(linePath([{ x: 0, y: 10 }, { x: 5, y: 20 }, { x: 10, y: 15 }])).toBe('M0 10L5 20L10 15');
  });

  it('breaks the line at null, undefined and non-finite values', () => {
    const d = linePath([
      { x: 0, y: 1 }, { x: 1, y: 2 }, { x: 2, y: null }, { x: 3, y: 3 }, { x: 4, y: 4 },
      { x: 5, y: Number.NaN }, { x: 6, y: undefined }, { x: 7, y: 5 }, { x: 8, y: 6 },
    ]);
    expect(d).toBe('M0 1L1 2M3 3L4 4M7 5L8 6');
  });

  it('draws a lone point as a zero-length stroke and nothing for no data', () => {
    expect(linePath([{ x: 0, y: 1 }, { x: 1, y: null }, { x: 2, y: 3 }, { x: 3, y: null }])).toBe('M0 1h0M2 3h0');
    expect(linePath([])).toBe('');
    expect(linePath([{ x: 0, y: null }])).toBe('');
  });

  it('rounds to a tenth of a pixel', () => {
    expect(linePath([{ x: 0.123, y: 1.987 }])).toBe('M0.1 2h0');
  });
});

describe('groupedBars', () => {
  const yOf = (v: number) => 100 - v * 10; // 0 at y = 100, 10 units up to y = 0
  const base = { x0: 0, x1: 200, yOf, baseline: 100 };

  it('draws one bar per series and band, centred in the band cell, growing from the baseline', () => {
    const bars = groupedBars({ ...base, values: [[2, 4], [1, 3]] });
    expect(bars).toHaveLength(4);
    const first = bars.find((b) => b.band === 0 && b.series === 0);
    expect(first).toMatchObject({ y: 80, height: 20 });
    // two bars of the first group are centred on x = 50
    const g = bars.filter((b) => b.band === 0);
    const left = Math.min(...g.map((b) => b.x));
    const right = Math.max(...g.map((b) => b.x + b.width));
    expect((left + right) / 2).toBeCloseTo(50);
  });

  it('keeps a bar at the minimum width while its group still fits the cell', () => {
    // cell 30 px: 70 % of it leaves 9.5 px per bar; four series would get 4.5 px and take the minimum instead
    const values = [[1, 2, 3, 4, 5, 6, 7], [7, 6, 5, 4, 3, 2, 1]];
    const bars = groupedBars({ ...base, x1: 240, values: [...values, ...values].slice(0, 3) });
    expect(Math.min(...bars.map((b) => b.width))).toBeGreaterThanOrEqual(CHART.MIN_BAR_WIDTH);
  });

  it('never lets a group grow wider than its cell, however narrow the plot', () => {
    const values = [[1, 2, 3, 4, 5, 6, 7], [7, 6, 5, 4, 3, 2, 1]];
    const x1 = base.x0 + 7 * 30;
    const bars = groupedBars({ ...base, x1, values: [...values, ...values] });
    const cell = (x1 - base.x0) / 7;
    for (let band = 0; band < 7; band++) {
      const g = bars.filter((b) => b.band === band);
      const width = Math.max(...g.map((b) => b.x + b.width)) - Math.min(...g.map((b) => b.x));
      expect(width).toBeLessThanOrEqual(cell + 1e-9);
    }
  });

  it('caps the bar width in a wide plot', () => {
    const bars = groupedBars({ ...base, x1: 2000, values: [[1, 2]] });
    expect(bars.every((b) => b.width === CHART.MAX_BAR_WIDTH)).toBe(true);
  });

  it('leaves a gap for missing values but keeps the band index', () => {
    const bars = groupedBars({ ...base, values: [[1, null, 3], [2, 2, Number.NaN]] });
    expect(bars.map((b) => `${b.band}/${b.series}`)).toEqual(['0/0', '0/1', '1/1', '2/0']);
  });

  it('puts a negative value below the baseline and gives a zero a hairline', () => {
    const [neg, zero] = groupedBars({ ...base, values: [[-3, 0]] });
    expect(neg).toMatchObject({ y: 100, height: 30 });
    expect(zero.height).toBe(1);
  });

  it('returns nothing without data', () => {
    expect(groupedBars({ ...base, values: [] })).toEqual([]);
    expect(groupedBars({ ...base, values: [[]] })).toEqual([]);
  });
});
