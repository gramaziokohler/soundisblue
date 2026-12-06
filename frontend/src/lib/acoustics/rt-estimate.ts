/**
 * Reverberation-time estimate per octave band for the bottom-bar meter: the Eyring time of the acoustic
 * region's box with the mean absorption of the assigned materials in each band, before any run has measured it.
 */

import { RT_METER } from '@/utils/constants';
import { boxVolumeSurface, eyringRt60, type RoomBox } from '@/lib/acoustics/hybrid';
import { materialBands } from '@/lib/acoustics/material-list';
import type { RtTarget } from '@/types/acoustics';

/** What the estimate needs of a material: its octave-band coefficients, else its broadband value. */
export interface RtMaterial {
  absorption: number;
  coeffs?: readonly number[];
  center_freqs?: readonly number[];
}

/** Estimated reverberation time (s) of one octave band. */
export interface RtBand {
  hz: number;
  seconds: number;
}

/** Absorption of a material at a band: its coefficient there, else its broadband value. */
function absorptionAt(material: RtMaterial, hz: number): number {
  const coeffs = material.coeffs ?? [];
  const index = materialBands(coeffs, material.center_freqs).indexOf(hz);
  return index >= 0 ? coeffs[index] : material.absorption;
}

/**
 * Eyring reverberation time per band of the region `box`, one entry of `assigned` per assigned object
 * (a plain mean, unassigned objects are not listed). Null without a usable box or without any material.
 */
export function estimateRtBands(
  box: RoomBox | null | undefined,
  assigned: readonly RtMaterial[],
  bands: readonly number[],
): RtBand[] | null {
  const room = boxVolumeSurface(box);
  if (!room || assigned.length === 0) return null;
  return bands.map((hz) => {
    const mean = assigned.reduce((sum, material) => sum + absorptionAt(material, hz), 0) / assigned.length;
    return { hz, seconds: eyringRt60(room, mean) };
  });
}

/** The one number of the button: the mean of the headline bands (500 Hz and 1 kHz); null when neither is present. */
export function rtHeadline(bands: readonly RtBand[]): number | null {
  const values = bands.filter((b) => RT_METER.HEADLINE_BANDS_HZ.includes(b.hz)).map((b) => b.seconds);
  return values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

export function isOutsideTarget(seconds: number, target: RtTarget): boolean {
  return seconds < target.min || seconds > target.max;
}

/** End of the plot's time axis: the highest of the values and the target, rounded up to the axis step. */
export function rtAxisMax(bands: readonly RtBand[], target: RtTarget): number {
  const top = Math.max(target.max, ...bands.map((b) => b.seconds));
  return Math.ceil(top / RT_METER.AXIS_STEP_S - 1e-9) * RT_METER.AXIS_STEP_S;
}

const round = (value: number) => Number(value.toFixed(RT_METER.DECIMALS));

/** The target with one edge set to `value`, kept inside the allowed range and one step away from the other edge. */
export function withTargetEdge(target: RtTarget, edge: 'min' | 'max', value: number): RtTarget {
  const { min: floor, max: ceiling } = RT_METER.TARGET_RANGE_S;
  if (edge === 'min') {
    return { min: round(Math.min(Math.max(value, floor), target.max - RT_METER.TARGET_STEP_S)), max: target.max };
  }
  return { min: target.min, max: round(Math.max(Math.min(value, ceiling), target.min + RT_METER.TARGET_STEP_S)) };
}
