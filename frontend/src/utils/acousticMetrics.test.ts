import { describe, expect, it } from 'vitest';
import { aggregateMappedPairMetrics } from './acousticMetrics';

const nullParams = { t30: null, edt: null, c50: null, sti: null, t30_reliable: false, edt_reliable: false };

describe('aggregateMappedPairMetrics', () => {
  it('keeps missing single numbers null instead of averaging them as 0', () => {
    // a wave run at fmax 1 kHz: the backend cannot form the 500 Hz - 1 kHz means
    const out = aggregateMappedPairMetrics(undefined, {
      a: { acoustic_parameters: nullParams },
      b: { acoustic_parameters: nullParams },
    } as never);
    expect(out).toMatchObject({ t30: null, edt: null, c50: null });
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

  it('loads results of an older run that still carry C80, D50 and the per-pair STI without reading them', () => {
    const out = aggregateMappedPairMetrics(undefined, {
      a: { acoustic_parameters: { ...nullParams, t30: 1.2, c50: 3, c80: 5, d50: 0.6, sti: 0.6 } },
    } as never);
    expect(out).toMatchObject({ t30: 1.2, c50: 3 });
    expect(out).not.toHaveProperty('c80');
    expect(out).not.toHaveProperty('d50');
    expect(out).not.toHaveProperty('sti');
  });

  it('flags a T30 the backend took from T20', () => {
    const out = aggregateMappedPairMetrics(undefined, {
      a: { acoustic_parameters: { ...nullParams, t30: 1.0, t30_from_t20: true } },
      b: { acoustic_parameters: { ...nullParams, t30: 2.0 } },
    } as never);
    expect(out?.t30FromT20).toBe(true);
    const plain = aggregateMappedPairMetrics(undefined, { a: { acoustic_parameters: { ...nullParams, t30: 1.0 } } } as never);
    expect(plain?.t30FromT20).toBe(false);
  });
});
