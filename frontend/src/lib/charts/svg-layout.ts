/**
 * Pure SVG layout of the result charts: a polyline path that breaks at missing values and the
 * rectangles of grouped bars (one group per band, one bar per series).
 */

import { CHART } from '@/utils/constants';

export interface PathPoint {
  x: number;
  /** null, undefined or non-finite leaves a gap in the line. */
  y: number | null | undefined;
}

const round1 = (n: number) => Number(n.toFixed(1));

/**
 * SVG path data of a polyline through `points`; a missing value ends the current stroke and the next
 * valid point starts a new one. A lone point between two gaps is drawn as a zero-length stroke, which
 * the round line caps show as a dot.
 */
export function linePath(points: readonly PathPoint[]): string {
  let d = '';
  let segmentLength = 0;
  const closeSegment = () => {
    if (segmentLength === 1) d += 'h0';
    segmentLength = 0;
  };
  for (const { x, y } of points) {
    if (y == null || !Number.isFinite(y) || !Number.isFinite(x)) {
      closeSegment();
      continue;
    }
    d += `${segmentLength > 0 ? 'L' : 'M'}${round1(x)} ${round1(y)}`;
    segmentLength++;
  }
  closeSegment();
  return d;
}

export interface BarRect {
  /** Index of the band (group) the bar belongs to. */
  band: number;
  /** Index of the series within the group. */
  series: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GroupedBarsInput {
  /** `values[series][band]`; null, undefined or non-finite draws no bar. */
  values: ReadonlyArray<ReadonlyArray<number | null | undefined>>;
  /** Horizontal extent of the plot; its width is split into one equal cell per band. */
  x0: number;
  x1: number;
  /** Maps a value to its y coordinate. */
  yOf: (value: number) => number;
  /** y coordinate of the zero line the bars grow from. */
  baseline: number;
}

/**
 * Rectangles of grouped bars, one group per band centred in its cell. A bar is `CHART.MIN_BAR_WIDTH`
 * to `CHART.MAX_BAR_WIDTH` wide (the minimum wins in a very narrow plot, so a group may then spill into
 * the free margin of its cell), and at least 1 px high so a zero still shows.
 */
export function groupedBars({ values, x0, x1, yOf, baseline }: GroupedBarsInput): BarRect[] {
  const seriesCount = values.length;
  const bandCount = Math.max(0, ...values.map((v) => v.length));
  if (seriesCount === 0 || bandCount === 0) return [];
  const cell = (x1 - x0) / bandCount;
  const room = cell * CHART.GROUP_FILL - CHART.BAR_GAP * (seriesCount - 1);
  // The minimum never makes a group wider than its cell (four series in a narrow plot).
  const fit = (cell - CHART.BAR_GAP * (seriesCount - 1)) / seriesCount;
  const width = Math.min(CHART.MAX_BAR_WIDTH, Math.max(Math.min(CHART.MIN_BAR_WIDTH, fit), room / seriesCount));
  const groupWidth = width * seriesCount + CHART.BAR_GAP * (seriesCount - 1);
  const bars: BarRect[] = [];
  for (let band = 0; band < bandCount; band++) {
    const left = x0 + cell * (band + 0.5) - groupWidth / 2;
    for (let series = 0; series < seriesCount; series++) {
      const value = values[series][band];
      if (value == null || !Number.isFinite(value)) continue;
      const y = yOf(value);
      bars.push({
        band,
        series,
        x: left + series * (width + CHART.BAR_GAP),
        y: Math.min(y, baseline),
        width,
        height: Math.max(1, Math.abs(y - baseline)),
      });
    }
  }
  return bars;
}
