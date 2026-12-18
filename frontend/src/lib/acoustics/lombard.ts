/**
 * Lombard effect: talkers raise their voice over background noise.
 *
 * The level of a talker's speech comes from its delivery style (dB(A) at 1 m, ISO 9921 vocal
 * efforts, set by the backend). In a noisy place people talking "normally" speak louder:
 *
 *   L_bg  = 10·log10 Σ 10^(L_n / 10) over the continuous background sources at the talker,
 *           L_n = level at 1 m − 20·log10(max(1 m, d)) (free field), or the level itself for a
 *           global room tone (same level everywhere)
 *   raise = clamp(SLOPE × (L_bg − ONSET), 0, MAX)            (LOMBARD in utils/constants.ts)
 *
 * applied to normal and raised talk only. Pure functions; the store gathers the inputs
 * (soundscapeStore `applyLombardRaise`).
 */

import { clampLevelDbA } from '@/lib/audio/utils/calibrated-level';
import { LOMBARD } from '@/utils/constants';

/** One continuous background source as heard at a talker. */
export interface NoiseSource {
  /** dB(A) at 1 m from the source (a global room tone: dB(A) in the room). */
  levelDbA: number;
  /** Distance to the talker (m); null when unknown (taken as the reference distance). */
  distanceM: number | null;
  /** Global room tone: no distance loss. */
  isGlobal: boolean;
  /** The distance used is at least this (m), e.g. a crowd point placed on the talker; default: the reference distance. */
  minDistanceM?: number;
}

/** dB(A) of the background sources at the talker (energy sum), or null without any. */
export function backgroundLevelAt(sources: ReadonlyArray<NoiseSource>): number | null {
  if (sources.length === 0) return null;
  let energy = 0;
  for (const s of sources) {
    const lossDb = s.isGlobal
      ? 0
      : 20 * Math.log10(Math.max(s.minDistanceM ?? 0, LOMBARD.REFERENCE_DISTANCE_M, s.distanceM ?? LOMBARD.REFERENCE_DISTANCE_M));
    energy += 10 ** ((s.levelDbA - lossDb) / 10);
  }
  return 10 * Math.log10(energy);
}

/** Lombard raise (dB) of a talker in this background level (none without background). */
export function lombardRaiseDb(backgroundDbA: number | null): number {
  if (backgroundDbA === null) return 0;
  const raise = LOMBARD.SLOPE_DB_PER_DB * (backgroundDbA - LOMBARD.ONSET_DBA);
  return Math.max(0, Math.min(LOMBARD.MAX_RAISE_DB, raise));
}

/** True for a vocal effort that rises with noise (normal or raised talk). */
export function lombardApplies(effort: string | null | undefined): boolean {
  return (LOMBARD.EFFORTS as ReadonlyArray<string>).includes(effort ?? '');
}

/** Level (dB(A) at 1 m) of speech of this effort among these sources, inside the speech band. */
export function lombardLevelDbA(levelDbA: number, effort: string | null | undefined, sources: ReadonlyArray<NoiseSource>): number {
  if (!lombardApplies(effort)) return levelDbA;
  return clampLevelDbA(levelDbA + lombardRaiseDb(backgroundLevelAt(sources)), 'speech');
}
