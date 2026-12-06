/**
 * Pure maths of the ResponsePlot: the energy decay curve of an impulse response (Schroeder backward
 * integration) and the unit of the time axis.
 */

import { CHART } from '@/utils/constants';

export interface DecayCurve {
  /** Time of each point (s), from 0 to the end of the response. */
  timeS: number[];
  /** Energy remaining after that time, in dB re the whole response (0 dB at t = 0), floored. */
  levelDb: number[];
}

/**
 * Schroeder energy decay curve: the energy of the squared response from each time to its end,
 * normalised to 0 dB at t = 0 and floored at `CHART.DECAY_FLOOR_DB`, sampled at `points` evenly spread
 * times (fewer when the response is shorter). Empty for a silent or empty response.
 */
export function energyDecayCurve(samples: Float32Array, sampleRate: number, points: number): DecayCurve {
  const n = samples.length;
  const count = Math.min(Math.floor(points), n);
  if (count < 1 || !(sampleRate > 0)) return { timeS: [], levelDb: [] };
  const index = Array.from({ length: count }, (_, k) => (count === 1 ? 0 : Math.round((k * (n - 1)) / (count - 1))));
  const remaining = new Float64Array(count);
  let sum = 0;
  let k = count - 1;
  for (let i = n - 1; i >= 0; i--) {
    sum += samples[i] * samples[i];
    while (k >= 0 && index[k] === i) remaining[k--] = sum;
  }
  const total = remaining[0];
  if (!(total > 0)) return { timeS: [], levelDb: [] };
  return {
    timeS: index.map((i) => i / sampleRate),
    levelDb: Array.from(remaining, (e) => (e > 0 ? Math.max(CHART.DECAY_FLOOR_DB, 10 * Math.log10(e / total)) : CHART.DECAY_FLOOR_DB)),
  };
}

/** The unit of a time axis that lasts `durationS`: milliseconds below one second, else seconds. */
export function timeAxisUnit(durationS: number): { unit: 's' | 'ms'; perSecond: number } {
  return durationS < 1 ? { unit: 'ms', perSecond: 1000 } : { unit: 's', perSecond: 1 };
}
