/**
 * The scenario a sound or speech generation belongs to: `scenario_id` of `POST /api/generate-sounds` and
 * `POST /api/generate-tts`. A free account's request without it is refused, so every request of a scene sends it:
 * the first generation, a regenerated card or variant, a re-run, a crowd bed, a duplicated scene, and the same after
 * a refresh or a reopened project (both ids are saved with the scene).
 *
 * The scene the card sits in now wins (its parent scenario card's `scenarioId`): a card moved to another scene, or
 * added by hand inside one, belongs to that scene. Otherwise the scenario that wrote the card
 * (`scenarioSource.scenarioId`). An empty id means the scenario was never saved: no scenario.
 */

import type { SoundGenerationConfig } from '@/types';

/** What is read of an analysis (usage) card. */
export interface UsageCardLike {
  type: string;
  scenarioId?: string | null;
}

type SoundCardLike = Pick<SoundGenerationConfig, 'parentUsageOriginalIndex' | 'scenarioSource'>;

const present = (id: string | null | undefined): string | null => (id ? id : null);

export function scenarioIdOfSound(config: SoundCardLike, usageCards: readonly (UsageCardLike | undefined)[]): string | null {
  const parentIndex = config.parentUsageOriginalIndex;
  // Negative indices link to an audio context card, never to a scenario.
  const parent = parentIndex !== undefined && parentIndex >= 0 ? usageCards[parentIndex] : undefined;
  const fromParent = parent?.type === 'scenario' ? present(parent.scenarioId) : null;
  return fromParent ?? present(config.scenarioSource?.scenarioId);
}

/** The one scenario every card of a request belongs to; null when none does or when they differ. */
export function scenarioIdOfBatch(
  configs: readonly SoundCardLike[],
  usageCards: readonly (UsageCardLike | undefined)[],
): string | null {
  const ids = new Set(configs.map((config) => scenarioIdOfSound(config, usageCards)));
  if (ids.size !== 1) return null;
  const [only] = ids;
  return only;
}

/**
 * Card indices split into one group per scenario (cards of no scenario together), in the order they come.
 * One request may name one scenario only, so a batch across scenes becomes one request per scene.
 */
export function groupByScenario(
  indices: readonly number[],
  configs: readonly SoundCardLike[],
  usageCards: readonly (UsageCardLike | undefined)[],
): number[][] {
  const groups = new Map<string | null, number[]>();
  for (const index of indices) {
    const config = configs[index];
    if (!config) continue;
    const key = scenarioIdOfSound(config, usageCards);
    const group = groups.get(key);
    if (group) group.push(index);
    else groups.set(key, [index]);
  }
  return [...groups.values()];
}
