import { describe, expect, it } from 'vitest';
import { averageBandMetrics, metricWarning, withBandHeadline } from './band-metrics';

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

describe('metricWarning', () => {
  const unreliableLow = averageBandMetrics([{
    frequency_bands: FREQS,
    T30: [1.2, 1.0, null, null, null, null, null],
    EDT: [1.0, 0.8, null, null, null, null, null],
    reliability: { freqs: FREQS, T30_reliable: [false, true, true, true, true, true, true] },
  }]);
  const bandMean = withBandHeadline(
    { t30: null, edt: null, c50: null, c80: null, d50: null, sti: null, t30Reliable: false, edtReliable: false },
    unreliableLow,
  )!;
  const fullBand = { t30: 1.5, edt: 1.4, c50: 1, c80: 2, d50: 0.5, sti: 0.6, t30Reliable: false, edtReliable: false };

  it('keeps the 500 Hz - 1 kHz warnings on a full-band single number', () => {
    expect(metricWarning(fullBand, 't30', unreliableLow)).toBe('T30 is unreliable: the decay is too short or bent at 500 Hz – 1 kHz');
    expect(metricWarning(fullBand, 'edt')).toBe('EDT is unreliable: the decay is too short at 500 Hz – 1 kHz');
  });

  it('drops the 500 Hz - 1 kHz warnings on a band mean', () => {
    expect(bandMean.headlineBands?.t30).toEqual([125, 250]);
    expect(metricWarning(bandMean, 'edt', unreliableLow)).toBeUndefined();
    expect(metricWarning({ ...bandMean, t30Reliable: false }, 't30', null)).toBeUndefined();
  });

  it('judges a band-mean T30 from the averaged bands', () => {
    expect(metricWarning(bandMean, 't30', unreliableLow)).toBe('T30 is unreliable: the decay is too short in a calculated band');
    const reliable = averageBandMetrics([{
      frequency_bands: FREQS,
      T30: [1.2, 1.0, null, null, null, null, null],
      reliability: { freqs: FREQS, T30_reliable: [true, true, true, true, true, false, true] },
    }]);
    expect(metricWarning(bandMean, 't30', reliable)).toBeUndefined();   // the unreliable band is outside [125, 250]
  });

  it('keeps the ISM estimate warning on a band mean', () => {
    expect(metricWarning({ ...bandMean, t30IsEstimate: true }, 't30', null)).toBe(
      'T30 is an estimate: ISM-only simulation, no ray-traced diffuse tail',
    );
  });
});
