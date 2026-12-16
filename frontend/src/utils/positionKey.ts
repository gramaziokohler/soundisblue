/** Computes quantized position keys for sources and receivers, with a directivity suffix, and parses them back. */

import { DIRECTIVITY, SIMULATION_POSITION_MATCH_THRESHOLD } from './constants';
import type { SoundDirectivity } from '@/types/directivity';

/**
 * Compute a deterministic position key by quantizing coordinates to the given precision.
 * Multiple positions within precision/2 of each quantized grid point produce the same key.
 *
 * Example: precision 0.5 and position [2.3, 1.6, 3.7] produce key "pos_2.50_1.50_3.50"
 * (the default precision is SIMULATION_POSITION_MATCH_THRESHOLD, 1 m: "pos_2.00_2.00_4.00").
 */
export function computePositionKey(
  position: [number, number, number],
  precision: number = SIMULATION_POSITION_MATCH_THRESHOLD
): string {
  const quantize = (v: number) => Math.round(v / precision) * precision;
  return `pos_${quantize(position[0]).toFixed(2)}_${quantize(position[1]).toFixed(2)}_${quantize(position[2]).toFixed(2)}`;
}

/**
 * Source keys: omnidirectional sources keep the bare position key; a directional
 * source appends `~d<hash8>` (hash of directivity id + quantised orientation) so
 * co-located sounds with different patterns become separate simulated sources
 * (`pos_1.00_2.00_3.00~d1a2b3c4d`). The backend embeds the key verbatim as
 * `source_id` in IR filenames; `~` is filename- and URL-safe.
 */
const POSITION_KEY_RE = /^pos_(-?\d+(?:\.\d+)?)_(-?\d+(?:\.\d+)?)_(-?\d+(?:\.\d+)?)(?:~d[0-9a-f]{8})?$/;

/** True when the directivity is absent or the omni preset (no key suffix, no pattern). */
export function isOmniDirectivity(directivity?: SoundDirectivity | null): boolean {
  return !directivity || !directivity.id || directivity.id === DIRECTIVITY.OMNI_ID;
}

