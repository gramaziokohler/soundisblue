/**
 * IR energy helpers — the single definition of a "Low energy" IR, shared by the
 * IR list badge (ImpulseResponseUpload) and the averaged simulation metrics
 * (acousticMetrics), so both always agree on which IRs are tagged.
 *
 * A band-limited IR (a wave-based run stops at its fmax) has a lower peak than a full-band IR
 * with the same level in every band: an impulse limited to B Hz peaks at B / Nyquist of the
 * full-band impulse (−27.6 dB for 1 kHz at 48 kHz). The check therefore scales its peak back
 * to the full-band equivalent first.
 */

import { AUDIO_SAMPLE_RATE, IR_LOW_ENERGY_THRESHOLD } from '@/utils/constants';

/** Peak ratio full-band / band-limited: Nyquist / band limit (1 without a limit). */
function bandLimitPeakRatio(bandLimitHz: number | null | undefined, sampleRate?: number): number {
  const nyquist = (sampleRate && sampleRate > 0 ? sampleRate : AUDIO_SAMPLE_RATE) / 2;
  return bandLimitHz && bandLimitHz > 0 && bandLimitHz < nyquist ? nyquist / bandLimitHz : 1;
}

/** How many dB lower a band-limited IR peaks than its full-band equivalent. */
export function bandLimitPeakDropDb(bandLimitHz: number | null | undefined, sampleRate?: number): number {
  return 20 * Math.log10(bandLimitPeakRatio(bandLimitHz, sampleRate));
}

/** True when a peak amplitude marks a low-energy / silent IR: non-finite or non-positive
 *  values (a negative value means the peak is stored/displayed in dB, e.g. -89.9 dB) or a
 *  full-band-equivalent amplitude below IR_LOW_ENERGY_THRESHOLD. */
export function isLowEnergyPeak(
  peak: number | null | undefined,
  bandLimitHz?: number | null,
  sampleRate?: number,
): boolean {
  if (peak === undefined || peak === null) return false;
  if (!Number.isFinite(peak) || peak <= 0) return true;
  return peak * bandLimitPeakRatio(bandLimitHz, sampleRate) < IR_LOW_ENERGY_THRESHOLD;
}

/** Low-energy check from IR metadata alone (server `peak_amplitude`, no audio download). */
export function isLowEnergyIR(
  meta: { peak_amplitude?: number; peakAmplitude?: number; band_limit_hz?: number | null; sampleRate?: number } | null | undefined,
): boolean {
  return isLowEnergyPeak(meta?.peak_amplitude ?? meta?.peakAmplitude, meta?.band_limit_hz, meta?.sampleRate);
}
