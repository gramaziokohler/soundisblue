/**
 * Reverberation time per octave band for the bottom-bar meter: the Eyring estimate of the acoustic region's
 * box with the mean absorption of the assigned materials in each band, before any run has measured it, or
 * the simulated T30 of the activated card.
 */

import { RT_METER } from '@/utils/constants';
import { boxVolumeSurface, eyringRt60, type RoomBox } from '@/lib/acoustics/hybrid';
import { materialBands } from '@/lib/acoustics/material-list';
import type { BandMetrics } from '@/lib/acoustics/band-metrics';
import type { RtTarget } from '@/types/acoustics';
import type { SourceReceiverIRMapping } from '@/types/audio';
import { gridPointOf } from '@/utils/gridListenerPoints';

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

/**
 * The simulated T30 of a card on the meter's bands: each metric band whose frequency is one of `bands` and
 * that has a T30 (bands without one are left out). Null when no band is left.
 */
export function simulatedRtBands(
  metrics: { frequencies: readonly number[]; values: Pick<BandMetrics['values'], 'T30'> } | null | undefined,
  bands: readonly number[],
): RtBand[] | null {
  if (!metrics) return null;
  const out: RtBand[] = [];
  for (const hz of bands) {
    const seconds = metrics.values.T30[metrics.frequencies.indexOf(hz)];
    if (typeof seconds === 'number' && Number.isFinite(seconds)) out.push({ hz, seconds });
  }
  return out.length > 0 ? out : null;
}

/**
 * The IR mapping without the grid listener points, the listing a ray-tracing grid run's metrics table shows
 * until a point is picked (its room-level rows are the single listeners'). Undefined stays undefined.
 */
export function withoutGridPoints(mapping: SourceReceiverIRMapping | undefined): SourceReceiverIRMapping | undefined {
  if (!mapping) return mapping;
  const out: SourceReceiverIRMapping = {};
  for (const [sourceId, receivers] of Object.entries(mapping)) {
    const kept = Object.fromEntries(Object.entries(receivers).filter(([receiverId]) => !gridPointOf(receiverId)));
    if (Object.keys(kept).length) out[sourceId] = kept;
  }
  return out;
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
