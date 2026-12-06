/**
 * PffdtdGridSpacingSlider — the wave solver's grid resolution as a spacing in millimetres.
 *
 * The cards store points per wavelength (PPW) at the solver's top frequency, which is what keeps
 * the accuracy when that frequency changes; this slider shows and edits it as the cell size
 * h = c / (fmax · PPW). Ticks: the recommended spacing (double-click resets to it), the finest
 * spacing that fits the GPU now (the finer part of the track, which does not fit, is shaded), and
 * the spacing the last run really used.
 *
 * Usage: `<PffdtdGridSpacingSlider fmax={s.fmax} ppw={s.ppw} precision={s.precision} onChange={(ppw) => set('ppw', ppw)} />`
 */

'use client';

import { PFFDTD } from '@/utils/constants';
import {
  gpuLimitZone,
  pffdtdGridSpacing,
  pffdtdPpwForSpacing,
  pffdtdRecommendedPpw,
} from '@/lib/acoustics/pffdtd-grid';
import { formatHz } from '@/lib/acoustics/crossover-band';
import type { PffdtdPrecision } from '@/types/pffdtd';
import { RangeSlider } from '@/components/ui/RangeSlider';
import { useDocHelp } from '@/hooks/useDocHelp';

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
/** Rounding noise (in slider steps) below which a spacing counts as on the step. */
const STEP_EPSILON = 1e-6;
/**
 * The GPU limit spacing c / K (K = fmax · PPW that fits) rounded UP to the slider's step: every
 * value at or right of the tick fits. The max-frequency tick (K / PPW) is the same limit, unrounded.
 */
const ceilMm = (m: number) =>
  Math.ceil((m * MM_PER_M) / PFFDTD.SPACING_STEP_MM - STEP_EPSILON) * PFFDTD.SPACING_STEP_MM;

export function PffdtdGridSpacingSlider({
  fmax, ppw, precision, onChange, disabled = false, modified = false, gpuMaxPpw = null, usedPpw = null, title,
}: PffdtdGridSpacingSliderProps) {
  const docHelp = useDocHelp();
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

  // Finer than the GPU limit does not fit (shaded left of the tick); no limit when everything fits.
  const gpuLimitMm = gpuMaxPpw === null ? null
    : gpuMaxPpw > 0 ? ceilMm(pffdtdGridSpacing(fmax, gpuMaxPpw)) : Infinity;
  const gpu = gpuLimitZone(gpuLimitMm, minMm, maxMm, 'below');
  const markers: Array<{ value: number; label: string }> = [
    { value: recommendedMm, label: 'rec' },
    ...gpu.markers,
  ];
  if (usedPpw !== null) {
    const used = Math.min(Math.max(usedPpw, PFFDTD.PPW_MIN), PFFDTD.PPW_MAX);
    markers.push({ value: spacingMm(used), label: `used ${spacingMm(used).toFixed(0)}` });
  }

  return (
    <RangeSlider
      label="Grid spacing"
      help={docHelp('simulation.wave.ppw')}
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
      shadedRange={gpu.shadedRange}
      // First line is the bold title; the colon-free description follows (a "cells: …" colon would split the title wrongly).
      sliderTitle={[
        'Approximate cell size',
        `A run may refine it slightly so that walls fall on cell faces. `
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
  );
}
