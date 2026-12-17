/**
 * The analysis (usage) cards as the sound store sees them, to name the scenario of a generation request
 * (`utils/generationScenario.ts`). `analysisStore` registers the reader when it is created: it imports the sound
 * store, so the sound store cannot import it back.
 */

import type { UsageCardLike } from '@/utils/generationScenario';

let readUsageCards: () => readonly UsageCardLike[] = () => [];

export function registerUsageCards(reader: () => readonly UsageCardLike[]): void {
  readUsageCards = reader;
}

export function usageCards(): readonly UsageCardLike[] {
  return readUsageCards();
}
