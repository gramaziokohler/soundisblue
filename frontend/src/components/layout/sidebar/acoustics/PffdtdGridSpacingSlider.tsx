/**
 * PffdtdGridSpacingSlider — the wave solver's grid resolution as a spacing in millimetres.
 *
 * The cards store points per wavelength (PPW) at the solver's top frequency, which is what keeps
 * the accuracy when that frequency changes; this slider shows and edits it as the cell size
 * h = c / (fmax · PPW). Ticks: the recommended spacing (double-click resets to it), the finest
 * spacing that fits the GPU now, and the spacing the last run really used. The line under it says
 * what the spacing means: points per wavelength and the grid's sound-speed error at fmax.
 *
 * Usage: `<PffdtdGridSpacingSlider fmax={s.fmax} ppw={s.ppw} precision={s.precision} onChange={(ppw) => set('ppw', ppw)} />`
 */

'use client';

import { PFFDTD } from '@/utils/constants';
import {
  pffdtdDispersionErrorPercent,
  pffdtdGridSpacing,
  pffdtdPpwForSpacing,
  pffdtdRecommendedPpw,
} from '@/lib/acoustics/pffdtd-grid';
import { formatHz } from '@/lib/acoustics/crossover-band';
import type { PffdtdPrecision } from '@/types/pffdtd';
import { RangeSlider } from '@/components/ui/RangeSlider';

interface PffdtdGridSpacingSliderProps {
  /** The solver's top frequency (Hz): the card's max frequency, or the hybrid's wave band top. */
  fmax: number;
  ppw: number;
  precision: PffdtdPrecision;
  /** Receives the new points per wavelength. */
  onChange: (ppw: number) => void;
  disabled?: boolean;
  modified?: boolean;
  /** Largest PPW whose grid fits the GPU memory free now (null = unknown, Infinity = all fit). */
  gpuMaxPpw?: number | null;
  /** PPW the running / last simulation really used when it differs from the card's. */
  usedPpw?: number | null;
  /** Extra tooltip lines (GPU limit, used values). */
  title?: string;
}

const MM_PER_M = 1000;
const toMm = (m: number) => Math.round((m * MM_PER_M) / PFFDTD.SPACING_STEP_MM) * PFFDTD.SPACING_STEP_MM;

export function PffdtdGridSpacingSlider({
  fmax, ppw, precision, onChange, disabled = false, modified = false, gpuMaxPpw = null, usedPpw = null, title,
}: PffdtdGridSpacingSliderProps) {
  const spacingMm = (p: number) => toMm(pffdtdGridSpacing(fmax, p));
  const minMm = spacingMm(PFFDTD.PPW_MAX);
  const maxMm = spacingMm(PFFDTD.PPW_MIN);
  const recommendedPpw = pffdtdRecommendedPpw(fmax, precision);
  const recommendedMm = spacingMm(recommendedPpw);
  // The recommended tick stores the recommended PPW itself, not the one of its rounded spacing.
  const ppwForMm = (mm: number) =>
    Math.abs(mm - recommendedMm) < PFFDTD.SPACING_STEP_MM / 2 ? recommendedPpw : pffdtdPpwForSpacing(fmax, mm / MM_PER_M);
  const recommendedTooFineForSingle = precision === 'single'
    && pffdtdGridSpacing(fmax, recommendedPpw) < PFFDTD.SINGLE_MIN_SPACING_M;
  const error = pffdtdDispersionErrorPercent(ppw);

  const markers: Array<{ value: number; label: string; tone: 'primary' | 'warning' | 'error' }> = [
    { value: recommendedMm, label: 'recommended', tone: 'primary' },
  ];
  if (gpuMaxPpw !== null && Number.isFinite(gpuMaxPpw) && gpuMaxPpw < PFFDTD.PPW_MAX) {
    // finer than this does not fit; a limit coarser than the range is pinned to its coarse end
    markers.push({ value: spacingMm(Math.max(gpuMaxPpw, PFFDTD.PPW_MIN)), label: PFFDTD.GPU_MAX_MARKER_LABEL, tone: 'error' });
  }
  if (usedPpw !== null) {
    const used = Math.min(Math.max(usedPpw, PFFDTD.PPW_MIN), PFFDTD.PPW_MAX);
    markers.push({ value: spacingMm(used), label: `used ${spacingMm(used).toFixed(0)}`, tone: 'warning' });
  }

  return (
    <div className="card-stack--tight">
      <RangeSlider
        label="Grid spacing"
        unit="mm"
        modified={modified}
        value={spacingMm(ppw)}
        min={minMm}
        max={maxMm}
        step={PFFDTD.SPACING_STEP_MM}
        onChange={(mm) => onChange(ppwForMm(mm))}
        disabled={disabled}
        defaultValue={recommendedMm}
        markers={markers}
        sliderTitle={[
          `Approximate size of the solver's cells: a run may refine it slightly so that walls fall on cell faces. `
            + `Recommended: ${recommendedMm.toFixed(1)} mm at ${formatHz(fmax)} `
            + `(${recommendedPpw} points per wavelength): enough for decay times, clarity, levels and listening. `
            + `Finer costs 16× the time per halving. Comparing waveforms sample by sample needs about `
            + `${spacingMm(PFFDTD.PHASE_ACCURATE_PPW).toFixed(1)} mm (${PFFDTD.PHASE_ACCURATE_PPW} points per wavelength).`,
          recommendedTooFineForSingle
            ? `At ${formatHz(fmax)} the recommended spacing is finer than ${(PFFDTD.SINGLE_MIN_SPACING_M * MM_PER_M).toFixed(0)} mm: use double precision.`
            : undefined,
          title,
        ].filter(Boolean).join('\n')}
      />
      <span className="text-xxs text-secondary-hover">
        {ppw.toFixed(ppw < 20 ? 1 : 0)} points per wavelength at {formatHz(fmax)} · sound-speed error ≤ {error.toFixed(error < 0.1 ? 2 : 1)} %
      </span>
    </div>
  );
}
