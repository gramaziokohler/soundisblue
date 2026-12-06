import { describe, expect, it } from 'vitest';
import { aggregateMappedPairMetrics } from './acousticMetrics';

const nullParams = { t30: null, edt: null, c50: null, c80: null, d50: null, sti: null, t30_reliable: false, edt_reliable: false };

describe('aggregateMappedPairMetrics', () => {
  it('keeps missing single numbers null instead of averaging them as 0', () => {
    // a wave run at fmax 1 kHz: the backend cannot form the 500 Hz - 1 kHz means
    const out = aggregateMappedPairMetrics(undefined, {
      a: { acoustic_parameters: nullParams },
      b: { acoustic_parameters: nullParams },
    } as never);
    expect(out).toMatchObject({ t30: null, edt: null, c50: null, c80: null, d50: null, sti: null });
  });

  it('averages only the pairs that measured a value', () => {
    const out = aggregateMappedPairMetrics(undefined, {
      a: { acoustic_parameters: { ...nullParams, t30: 1.0 } },
      b: { acoustic_parameters: nullParams },
      c: { acoustic_parameters: { ...nullParams, t30: 2.0 } },
    } as never);
    expect(out?.t30).toBeCloseTo(1.5);
    expect(out?.edt).toBeNull();
  });
});
