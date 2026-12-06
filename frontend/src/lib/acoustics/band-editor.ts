/**
 * Pure helpers of the absorption band editor (BandEditor): value <-> graph position, clamping to
 * the coefficient range and step, and the keys that nudge a focused point.
 */

import { CUSTOM_MATERIAL } from '@/utils/constants';

const STEP = CUSTOM_MATERIAL.COEFF_STEP;
const COARSE_STEP = STEP * 10;
/** Digits kept after snapping, so 0.07 does not become 0.07000000000000001. */
const SNAP_DECIMALS = 4;

/** Value limited to the coefficient range and snapped to its step. */
export function clampBand(value: number): number {
  if (!Number.isFinite(value)) return CUSTOM_MATERIAL.COEFF_MIN;
  const snapped = Math.round(value / STEP) * STEP;
  return Number(Math.min(CUSTOM_MATERIAL.COEFF_MAX, Math.max(CUSTOM_MATERIAL.COEFF_MIN, snapped)).toFixed(SNAP_DECIMALS));
}

/** y of a value in a plot whose value 1 sits at `top` and value 0 at `bottom`. */
export function yFromValue(value: number, top: number, bottom: number): number {
  const range = CUSTOM_MATERIAL.COEFF_MAX - CUSTOM_MATERIAL.COEFF_MIN;
  return bottom - ((value - CUSTOM_MATERIAL.COEFF_MIN) / range) * (bottom - top);
}

/** Value at a plot y (same frame as `yFromValue`), clamped and snapped. */
export function valueFromY(y: number, top: number, bottom: number): number {
  const range = CUSTOM_MATERIAL.COEFF_MAX - CUSTOM_MATERIAL.COEFF_MIN;
  return clampBand(CUSTOM_MATERIAL.COEFF_MIN + ((bottom - y) / (bottom - top)) * range);
}

/** x of band `index` of `count`, spread evenly between `left` and `right`. */
export function bandX(index: number, count: number, left: number, right: number): number {
  return count <= 1 ? (left + right) / 2 : left + (index * (right - left)) / (count - 1);
}

/** Plot y of a pointer, from the element's screen box scaled to the plot's own units. */
export function plotYFromClient(clientY: number, boxTop: number, boxHeight: number, plotHeight: number): number {
  return boxHeight > 0 ? ((clientY - boxTop) * plotHeight) / boxHeight : 0;
}

/** New value for a key pressed on a focused point, or null when the key does nothing. */
export function nudgeBand(value: number, key: string): number | null {
  switch (key) {
    case 'ArrowUp':
    case 'ArrowRight':
      return clampBand(value + STEP);
    case 'ArrowDown':
    case 'ArrowLeft':
      return clampBand(value - STEP);
    case 'PageUp':
      return clampBand(value + COARSE_STEP);
    case 'PageDown':
      return clampBand(value - COARSE_STEP);
    case 'Home':
      return CUSTOM_MATERIAL.COEFF_MIN;
    case 'End':
      return CUSTOM_MATERIAL.COEFF_MAX;
    default:
      return null;
  }
}

/** `values` with the band at `index` replaced. */
export function withBand(values: readonly number[], index: number, value: number): number[] {
  return values.map((v, i) => (i === index ? value : v));
}
