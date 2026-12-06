import { describe, expect, it } from 'vitest';
import { buildScaleLut, hexToRgb, interpolateStops, scaleCssGradient, type RGB } from './colormaps';

const STOPS: RGB[] = [[0, 0, 0], [100, 50, 0], [200, 50, 100]];

describe('hexToRgb', () => {
  it('parses #rrggbb', () => {
    expect(hexToRgb('#002aff')).toEqual([0, 42, 255]);
    expect(hexToRgb('#F7F7F7')).toEqual([247, 247, 247]);
  });

  it('reads anything else as black', () => {
    expect(hexToRgb('')).toEqual([0, 0, 0]);
    expect(hexToRgb('rgb(1, 2, 3)')).toEqual([0, 0, 0]);
  });
});

describe('interpolateStops', () => {
  it('returns the first and last stop at the ends', () => {
    expect(interpolateStops(STOPS, 0)).toEqual(STOPS[0]);
    expect(interpolateStops(STOPS, 1)).toEqual(STOPS[2]);
  });

  it('returns the middle stop at 0.5 of three stops', () => {
    expect(interpolateStops(STOPS, 0.5)).toEqual(STOPS[1]);
  });

  it('interpolates linearly between two stops', () => {
    expect(interpolateStops(STOPS, 0.25)).toEqual([50, 25, 0]);
    expect(interpolateStops(STOPS, 0.75)).toEqual([150, 50, 50]);
  });

  it('clamps outside 0-1', () => {
    expect(interpolateStops(STOPS, -3)).toEqual(STOPS[0]);
    expect(interpolateStops(STOPS, 7)).toEqual(STOPS[2]);
  });

  it('handles a single stop and none', () => {
    expect(interpolateStops([[9, 8, 7]], 0.4)).toEqual([9, 8, 7]);
    expect(interpolateStops([], 0.4)).toEqual([0, 0, 0]);
  });
});

describe('buildScaleLut', () => {
  it('has size entries from the first to the last stop', () => {
    const lut = buildScaleLut(STOPS, 5);
    expect(lut).toHaveLength(15);
    expect(Array.from(lut.slice(0, 3))).toEqual([0, 0, 0]);
    expect(Array.from(lut.slice(6, 9))).toEqual([100, 50, 0]);
    expect(Array.from(lut.slice(12, 15))).toEqual([200, 50, 100]);
  });

  it('rounds the channels', () => {
    expect(Array.from(buildScaleLut([[0, 0, 0], [255, 255, 255]], 4).slice(3, 6))).toEqual([85, 85, 85]);
  });
});

describe('scaleCssGradient', () => {
  it('joins the colours left to right', () => {
    expect(scaleCssGradient(['var(--a)', '#fff'])).toBe('linear-gradient(to right, var(--a), #fff)');
  });
});
