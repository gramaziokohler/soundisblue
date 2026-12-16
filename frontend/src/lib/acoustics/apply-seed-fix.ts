/**
 * Apply the geometry check's source / listener fixes.
 *
 * The backend names a spot that clears the surface (`PreflightSeedFix`); this module turns it into writes to the
 * stores. `planSeedFixes` is pure (which sound, receiver or offset to write); `apply-seed-fix-writer.ts` runs the plan.
 *
 *  - Listener: moved to the fix's target.
 *  - Source: `seed_id` is the posKey the request grouped sounds under, `from` the group's SIMULATED position. Every
 *    card with a sound in that group moves by `to - from`. An unlinked sound gets a new position; a linked sound
 *    keeps its place on the surface and gets (or grows) a simulation offset.
 */

import { SIMULATION_OFFSET_GHOST } from '@/utils/constants';
import type { PreflightSeedFix } from '@/types/simulationPreflight';

type Vec3 = [number, number, number];

/** The fields of a sound event the planner reads. */
export interface SeedFixSound {
  id: string;
  position: Vec3;
  simulation_offset?: Vec3;
  /** Set while the sound is linked to a model object. */
  entity_index?: number;
  prompt_index?: number;
  config_id?: string;
  copy_index?: number;
}

export interface SeedFixPlan {
  positions: Array<{ soundId: string; position: Vec3 }>;
  offsets: Array<{ soundId: string; offset: Vec3 }>;
  receivers: Array<{ id: string; position: Vec3 }>;
  /** Fixes that changed nothing: a listener that no longer exists, a source group without sounds. */
  skipped: number;
}

/** Card of a sound: its config id, else the card index its `prompt_index` encodes (speech lines: card * 10000 + line). */
function cardKey(sound: SeedFixSound): string {
  if (sound.config_id) return sound.config_id;
  const index = sound.prompt_index ?? 0;
  return `card:${index >= 10000 ? Math.floor(index / 10000) : index}`;
}

/** Sounds in write order: lowest prompt, then lowest variant, so the sound chosen for a card is stable. */
function byPromptThenCopy(a: SeedFixSound, b: SeedFixSound): number {
  return (a.prompt_index ?? 0) - (b.prompt_index ?? 0) || (a.copy_index ?? 0) - (b.copy_index ?? 0);
}

export function planSeedFixes(
  fixes: readonly PreflightSeedFix[],
  soundToPosKey: Readonly<Record<string, string>>,
  sounds: readonly SeedFixSound[],
  receiverIds: ReadonlySet<string>,
): SeedFixPlan {
  const plan: SeedFixPlan = { positions: [], offsets: [], receivers: [], skipped: 0 };
  const seenFixes = new Set<string>();
  // Both writes are card-wide: updateSoundPosition moves every sound sharing a prompt_index, and
  // updateSoundSimulationOffset every variant of the card on the same linked object.
  const written = new Set<string>();
  const ordered = [...sounds].sort(byPromptThenCopy);

  for (const fix of fixes) {
    const fixKey = `${fix.seed_kind}:${fix.seed_id}`;
    if (seenFixes.has(fixKey)) continue;
    seenFixes.add(fixKey);

    if (fix.seed_kind === 'receiver') {
      if (receiverIds.has(fix.seed_id)) plan.receivers.push({ id: fix.seed_id, position: [...fix.to_position] });
      else plan.skipped += 1;
      continue;
    }

    const delta: Vec3 = [
      fix.to_position[0] - fix.from_position[0],
      fix.to_position[1] - fix.from_position[1],
      fix.to_position[2] - fix.from_position[2],
    ];
    let wrote = false;
    for (const sound of ordered) {
      if (soundToPosKey[sound.id] !== fix.seed_id) continue;
      if (sound.entity_index !== undefined) {
        const key = `offset:${cardKey(sound)}:${sound.entity_index}`;
        if (written.has(key)) continue;
        written.add(key);
        const base = sound.simulation_offset ?? [0, 0, 0];
        plan.offsets.push({
          soundId: sound.id,
          offset: [base[0] + delta[0], base[1] + delta[1], base[2] + delta[2]],
        });
      } else {
        const key = `position:${sound.prompt_index ?? sound.id}`;
        if (written.has(key)) continue;
        written.add(key);
        plan.positions.push({
          soundId: sound.id,
          position: [sound.position[0] + delta[0], sound.position[1] + delta[1], sound.position[2] + delta[2]],
        });
      }
      wrote = true;
    }
    if (!wrote) plan.skipped += 1;
  }
  return plan;
}

/** "4 cm" below one metre (never "0 cm" for a real move), "1.25 m" from it. */
export function formatMoveLength(meters: number): string {
  if (meters >= SIMULATION_OFFSET_GHOST.CM_LIMIT_M) return `${meters.toFixed(2)} m`;
  return `${Math.max(1, Math.round(meters * SIMULATION_OFFSET_GHOST.CM_PER_M))} cm`;
}
