import { describe, expect, it } from 'vitest';
import { CHART } from '@/utils/constants';
import { energyDecayCurve, timeAxisUnit } from './response';

/** Exponentially decaying amplitude that loses 60 dB of energy in `rt60` seconds. */
function exponentialDecay(sampleRate: number, seconds: number, rt60: number): Float32Array {
  const a = (6 * Math.LN10) / rt60 / 2; // amplitude rate: energy falls 60 dB in rt60
  return Float32Array.from({ length: Math.round(sampleRate * seconds) }, (_, i) => Math.exp(-a * (i / sampleRate)));
}

describe('energyDecayCurve', () => {
  it('turns a pure exponential decay into a straight dB line with the expected slope', () => {
    const rt60 = 0.5;
    const curve = energyDecayCurve(exponentialDecay(8000, 3, rt60), 8000, 301);
    expect(curve.timeS).toHaveLength(301);
    // Fit the line through the part well above the truncation tail and the floor (first 0.4 s: 0 to -48 dB).
    const used = curve.timeS.map((t, i) => ({ t, db: curve.levelDb[i] })).filter((p) => p.t <= 0.4);
    expect(used.length).toBeGreaterThan(30);
    const meanT = used.reduce((s, p) => s + p.t, 0) / used.length;
    const meanDb = used.reduce((s, p) => s + p.db, 0) / used.length;
    const slope = used.reduce((s, p) => s + (p.t - meanT) * (p.db - meanDb), 0) / used.reduce((s, p) => s + (p.t - meanT) ** 2, 0);
    expect(slope).toBeCloseTo(-60 / rt60, 0); // -120 dB/s within 0.5
    const intercept = meanDb - slope * meanT;
    for (const p of used) expect(Math.abs(p.db - (intercept + slope * p.t))).toBeLessThan(0.1);
  });

  it('starts at 0 dB, never rises and stays above the floor', () => {
    const curve = energyDecayCurve(exponentialDecay(4000, 1, 0.3), 4000, 100);
    expect(curve.levelDb[0]).toBeCloseTo(0, 6);
    for (let i = 1; i < curve.levelDb.length; i++) expect(curve.levelDb[i]).toBeLessThanOrEqual(curve.levelDb[i - 1]);
    expect(Math.min(...curve.levelDb)).toBeGreaterThanOrEqual(CHART.DECAY_FLOOR_DB);
  });

  it('floors what has no energy left at -80 dB', () => {
    const spike = new Float32Array(1000);
    spike[0] = 1;
    const curve = energyDecayCurve(spike, 1000, 5);
    expect(curve.levelDb[0]).toBeCloseTo(0, 6);
    expect(curve.levelDb.slice(1)).toEqual([-80, -80, -80, -80]);
  });

  it('spans the whole response in seconds and returns fewer points for a short response', () => {
    const curve = energyDecayCurve(Float32Array.from([1, 0.5, 0.25, 0.125]), 4, 100);
    expect(curve.timeS).toEqual([0, 0.25, 0.5, 0.75]);
    const wide = energyDecayCurve(new Float32Array(48000).fill(0.1), 48000, 11);
    expect(wide.timeS[0]).toBe(0);
    expect(wide.timeS[10]).toBeCloseTo(47999 / 48000, 9);
  });

  it('is empty for silence, an empty response or no points', () => {
    expect(energyDecayCurve(new Float32Array(100), 48000, 10)).toEqual({ timeS: [], levelDb: [] });
    expect(energyDecayCurve(new Float32Array(0), 48000, 10)).toEqual({ timeS: [], levelDb: [] });
    expect(energyDecayCurve(Float32Array.from([1, 2]), 48000, 0)).toEqual({ timeS: [], levelDb: [] });
  });
});

describe('timeAxisUnit', () => {
  it('uses milliseconds below one second and seconds from there', () => {
    expect(timeAxisUnit(0.4)).toEqual({ unit: 'ms', perSecond: 1000 });
    expect(timeAxisUnit(1)).toEqual({ unit: 's', perSecond: 1 });
    expect(timeAxisUnit(3.2)).toEqual({ unit: 's', perSecond: 1 });
  });
});
