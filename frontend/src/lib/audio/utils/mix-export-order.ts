/** Ambisonic order of the "Ambisonics" timeline mix export. */

import { AudioMode, type AmbisonicOrder } from '@/types/audio';
import { AMBISONIC } from '@/utils/constants';

/** 0 = the active IR is mono or stereo: there is no ambisonic field to export. */
export type MixExportOrder = 0 | AmbisonicOrder;

/**
 * Order the timeline mix is exported at. With a simulation (or imported IR)
 * active, the order of its IRs: 4 ch → 1st, 9 ch → 2nd, 16 ch → 3rd. Anechoic
 * and Resonance encode the sources themselves, so they export 3rd order. An IR
 * mode whose channel count is not known yet also falls back to 3rd order.
 */
export function mixExportOrder(mode: AudioMode, irChannelCount: number): MixExportOrder {
  if (mode !== AudioMode.AMBISONIC_IR || !(irChannelCount > 0)) return AMBISONIC.ORDER.TOA;
  const order = Math.floor(Math.sqrt(irChannelCount)) - 1;
  return Math.max(0, Math.min(AMBISONIC.ORDER.TOA, order)) as MixExportOrder;
}

/** A rendered timeline mix (the dry stems are not one). */
export type MixExportFormat = 'mono' | 'binaural' | 'ambisonic';

/**
 * Listening gain (dB) applied to an exported mix. Mono and binaural take the scene listening
 * gain like live playback, before their post limiter. A raw ambisonic export has no limiter
 * and is written as 24-bit integers, so a gain of +20 dB would clip it: it stays at its own
 * level, to be decoded and levelled downstream (the dry-stem manifest still publishes the gain).
 */
export function mixExportListeningGainDb(format: MixExportFormat, listeningGainDb: number | undefined): number {
  return format === 'ambisonic' ? 0 : (listeningGainDb ?? 0);
}

/** Short name used in menu labels and file names. */
export const MIX_EXPORT_ORDER_LABEL: Record<AmbisonicOrder, { short: string; ordinal: string }> = {
  1: { short: 'foa', ordinal: '1st' },
  2: { short: 'soa', ordinal: '2nd' },
  3: { short: 'toa', ordinal: '3rd' },
};
