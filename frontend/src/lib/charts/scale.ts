/**
 * Pure axis maths of the result charts (BandChart, ResponsePlot): a linear scale, "nice" tick
 * values for an axis, and the nearest data index for a pointer position.
 */

import { CHART } from '@/utils/constants';

/** Maps `domain` linearly onto `range` (either may run downwards); a zero-width domain maps to the range start. */
export function linearScale(domain: readonly [number, number], range: readonly [number, number]): (v: number) => number {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const span = d1 - d0;
  if (span === 0) return () => r0;
  return (v) => r0 + ((v - d0) / span) * (r1 - r0);
}

export interface NiceAxis {
  /** Tick values, ascending, spanning [lo, hi]. */
  ticks: number[];
  /** The axis range: the first and last tick. */
  lo: number;
  hi: number;
  /** Distance between two ticks. */
  step: number;
  /** Decimals that print every tick exactly. */
  decimals: number;
}

const STEP_MANTISSAS = [1, 2, 5] as const;

/**
 * Ticks at 1, 2 or 5 times a power of ten that cover [min, max] with at most `maxTicks` of them
 * (the smallest such step). A zero-width range is widened so the axis never collapses.
 */
export function niceTicks(min: number, max: number, maxTicks: number = CHART.MAX_TICKS): NiceAxis {
  let lo = Math.min(min, max);
  let hi = Math.max(min, max);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0;
    hi = 1;
  }
  if (hi === lo) {
    const pad = lo === 0 ? 1 : Math.abs(lo) * 0.5;
    lo -= pad;
    hi += pad;
  }
  const rough = (hi - lo) / Math.max(1, maxTicks - 1);
  const magnitude = Math.floor(Math.log10(rough));
  for (let exp = magnitude; ; exp++) {
    for (const mantissa of STEP_MANTISSAS) {
      const step = mantissa * 10 ** exp;
      const first = Math.floor(lo / step + 1e-9);
      const last = Math.ceil(hi / step - 1e-9);
      if (last - first + 1 > maxTicks) continue;
      const decimals = Math.max(0, -exp);
      const ticks = Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toFixed(decimals)));
      return { ticks, lo: ticks[0], hi: ticks[ticks.length - 1], step, decimals };
    }
  }
}

/**
 * Index of the data point nearest to `x`, for `count` points spread evenly from `x0` (index 0) to
 * `x1` (last index); clamped to the data. 0 for a single point or a zero-width span.
 */
export function nearestIndex(x: number, x0: number, x1: number, count: number): number {
  if (count <= 1 || x1 === x0) return 0;
  const i = Math.round(((x - x0) / (x1 - x0)) * (count - 1));
  return Math.min(count - 1, Math.max(0, i));
}
