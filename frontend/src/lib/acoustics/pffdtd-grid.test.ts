import { describe, expect, it } from 'vitest';
import {
  formatGridSpacing, gpuLimitZone, pffdtdGridEstimate, pffdtdGridSpacing,
  pffdtdMaxGridProduct, pffdtdPpwForSpacing, pffdtdRecommendedPpw, waveGpuWarning,
} from './pffdtd-grid';
import { PFFDTD } from '@/utils/constants';

const room: [number, number, number] = [20, 15, 8];
const GB = 1e9;

describe('pffdtdMaxGridProduct', () => {
  it('finds the largest fmax · PPW whose grid fits the memory', () => {
    const k = pffdtdMaxGridProduct(room, 'double', 8 * GB);
    const bytesAt = (product: number) => pffdtdGridEstimate(room, PFFDTD.SPEED_OF_SOUND / product, 'double').bytes;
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


describe('gpuLimitZone', () => {
  const tick = (value: number) => [{ value, label: PFFDTD.GPU_MAX_MARKER_LABEL, tone: 'limit' }];

  it('shades the part above the limit of a max-frequency or PPW slider', () => {
    expect(gpuLimitZone(30, 6, 80, 'above')).toEqual({ markers: tick(30), shadedRange: { from: 30, to: 80 } });
    expect(gpuLimitZone(2, 6, 80, 'above')).toEqual({ markers: tick(6), shadedRange: { from: 6, to: 80 } }); // nothing fits
    expect(gpuLimitZone(Infinity, 6, 80, 'above')).toEqual({ markers: [] });
    expect(gpuLimitZone(90, 6, 80, 'above')).toEqual({ markers: [] });
    expect(gpuLimitZone(null, 6, 80, 'above')).toEqual({ markers: [] });
  });

  it('shades the part below the limit of a grid-spacing slider', () => {
    expect(gpuLimitZone(12.5, 5, 60, 'below')).toEqual({ markers: tick(12.5), shadedRange: { from: 5, to: 12.5 } });
    expect(gpuLimitZone(Infinity, 5, 60, 'below')).toEqual({ markers: tick(60), shadedRange: { from: 5, to: 60 } }); // nothing fits
    expect(gpuLimitZone(3, 5, 60, 'below')).toEqual({ markers: [] });
  });

  it('puts both ticks on one limit: fmax x PPW = K', () => {
    const k = pffdtdMaxGridProduct(room, 'double', 2 * GB);
    const ppw = 12;
    const fmaxTick = gpuLimitZone(k / ppw, PFFDTD.FMAX_MIN, PFFDTD.FMAX_MAX, 'above').markers[0].value;
    // at that max frequency, the spacing tick is the spacing of the same grid
    expect(pffdtdGridSpacing(fmaxTick, ppw)).toBeCloseTo(PFFDTD.SPEED_OF_SOUND / k, 9);
    expect(pffdtdGridEstimate(room, PFFDTD.SPEED_OF_SOUND / k, 'double').bytes).toBeLessThanOrEqual(2 * GB);
  });
});

describe('waveGpuWarning', () => {
  it('reports a grid that does not fit, and nothing when it fits or is unknown', () => {
    expect(waveGpuWarning(room, 0.01, 'double', 8 * GB)).toMatch(/switch to single precision/);
    expect(waveGpuWarning(room, 0.01, 'single', 8 * GB)).not.toMatch(/single precision/);
    expect(waveGpuWarning(room, 0.1, 'double', 8 * GB)).toBeNull();
    expect(waveGpuWarning(null, 0.01, 'double', 8 * GB)).toBeNull();
    expect(waveGpuWarning(room, 0.01, 'double', null)).toBeNull();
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

  it('formats a card grid for the settings summaries', () => {
    expect(formatGridSpacing(1000, 12)).toBe('about 28.6 mm (12 points per wavelength)');
  });
});
