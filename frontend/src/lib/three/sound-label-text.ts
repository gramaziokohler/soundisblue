/** The text shown on a sound's 3D label: a short name, and a plain number when one sound has several spheres. */

import { SOUND_LABEL } from '@/utils/constants';

/**
 * Cut a name to its first words, ending with one ellipsis character when words were dropped.
 * @param name - The sound's name
 */
export function shortSoundName(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length <= SOUND_LABEL.MAX_NAME_WORDS) return words.join(' ');
  return `${words.slice(0, SOUND_LABEL.MAX_NAME_WORDS).join(' ')}${SOUND_LABEL.ELLIPSIS}`;
}

/**
 * The displayed label text. The internal position id (`.pos<N>`) never shows: a sound with several spheres is
 * told apart by a plain number after its name, from the second one on ("fabric", "fabric 2", "fabric 3").
 * @param name - The sound's name (or its id when it has none)
 * @param positionNumber - 1-based number of the sphere among those of the same sound; omit for a single one
 */
export function formatSoundLabelText(name: string, positionNumber?: number): string {
  const base = shortSoundName(name);
  return positionNumber !== undefined && positionNumber > 1 ? `${base} ${positionNumber}` : base;
}
