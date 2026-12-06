/**
 * Colour scales shared by the viewer overlays and their legends.
 *
 * A scale is a list of stops (CSS tokens named in `COLOR_SCALES`, utils/constants.ts), low to high. The
 * stops are resolved from the tokens at call time (`scaleStops`, browser only) and interpolated linearly:
 * a colour per value for the grid heatmap's vertices (`interpolateStops`), a LUT for the textured field
 * planes (`buildScaleLut`), a CSS gradient for the legends (`scaleGradientCss`).
 */

import { COLOR_SCALES } from '@/utils/constants';
import { getCssColorString } from '@/utils/utils';
import type { ColorScaleId } from '@/types/colorScale';

/** A colour as [r, g, b], each 0-255. */
export type RGB = readonly [number, number, number];

const HEX_RADIX = 16;
const HEX_PAIR = 2;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const BLACK: RGB = [0, 0, 0];

/** `#rrggbb` as RGB; anything else (an unset token, server render) is black. */
export function hexToRgb(hex: string): RGB {
  if (!HEX_COLOR.test(hex)) return BLACK;
  const channel = (i: number) => parseInt(hex.slice(1 + i * HEX_PAIR, 1 + (i + 1) * HEX_PAIR), HEX_RADIX);
  return [channel(0), channel(1), channel(2)];
}

/** The stops of a scale, read from its CSS tokens now (call at render time, never at module load or on the server). */
export function scaleStops(id: ColorScaleId): RGB[] {
  return COLOR_SCALES[id].stops.map((token) => hexToRgb(getCssColorString(token)));
}

/** The colour at `t` (0-1, clamped) on evenly spaced stops, linearly interpolated; channels 0-255, not rounded. */
export function interpolateStops(stops: readonly RGB[], t: number): RGB {
  if (stops.length === 0) return BLACK;
  if (stops.length === 1) return stops[0];
  const segments = stops.length - 1;
  const position = Math.max(0, Math.min(1, t)) * segments;
  const k = Math.min(segments - 1, Math.floor(position));
  const u = position - k;
  const a = stops[k];
  const b = stops[k + 1];
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}

/** A LUT of `size` entries (flat [r,g,b,…], 0-255): entry 0 is the first stop, `size - 1` the last. */
export function buildScaleLut(stops: readonly RGB[], size: number): Uint8Array {
  const lut = new Uint8Array(size * 3);
  for (let i = 0; i < size; i++) {
    const [r, g, b] = interpolateStops(stops, size > 1 ? i / (size - 1) : 0);
    lut[i * 3] = Math.round(r);
    lut[i * 3 + 1] = Math.round(g);
    lut[i * 3 + 2] = Math.round(b);
  }
  return lut;
}

/** A left-to-right CSS gradient through the given colours (any CSS colour strings), evenly spaced. */
export function scaleCssGradient(stopColours: readonly string[]): string {
  return `linear-gradient(to right, ${stopColours.join(', ')})`;
}

/** The legend gradient of a scale: it references the tokens, so it follows them without resolving anything. */
export function scaleGradientCss(id: ColorScaleId): string {
  return scaleCssGradient(COLOR_SCALES[id].stops.map((token) => `var(${token})`));
}
