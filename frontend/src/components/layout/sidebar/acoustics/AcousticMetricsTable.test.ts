import { describe, expect, it } from 'vitest';
import { ACOUSTIC_METRICS, acousticMetricMeta } from './AcousticMetricsTable';

describe('acoustic metric selection', () => {
  it('offers T30, EDT, C50 and STI only', () => {
    expect(ACOUSTIC_METRICS.map((m) => m.key)).toEqual(['t30', 'edt', 'c50', 'sti']);
  });

  it('reads a saved selection of a removed metric as no selection', () => {
    for (const key of ['rt60', 'c80', 'd50', 'g', 't20']) expect(acousticMetricMeta(key)).toBeNull();
    expect(acousticMetricMeta('c50')?.label).toBe('C50');
  });
});
