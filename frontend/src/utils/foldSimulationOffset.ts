/** Unlinking a sound keeps what the simulation heard: the sphere moves to where the sound is simulated. */

import { promptMatchesCard, useSoundscapeStore } from '@/store';
import { simulatedSoundPosition } from '@/utils/positionKey';

/**
 * Move every sound of a card that has a simulation offset to position + offset (and drop the offset), so that
 * detaching the link afterwards leaves the sphere where the simulation placed it and the next run is unchanged.
 * Synchronous and per sound id, so the user's click stays one undo step.
 */
export function foldSimulationOffsetIntoPosition(cardIndex: number): void {
  const { generatedSounds, patchSoundEvent } = useSoundscapeStore.getState();
  for (const sound of generatedSounds) {
    if (!sound.simulation_offset || !promptMatchesCard(sound.prompt_index, cardIndex)) continue;
    patchSoundEvent(sound.id, { position: simulatedSoundPosition(sound), simulation_offset: undefined });
  }
}
