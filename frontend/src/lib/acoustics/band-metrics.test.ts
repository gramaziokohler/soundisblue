import { describe, expect, it } from 'vitest';
import { averageBandMetrics, withBandHeadline } from './band-metrics';

const FREQS = [125, 250, 500, 1000, 2000, 4000, 8000];
const none = [null, null, null, null, null, null, null];

describe('withBandHeadline on a band-limited (wave) response', () => {
  // fmax 500 Hz: the bands up to 250 Hz are measured, 500 Hz and above are not
  const bands = averageBandMetrics([{
    frequency_bands: FREQS,
    T30: [1.2, 1.0, null, null, null, null, null],
    EDT: [1.0, 0.8, null, null, null, null, null],
    C80: [-1, 1, null, null, null, null, null],
    D50: [30, 50, null, null, null, null, null],
    C50: [null, 2, null, null, null, null, null],
    STI: none,
  }]);
  const measured = { t30: null, edt: null, c50: null, c80: null, d50: null, sti: 0.5 };

  it('averages the calculated bands and says which', () => {
    const out = withBandHeadline(measured, bands);
    expect(out?.t30).toBeCloseTo(1.1);
    expect(out?.edt).toBeCloseTo(0.9);
    expect(out?.c80).toBeCloseTo(0);
    expect(out?.d50).toBeCloseTo(0.4);           // % → 0-1
    expect(out?.c50).toBe(2);                    // one calculated band
    expect(out?.sti).toBe(0.5);                  // STI stays as measured
    expect(out?.headlineBands).toEqual({ t30: [125, 250], edt: [125, 250], c80: [125, 250], d50: [125, 250], c50: [250, 250] });
  });

  it('starts from empty single numbers when none were measured', () => {
    expect(withBandHeadline(null, bands)?.t30).toBeCloseTo(1.1);
  });
});

describe('withBandHeadline on a full-band response', () => {
  it('keeps the ISO mean of 500 Hz and 1 kHz and no band range', () => {
    const bands = averageBandMetrics([{
      frequency_bands: FREQS,
      T30: [3, 2, 1.0, 2.0, 1, 1, 1],
      EDT: [1, 1, null, 1.5, 1, 1, 1],
    }]);
    const measured = { t30: 9, edt: 0.7, c50: 1, c80: 2, d50: 0.1, sti: 0.6 };
    const out = withBandHeadline(measured, bands);
    expect(out?.t30).toBe(1.5);
    expect(out?.edt).toBe(0.7);                  // 500 Hz missing on a full-band response: kept as measured
    expect(out?.headlineBands).toBeUndefined();
  });
});