/** FNV-1a 32-bit hash as 8 hex chars (stable across platforms, no dependency). */
function fnv1a32(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** `~d<hash8>` of a directional source, '' for omni. */
export function directivityKeySuffix(directivity?: SoundDirectivity | null): string {
  if (isOmniDirectivity(directivity)) return '';
  const d = directivity as SoundDirectivity;
  const q = (v: number | undefined) => Math.round((v ?? 0) / DIRECTIVITY.ORIENTATION_QUANT_RAD);
  return `${DIRECTIVITY.KEY_SUFFIX_PREFIX}${fnv1a32(`${d.id}|${q(d.yaw)}|${q(d.pitch)}|${q(d.roll)}`)}`;
}

/** Simulation source key of a sound: position key plus the directivity suffix. */
export function computeSourceKey(
  position: [number, number, number],
  directivity?: SoundDirectivity | null,
  precision: number = SIMULATION_POSITION_MATCH_THRESHOLD
): string {
  return computePositionKey(position, precision) + directivityKeySuffix(directivity);
}

/** The bare position key of a source key (strips a `~d…` suffix). */
export function positionKeyBase(key: string): string {
  const i = key.indexOf(DIRECTIVITY.KEY_SUFFIX_PREFIX);
  return i === -1 ? key : key.slice(0, i);
}

/** True when the source key carries a directivity suffix. */
export function isDirectionalSourceKey(key: string): boolean {
  return key.includes(DIRECTIVITY.KEY_SUFFIX_PREFIX);
}

/**
 * Parse a position key (e.g. "pos_1100.00_850.00_250.00", with or without a
 * `~d…` directivity suffix) back into its quantized [x, y, z] coordinates.
 * Returns null when the string isn't a valid position key (e.g. a real
 * sound/receiver UUID passed through a manual-upload pairing context).
 *
 * These are the exact values the backend embeds as `source_id` in generated IR
 * filenames (`sim_{simId}_src_{posKey}_rcv_{receiverId}.wav`), since the source
 * key is sent verbatim as `source_id` in `source_receiver_pairs`.
 */
export function parsePositionKey(posKey: string): [number, number, number] | null {
  const match = posKey.match(POSITION_KEY_RE);
  if (!match) return null;
  return [parseFloat(match[1]), parseFloat(match[2]), parseFloat(match[3])];
}

/** Sound-like input of the grouping helpers (directivity optional). */
export interface GroupableSound {
  id: string;
  position: [number, number, number];
  /** Linked sound pushed off its surface by the geometry check: it is simulated at position + offset. */
  simulation_offset?: [number, number, number];
  directivity?: SoundDirectivity | null;
}

/** Where a sound is simulated: its position, plus its simulation offset when it has one (a linked sound the check lifted off its surface). */
export function simulatedSoundPosition(sound: {
  position: [number, number, number];
  simulation_offset?: [number, number, number];
}): [number, number, number] {
  const { position, simulation_offset: offset } = sound;
  if (!offset) return position;
  return [position[0] + offset[0], position[1] + offset[1], position[2] + offset[2]];
}

/**
 * The sounds at the spot they are simulated: a copy with the position replaced and the offset dropped (applying
 * it twice is impossible), and the very same object when the sound has no offset.
 */
export function soundsAtSimulatedPosition<T extends { position: [number, number, number]; simulation_offset?: [number, number, number] }>(
  sounds: T[],
): T[] {
  return sounds.map((sound) => {
    if (!sound.simulation_offset) return sound;
    const { simulation_offset: _offset, ...rest } = sound;
    // `rest` plus a position is `sound` without its optional offset.
    return { ...rest, position: simulatedSoundPosition(sound) } as unknown as T;
  });
}

/**
 * Group a list of sound-like objects into simulated sources: by spatial position
 * and, when a sound is directional, by its directivity + orientation.
 * Returns the unique source keys with their positions and directivities, and a
 * mapping from each sound's id to its key. A sound with a `simulation_offset` is
 * grouped (and positioned) at position + offset: the one place every run, recovery
 * and drift check gets its source positions from.
 */
export function groupSoundsByPosition(
  sounds: GroupableSound[],
  precision: number = SIMULATION_POSITION_MATCH_THRESHOLD
): {
  uniquePositions: Map<string, [number, number, number]>;
  soundToPosKey: Map<string, string>;
  sourceDirectivities: Map<string, SoundDirectivity | undefined>;
} {
  const uniquePositions = new Map<string, [number, number, number]>();
  const soundToPosKey = new Map<string, string>();
  const sourceDirectivities = new Map<string, SoundDirectivity | undefined>();

  for (const sound of sounds) {
    if (!sound.position || sound.position.length !== 3) continue;
    const position = simulatedSoundPosition(sound);
    const key = computeSourceKey(position, sound.directivity, precision);
    if (!uniquePositions.has(key)) {
      uniquePositions.set(key, position);
      sourceDirectivities.set(key, isOmniDirectivity(sound.directivity) ? undefined : (sound.directivity as SoundDirectivity));
    }
    if (!soundToPosKey.has(sound.id)) {
      soundToPosKey.set(sound.id, key);
    }
  }

  return { uniquePositions, soundToPosKey, sourceDirectivities };
}

/**
 * Collapse multi-variant sound sources to a single representative sound per prompt_index.
 *
 * Variants of one sound source (same `prompt_index`, different `copy_index`) are treated as a
 * SINGLE acoustic source: they share one source position and one sound sphere. The simulation
 * must therefore only ever see ONE sound per prompt — otherwise each variant (which may carry a
 * stale or zero position until the sphere manager places it) becomes its own simulated source.
 *
 * Prefers the currently selected variant; falls back to the first variant of the prompt.
 * Sounds without a `prompt_index` (e.g. restored legacy events) pass through unchanged.
 */
export function collapseVariantsToOne<T extends { prompt_index?: number; copy_index?: number }>(
  sounds: T[],
  selectedVariants: Record<number, number> = {}
): T[] {
  const byPrompt = new Map<number, T[]>();
  const noPrompt: T[] = [];

  for (const s of sounds) {
    if (s.prompt_index === undefined || s.prompt_index === null) {
      noPrompt.push(s);
      continue;
    }
    if (!byPrompt.has(s.prompt_index)) byPrompt.set(s.prompt_index, []);
    byPrompt.get(s.prompt_index)!.push(s);
  }

  const result: T[] = [...noPrompt];
  for (const [pi, variants] of byPrompt) {
    const selectedIdx = selectedVariants[pi];
    result.push(variants.find((v) => v.copy_index === selectedIdx) ?? variants[0]);
  }
  return result;
}

/**
 * Simulated sources of a soundscape: variants collapse to one source per prompt
 * (`collapseVariantsToOne`), then group by position + directivity
 * (`groupSoundsByPosition`). Every variant of a prompt — not only the selected
 * representative — is mapped to that source's key in `soundToPosKey`, so
 * switching variants after a run keeps the source's (directional) IR.
 */
export function groupSimulationSources<
  T extends GroupableSound & { prompt_index?: number | null; copy_index?: number },
>(
  sounds: T[],
  selectedVariants: Record<number, number> = {},
  precision: number = SIMULATION_POSITION_MATCH_THRESHOLD,
): ReturnType<typeof groupSoundsByPosition> {
  const grouped = groupSoundsByPosition(
    collapseVariantsToOne(sounds as Array<T & { prompt_index?: number }>, selectedVariants),
    precision,
  );
  const keyByPrompt = new Map<number, string>();
  for (const s of sounds) {
    const key = grouped.soundToPosKey.get(s.id);
    if (key !== undefined && s.prompt_index != null) keyByPrompt.set(s.prompt_index, key);
  }
  for (const s of sounds) {
    if (s.prompt_index == null || grouped.soundToPosKey.has(s.id)) continue;
    const key = keyByPrompt.get(s.prompt_index);
    if (key !== undefined) grouped.soundToPosKey.set(s.id, key);
  }
  return grouped;
}

/** Euclidean distance between two points. */
function distance3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Resolve a position to the simulated source whose IR it plays. Always returns a key (the grid key as a last
 * resort) so mute/apply bookkeeping stays defined.
 *
 * 1. `ownKey` (a directional row of this very sound) while the sound is within the match radius of it.
 * 2. The position's own grid key when that row exists AND its simulated position (the recorded coordinate, else
 *    the key's own coordinate) is within the match radius: a row quantised on an older, finer grid can share a
 *    key with a position far away.
 * 3. The nearest omni row, then the nearest directional row (`~d…`, another sound's, inherited only when it is
 *    the sole source nearby), within the match radius.
 */
export function resolveSimSourceKey(
  position: [number, number, number],
  hasRow: (posKey: string) => boolean,
  sourcePositions: Record<string, [number, number, number]>,
  ownKey?: string,
  radius: number = SIMULATION_POSITION_MATCH_THRESHOLD,
): string {
  const gridKey = computePositionKey(position);
  if (ownKey && hasRow(ownKey)) {
    const ownPos = sourcePositions[ownKey];
    if ((ownPos ? distance3(position, ownPos) : 0) <= radius) return ownKey;
  }
  if (hasRow(gridKey)) {
    const gridPos = sourcePositions[gridKey] ?? parsePositionKey(gridKey);
    if (gridPos && distance3(position, gridPos) <= radius) return gridKey;
  }

  const nearest = { omni: { key: undefined as string | undefined, dist: Infinity }, directional: { key: undefined as string | undefined, dist: Infinity } };
  for (const [posKey, coord] of Object.entries(sourcePositions)) {
    if (!hasRow(posKey)) continue;
    const d = distance3(position, coord);
    const slot = isDirectionalSourceKey(posKey) ? nearest.directional : nearest.omni;
    if (d < slot.dist) {
      slot.dist = d;
      slot.key = posKey;
    }
  }
  for (const slot of [nearest.omni, nearest.directional]) {
    if (slot.key !== undefined && slot.dist <= radius) return slot.key;
  }
  return gridKey;
}

/**
 * A simulated source as people read it: its position, never the sounds it was run with (a simulation card is
 * tied to positions in space, not to sound scenes). `Source (x, y, z)`, `directional` for a `~d` row; the raw
 * key when it is not a position key.
 */
export function sourcePositionLabel(posKey: string): string {
  const pos = parsePositionKey(posKey);
  if (!pos) return posKey;
  const label = `Source (${pos.map((v) => v.toFixed(2)).join(', ')})`;
  return isDirectionalSourceKey(posKey) ? `${label} directional` : label;
}
