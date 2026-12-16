/**
 * Writes of the geometry check's fixes to the stores (the plan itself comes from `apply-seed-fix.ts`).
 */

import { useReceiversStore, useSoundscapeStore } from '@/store';
import { planSeedFixes, type SeedFixPlan } from './apply-seed-fix';
import type { PreflightSeedFix } from '@/types/simulationPreflight';

/**
 * Run a plan through the stores, synchronously (one click is one undo step). The spheres, the audio and the
 * simulation inputs follow the store writes on their own.
 */
function applySeedFixes(plan: SeedFixPlan): void {
  const soundscape = useSoundscapeStore.getState();
  for (const { soundId, position } of plan.positions) soundscape.updateSoundPosition(soundId, position);
  for (const { soundId, offset } of plan.offsets) soundscape.updateSoundSimulationOffset(soundId, offset);
  const receivers = useReceiversStore.getState();
  for (const { id, position } of plan.receivers) receivers.updateReceiverPosition(id, position);
}

/**
 * Plan the fixes against the sounds and listeners now in the stores and apply them, in the calling click's undo
 * step. `soundToPosKey` is the one of the check the fixes come from.
 */
export function applyPreflightFixes(
  fixes: readonly PreflightSeedFix[],
  soundToPosKey: Readonly<Record<string, string>>,
): SeedFixPlan {
  const sounds = useSoundscapeStore.getState().soundscapeData ?? [];
  const receiverIds = new Set(useReceiversStore.getState().receivers.map((r) => r.id));
  const plan = planSeedFixes(fixes, soundToPosKey, sounds, receiverIds);
  applySeedFixes(plan);
  return plan;
}
