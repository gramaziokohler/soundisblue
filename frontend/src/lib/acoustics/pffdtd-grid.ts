/**
 * Small PFFDTD grid helpers shared by the wave-based card UI.
 *
 * The backend plans the real grid (utils/pffdtd_grid.py, which may round h to
 * align walls); these are the frontend estimates shown while editing.
 */

import { PFFDTD } from '@/utils/constants';
import type { PffdtdPrecision } from '@/types/pffdtd';

/** Grid spacing estimate h = c / (fmax · PPW) in metres. */
export function pffdtdGridSpacing(fmax: number, ppw: number): number {
  return PFFDTD.SPEED_OF_SOUND / (fmax * ppw);
}

/**
 * "about 28.6 mm (12 points per wavelength)": a card's grid as its settings summaries show it.
 * "about": the backend may refine the spacing to align walls (plan_grid).
 */
export function formatGridSpacing(fmax: number, ppw: number): string {
  return `about ${(pffdtdGridSpacing(fmax, ppw) * 1000).toFixed(1)} mm (${Math.round(ppw * 10) / 10} points per wavelength)`;
}

/** Points per wavelength at `fmax` of a grid of spacing `h` (metres), kept inside the solver's range. */
export function pffdtdPpwForSpacing(fmax: number, h: number): number {
  const ppw = PFFDTD.SPEED_OF_SOUND / (fmax * h);
  return Math.round(Math.min(Math.max(ppw, PFFDTD.PPW_MIN), PFFDTD.PPW_MAX) * 100) / 100;
}

/**
 * Recommended points per wavelength at `fmax`: PFFDTD.RECOMMENDED_PPW, lowered in single precision
 * (not below RECOMMENDED_PPW_MIN) so the spacing stays at SINGLE_MIN_SPACING_M or coarser.
 */
export function pffdtdRecommendedPpw(fmax: number, precision: PffdtdPrecision): number {
  if (precision !== 'single') return PFFDTD.RECOMMENDED_PPW;
  const singleLimit = PFFDTD.SPEED_OF_SOUND / (fmax * PFFDTD.SINGLE_MIN_SPACING_M);
  return Math.min(PFFDTD.RECOMMENDED_PPW, Math.max(PFFDTD.RECOMMENDED_PPW_MIN, Math.floor(singleLimit * 10) / 10));
}

/**
 * Grid size and GPU memory of one run over a box (the acoustic region), as the backend plans it
 * (plan_grid): ceil(extent / h) + halo cells per axis.
 */
export function pffdtdGridEstimate(
  extents: [number, number, number],
  h: number,
  precision: PffdtdPrecision,
): { nodes: number; bytes: number } {
  const nodes = extents.reduce((n, l) => n * (Math.ceil(Math.max(l, 0) / h) + PFFDTD.GRID_PADDING_CELLS), 1);
  return { nodes, bytes: nodes * PFFDTD.BYTES_PER_NODE[precision] };
}

/** Bisection steps of pffdtdMaxGridProduct: the product is found to 2^-40 of its search range. */
const MAX_PRODUCT_BISECTIONS = 40;

/**
 * The largest fmax · PPW whose grid over this box fits `availableBytes` of GPU memory. The grid
 * spacing is h = c / (fmax · PPW), so memory depends on that product alone: one GPU limit links
 * the max frequency (or the hybrid's crossover) and the points per wavelength. The node count only
 * grows with the product, so it is found by bisection over the same estimate as pffdtdGridEstimate
 * (the cube-root PPW reduction of the BRAS benchmark's _plan_domain solves the same fit by steps).
 * Infinity when even the finest grid of the sliders fits; 0 when not even the padding fits.
 */
export function pffdtdMaxGridProduct(
  extents: [number, number, number],
  precision: PffdtdPrecision,
  availableBytes: number,
): number {
  const fits = (product: number) =>
    pffdtdGridEstimate(extents, PFFDTD.SPEED_OF_SOUND / product, precision).bytes <= availableBytes;
  let hi = PFFDTD.FMAX_MAX * PFFDTD.PPW_MAX;
  if (fits(hi)) return Infinity;
  let lo = 0;
  for (let i = 0; i < MAX_PRODUCT_BISECTIONS; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * The part of a slider whose grid does not fit the GPU: a "GPU max" tick at `limit` and the range
 * past it, shaded. `side` says where the grid grows: 'above' for the max frequency and the points
 * per wavelength (a higher value is a finer grid), 'below' for the grid spacing (a smaller value is
 * a finer grid). Nothing when the limit is unknown or the whole range fits; a limit outside the
 * range on the side that does not fit shades the whole slider (no setting fits).
 */
export function gpuLimitZone(
  limit: number | null,
  min: number,
  max: number,
  side: 'above' | 'below',
): { markers: Array<{ value: number; label: string; tone: 'limit' }>; shadedRange?: { from: number; to: number } } {
  if (limit === null || Number.isNaN(limit)) return { markers: [] };
  if (side === 'above') {
    if (limit >= max) return { markers: [] };
    const at = Math.max(limit, min);
    return { markers: [{ value: at, label: PFFDTD.GPU_MAX_MARKER_LABEL, tone: 'limit' }], shadedRange: { from: at, to: max } };
  }
  if (limit <= min) return { markers: [] };
  const at = Math.min(limit, max);
  return { markers: [{ value: at, label: PFFDTD.GPU_MAX_MARKER_LABEL, tone: 'limit' }], shadedRange: { from: min, to: at } };
}

const gbText = (bytes: number) => `${(bytes / 1e9).toFixed(bytes < 1e9 ? 2 : 1)} GB`;

/**
 * The error shown when a wave grid of spacing `h` over the acoustic region's box does not fit the
 * GPU memory a wave solve can use now; null when it fits or either is unknown.
 */
export function waveGpuWarning(
  extents: [number, number, number] | null,
  h: number | null,
  precision: PffdtdPrecision,
  availableBytes: number | null,
): string | null {
  if (!extents || h === null || availableBytes === null) return null;
  const { bytes } = pffdtdGridEstimate(extents, h, precision);
  if (bytes <= availableBytes) return null;
  return `The grid needs ${gbText(bytes)} of GPU memory, ${gbText(availableBytes)} available`
    + (precision === 'double' ? ': switch to single precision, or lower' : ': lower')
    + ' the max frequency or use a coarser grid spacing.';
}
