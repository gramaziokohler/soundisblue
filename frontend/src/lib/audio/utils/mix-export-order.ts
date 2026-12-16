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

/** Short name used in menu labels and file names. */
export const MIX_EXPORT_ORDER_LABEL: Record<AmbisonicOrder, { short: string; ordinal: string }> = {
  1: { short: 'foa', ordinal: '1st' },
  2: { short: 'soa', ordinal: '2nd' },
  3: { short: 'toa', ordinal: '3rd' },
};
