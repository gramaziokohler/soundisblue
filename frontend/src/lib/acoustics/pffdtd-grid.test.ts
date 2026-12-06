import { describe, expect, it } from 'vitest';
import {
  formatGridSpacing, gpuMaxMarker, pffdtdDispersionErrorPercent, pffdtdGridEstimate, pffdtdGridSpacing,
  pffdtdMaxGridProduct, pffdtdPpwForSpacing, pffdtdRecommendedPpw,
} from './pffdtd-grid';
import { PFFDTD } from '@/utils/constants';

const room: [number, number, number] = [20, 15, 8];
const GB = 1e9;

describe('pffdtdMaxGridProduct', () => {
  it('finds the largest fmax · PPW whose grid fits the memory', () => {
    const k = pffdtdMaxGridProduct(room, 'double', 8 * GB);
    const bytesAt = (product: number) => pffdtdGridEstimate(room, PFFDTD.SPEED_OF_SOUND / product, 'double', null).bytes;
    expect(bytesAt(k)).toBeLessThanOrEqual(8 * GB);
    expect(bytesAt(k * 1.01)).toBeGreaterThan(8 * GB);
  });

  it('single precision raises the limit by about the cube root of 2', () => {
    const ratio = pffdtdMaxGridProduct(room, 'single', 8 * GB) / pffdtdMaxGridProduct(room, 'double', 8 * GB);
    expect(ratio).toBeGreaterThan(1.2);
    expect(ratio).toBeLessThan(1.3);
  });

  it('is unlimited when the finest grid of the sliders fits, 0 when nothing does', () => {
    expect(pffdtdMaxGridProduct([0.1, 0.1, 0.1], 'single', 64 * GB)).toBe(Infinity);
    expect(pffdtdMaxGridProduct(room, 'double', 1)).toBe(0);
  });
});


describe('gpuMaxMarker', () => {
  it('draws a tick inside the range, pins one below it, none above or unknown', () => {
    expect(gpuMaxMarker(30, 6, 80)).toEqual([{ value: 30, label: PFFDTD.GPU_MAX_MARKER_LABEL, tone: 'error' }]);
    expect(gpuMaxMarker(2, 6, 80)[0].value).toBe(6);
    expect(gpuMaxMarker(Infinity, 6, 80)).toEqual([]);
    expect(gpuMaxMarker(90, 6, 80)).toEqual([]);
    expect(gpuMaxMarker(null, 6, 80)).toEqual([]);
  });
});

describe('grid spacing <-> points per wavelength', () => {
  it('round-trips a spacing through the stored points per wavelength', () => {
    const h = pffdtdGridSpacing(1000, 12);
    expect(h * 1000).toBeCloseTo(28.6, 1);
    expect(pffdtdPpwForSpacing(1000, h)).toBeCloseTo(12, 2);
  });

  it('keeps the points per wavelength inside the solver range', () => {
    expect(pffdtdPpwForSpacing(1000, 10)).toBe(PFFDTD.PPW_MIN);
    expect(pffdtdPpwForSpacing(1000, 1e-6)).toBe(PFFDTD.PPW_MAX);
  });

  it('recommends 12 points per wavelength, fewer in single precision to stay at 20 mm or coarser', () => {
    expect(pffdtdRecommendedPpw(500, 'single')).toBe(PFFDTD.RECOMMENDED_PPW);
    expect(pffdtdRecommendedPpw(1000, 'single')).toBe(PFFDTD.RECOMMENDED_PPW);
    // 1.6 kHz: 12 PPW would be 17.9 mm; 10.7 PPW is 20 mm
    const ppw = pffdtdRecommendedPpw(1600, 'single');
    expect(ppw).toBeLessThan(PFFDTD.RECOMMENDED_PPW);
    expect(pffdtdGridSpacing(1600, ppw)).toBeGreaterThanOrEqual(PFFDTD.SINGLE_MIN_SPACING_M);
    expect(pffdtdRecommendedPpw(4000, 'single')).toBe(PFFDTD.RECOMMENDED_PPW_MIN);
    expect(pffdtdRecommendedPpw(4000, 'double')).toBe(PFFDTD.RECOMMENDED_PPW);
  });

  it('gives the sound-speed error of the grid', () => {
    expect(pffdtdDispersionErrorPercent(10.5)).toBeCloseTo(1.0, 1);
    expect(pffdtdDispersionErrorPercent(PFFDTD.PHASE_ACCURATE_PPW)).toBeLessThan(0.15);
  });

  it('formats a card grid for the settings summaries', () => {
    expect(formatGridSpacing(1000, 12)).toBe('about 28.6 mm (12 points per wavelength)');
  });
});
