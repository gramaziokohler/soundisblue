/**
 * How many directional sources a simulation run would send: the same sounds the card's run builds its
 * source-listener pairs from (AcousticsSection `activeSoundscapeData` → buildCardGeometryRequest).
 */

import { audibleSoundsInScene, type MuteSoloGroups, type MuteSoloSound } from '@/lib/audio/utils/mute-solo';
import { groupSimulationSources, isOmniDirectivity, type GroupableSound } from '@/utils/positionKey';

type SceneCards = Parameters<typeof audibleSoundsInScene>[1];

type DirectionalSound = GroupableSound & MuteSoloSound & { copy_index?: number };

interface DirectionalSourceInputs {
  sounds: ReadonlyArray<DirectionalSound>;
  /** Sound cards (scene membership of each prompt). */
  cards: SceneCards;
  activeSoundParentIndex: number | null | undefined;
  mutedSounds: ReadonlySet<string>;
  soloedSounds: ReadonlySet<string>;
  /** Scene-group mute / solo (null = none). */
  muteSoloGroups: MuteSoloGroups | null;
  selectedVariants: Record<number, number>;
}

/**
 * Directional sources of a run: sounds of the active sound scene that are not muted (or left out
 * by a solo), one per prompt (its selected variant), grouped into simulated sources by position and
 * directivity; omnidirectional ones do not count.
 */
export function countDirectionalSimulationSources(inputs: DirectionalSourceInputs): number {
  const audible = audibleSoundsInScene(
    inputs.sounds, inputs.cards, inputs.activeSoundParentIndex, inputs.mutedSounds, inputs.soloedSounds,
    inputs.muteSoloGroups,
  );
  const { sourceDirectivities } = groupSimulationSources(audible, inputs.selectedVariants);
  return [...sourceDirectivities.values()].filter((d) => !isOmniDirectivity(d)).length;
}
