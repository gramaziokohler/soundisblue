import { describe, expect, it } from 'vitest';
import type { BandMetrics } from '@/lib/acoustics/band-metrics';
import type { SimulationConfig } from '@/types/acoustics';
import { BAND_CHART } from '@/utils/constants';
import {
  alignBandSeries,
  comparisonCardName,
  isComparableConfig,
  pruneComparisons,
  toggleComparisonId,
} from './band-comparison';

function metrics(frequencies: number[], t30: Array<number | null>, unreliableT30?: boolean[]): BandMetrics {
  const empty = frequencies.map(() => null);
  return {
    frequencies,
    values: { T30: t30, EDT: empty, C50: empty, C80: empty, D50: empty, STI: empty },
    unreliableT30: unreliableT30 ?? frequencies.map(() => false),
    pairs: 1,
  };
}

const card = (id: string, state: string, type = 'pyroomacoustics', display_name?: string) =>
  ({ id, state, type, display_name }) as unknown as SimulationConfig;

describe('alignBandSeries', () => {
  it('matches bands by frequency over the union of the cards, ascending', () => {
    const a = metrics([125, 250, 500], [1.2, 1.1, 1.0]);
    const b = metrics([250, 500, 1000], [0.9, 0.8, 0.7]);
    const aligned = alignBandSeries([{ name: 'A', metrics: a }, { name: 'B', id: 'b', metrics: b }], 'T30');
    expect(aligned.frequencies).toEqual([125, 250, 500, 1000]);
    expect(aligned.series[0].values).toEqual([1.2, 1.1, 1.0, null]);
    expect(aligned.series[1].values).toEqual([null, 0.9, 0.8, 0.7]);
  });

  it('leaves a gap, not a zero, where a card has no value in a band it lists', () => {
    const a = metrics([125, 250], [null, 1.1]);
    expect(alignBandSeries([{ name: 'A', metrics: a }], 'T30').series[0].values).toEqual([null, 1.1]);
  });

  it('keeps the names and ids in entry order and omits the id of the card in focus', () => {
    const m = metrics([125], [1]);
    const { series } = alignBandSeries([
      { name: 'Focus', metrics: m },
      { name: 'Other', id: 'sim_2', metrics: m },
    ], 'T30');
    expect(series.map((s) => s.name)).toEqual(['Focus', 'Other']);
    expect(series[0]).not.toHaveProperty('id');
    expect(series[1].id).toBe('sim_2');
  });

  it('gives a card without band metrics an all-gap series', () => {
    const aligned = alignBandSeries([
      { name: 'A', metrics: metrics([125, 250], [1, 2]) },
      { name: 'None', id: 'x', metrics: null },
    ], 'T30');
    expect(aligned.series[1].values).toEqual([null, null]);
    expect(alignBandSeries([{ name: 'None', metrics: null }], 'T30')).toEqual({
      frequencies: [],
      series: [{ name: 'None', values: [] }],
      unreliableT30: [],
    });
  });

  it('flags a band when any card judges its T30 decay too short there', () => {
    const a = metrics([125, 250], [1, 1], [false, false]);
    const b = metrics([250, 500], [1, 1], [true, false]);
    expect(alignBandSeries([{ name: 'A', metrics: a }, { name: 'B', metrics: b }], 'T30').unreliableT30)
      .toEqual([false, true, false]);
  });

  it('reads the requested parameter', () => {
    const m = metrics([125], [1]);
    m.values.EDT = [0.5];
    expect(alignBandSeries([{ name: 'A', metrics: m }], 'EDT').series[0].values).toEqual([0.5]);
  });
});

describe('toggleComparisonId', () => {
  it('adds a card, then removes it', () => {
    const added = toggleComparisonId([], 'b', BAND_CHART.MAX_COMPARED);
    expect(added).toEqual(['b']);
    expect(toggleComparisonId(added, 'b', BAND_CHART.MAX_COMPARED)).toEqual([]);
  });

  it('respects the cap: a full selection takes no further card but can still drop one', () => {
    const full = ['a', 'b', 'c'].slice(0, BAND_CHART.MAX_COMPARED);
    expect(full).toHaveLength(BAND_CHART.MAX_COMPARED);
    expect(toggleComparisonId(full, 'z', BAND_CHART.MAX_COMPARED)).toEqual(full);
    expect(toggleComparisonId(full, full[0], BAND_CHART.MAX_COMPARED)).toEqual(full.slice(1));
  });

  it('does not mutate its input', () => {
    const ids = ['a'];
    toggleComparisonId(ids, 'b', 3);
    expect(ids).toEqual(['a']);
  });
});

describe('pruneComparisons', () => {
  const configs = [card('a', 'completed'), card('b', 'completed'), card('c', 'running'), card('r', 'completed', 'resonance')];

  it('returns the same map when everything is still comparable', () => {
    const map = { a: ['b'] };
    expect(pruneComparisons(map, configs)).toBe(map);
  });

  it('drops compared cards that were removed, lost their results or hold none', () => {
    expect(pruneComparisons({ a: ['b', 'c', 'gone', 'r'] }, configs)).toEqual({ a: ['b'] });
  });

  it('drops the selection of a card that is no longer completed or no longer exists', () => {
    expect(pruneComparisons({ a: ['b'], c: ['a'], gone: ['a'] }, configs)).toEqual({ a: ['b'] });
  });

  it('drops a selection that ends up empty', () => {
    expect(pruneComparisons({ a: ['c'] }, configs)).toEqual({});
  });
});

describe('isComparableConfig / comparisonCardName', () => {
  it('compares completed cards other than a ShoeBox room', () => {
    expect(isComparableConfig(card('a', 'completed'))).toBe(true);
    expect(isComparableConfig(card('a', 'before-simulation'))).toBe(false);
    expect(isComparableConfig(card('a', 'completed', 'resonance'))).toBe(false);
  });

  it('names a card by its own name, else its type label', () => {
    expect(comparisonCardName(card('a', 'completed', 'pyroomacoustics', 'Hall'))).toBe('Hall');
    expect(comparisonCardName(card('a', 'completed', 'pffdtd'))).not.toBe('');
  });
});
