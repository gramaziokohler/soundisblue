/**
 * Global (non-spatial) sources
 *
 * Only room tone without an origin plays global: every background sound that
 * comes from somewhere (a grille, a window, a machine) is a positioned source
 * (GLOBAL_SOURCE.DEFAULT_ENABLED is off). A global bed plays in the DAW mix
 * without direction or distance attenuation, but still goes through the room
 * (IR convolution / Resonance room).
 *
 * Level: a global room tone's level is dB(A) in the room, the same for every
 * listener. In the ambisonic modes it is encoded omnidirectionally: only the W
 * channel carries signal, scaled by GLOBAL_SOURCE.OMNI_LEVEL_GAIN so it is as
 * loud as the same sound placed as a point source at the 1 m reference distance.
 * With an IR, the W filter is first scaled to unit energy (`toOmniFilter`), so
 * the pair IR adds the room's colour and reverb but not its level, which would
 * change with the listener.
 * The bus stays ACN/SN3D, so binaural and the multichannel send both get it.
 *
 * Global rendering never touches the stored source position: switching back to
 * spatial re-encodes from the position the sphere still holds.
 */

import type { AmbisonicOrder } from '@/types/audio';
import { GLOBAL_SOURCE, normalizeSoundCategory } from '@/utils/constants';
import type { AmbisonicGainEncoder } from './ambisonic-utils';

/** True for sound categories that can play as global sources (background beds). */
export function isGlobalSoundCategory(category?: string | null): boolean {
  return normalizeSoundCategory(category) === 'background';
}

/**
 * Whether a card plays as a global bed: background cards only, following the
 * card's own toggle (`global_playback`, unset = GLOBAL_SOURCE.DEFAULT_ENABLED).
 */
export function isConfigGlobal(config: { category?: string | null; global_playback?: boolean }): boolean {
  return isGlobalSoundCategory(config.category)
    && (config.global_playback ?? GLOBAL_SOURCE.DEFAULT_ENABLED);
}

/** W gain for an omni encoding at `order` (see GLOBAL_SOURCE.OMNI_LEVEL_GAIN). */
export function omniLevelGain(order: AmbisonicOrder): number {
  return GLOBAL_SOURCE.OMNI_LEVEL_GAIN[order];
}

/** Ambisonic order implied by an ACN channel count ((order + 1)² channels). */
function orderFromChannelCount(channels: number): AmbisonicOrder {
  const order = Math.round(Math.sqrt(channels)) - 1;
  return (order >= 3 ? 3 : order <= 1 ? 1 : 2) as AmbisonicOrder;
}

/**
 * Overwrite an encoder's gains with an omni encoding: W = omni level gain,
 * every directional channel 0. Use it instead of `setDirection()` for a
 * global source.
 */
export function applyOmniToEncoder(encoder: AmbisonicGainEncoder, order: AmbisonicOrder): void {
  encoder.gainNodes[0].gain.value = omniLevelGain(order);
  for (let ch = 1; ch < encoder.gainNodes.length; ch++) {
    encoder.gainNodes[ch].gain.value = 0;
  }
}

/**
 * Omni version of an ambisonic (ACN/SN3D) filter for a global source: keeps the
 * W channel — the room's omnidirectional response, reverb included — scaled to
 * unit energy (Σ w² = 1) and then by the omni level gain, and zeroes the
 * directional channels. Unit energy makes the bed play at its own level in the
 * room whatever the listener (a white-ish signal keeps its power through it); the
 * omni gain matches the anechoic modes' W. A silent filter (muted source) stays
 * silent. Channel count is unchanged so the same convolver order accepts it.
 */
export function toOmniFilter(context: BaseAudioContext, filter: AudioBuffer): AudioBuffer {
  const omni = context.createBuffer(filter.numberOfChannels, filter.length, filter.sampleRate);
  const source = filter.getChannelData(0);
  let energy = 0;
  for (let i = 0; i < source.length; i++) energy += source[i] * source[i];
  if (!(energy > 0)) return omni;
  const gain = omniLevelGain(orderFromChannelCount(filter.numberOfChannels)) / Math.sqrt(energy);
  const target = omni.getChannelData(0);
  for (let i = 0; i < source.length; i++) target[i] = source[i] * gain;
  return omni;
}
