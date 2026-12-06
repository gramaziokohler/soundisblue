import { describe, expect, it } from 'vitest';
import { bandLimitPeakDropDb, isLowEnergyIR, isLowEnergyPeak } from './irEnergy';

describe('low-energy IR check', () => {
  it('flags a quiet full-band IR', () => {
    expect(isLowEnergyPeak(0.005)).toBe(true);
    expect(isLowEnergyPeak(0.05)).toBe(false);
  });

  it('does not flag a wave IR whose peak is low only because it stops at fmax', () => {
    // 500 Hz at 48 kHz: the peak is 1/48 of the full-band one (-33.6 dB)
    expect(bandLimitPeakDropDb(500, 48000)).toBeCloseTo(33.6, 1);
    expect(isLowEnergyPeak(0.005, 500, 48000)).toBe(false);
    expect(isLowEnergyIR({ peak_amplitude: 0.005, band_limit_hz: 500, sampleRate: 48000 })).toBe(false);
  });

  it('still flags a silent band-limited IR', () => {
    expect(isLowEnergyPeak(0.00001, 500, 48000)).toBe(true);
    expect(isLowEnergyPeak(0, 500, 48000)).toBe(true);
  });
});
