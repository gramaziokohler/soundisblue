/**
 * Calibrated sound levels: every sound's level is dB(A) at 1 m from its source
 * (`level_dba`; a global room tone: dB(A) in the room). dBFS survives only as the
 * calibration base of the files (`globalBaseDbfs`) and as the playback gain derived here.
 *
 * Playback gain (dB) = (level_dba − SPL_AT_0_DBFS) − base_dbfs − a_correction_db, where
 * a_correction_db is the file's A-weighted level minus its gated loudness (level profile,
 * 0 when not measured). With a_correction_db = 0 it equals the old `volume_dbfs − base`,
 * so a migrated scene (level_dba = volume_dbfs + 98) sounds the same.
 */

import { LEVEL_DBA, SOURCE_LEVEL, normalizeSoundCategory } from '@/utils/constants';
import type { SoundLevelProfile } from '@/types/audio';

const dbToLinear = (db: number) => 10 ** (db / 20);

/** dB(A) at 1 m of a legacy dBFS level (fader, card or event `volume_dbfs`). */
export function legacyDbfsToDbA(dbfs: number): number {
  return dbfs + SOURCE_LEVEL.SPL_AT_0_DBFS;
}

/**
 * A fader map (sound id → level) stored before levels were dB(A): every dBFS value + 98.
 * Anything that is not a finite number is dropped (localStorage is untyped).
 */
export function legacySoundVolumesToDbA(volumes: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!volumes || typeof volumes !== 'object') return out;
  for (const [id, value] of Object.entries(volumes)) {
    if (typeof value === 'number' && Number.isFinite(value)) out[id] = legacyDbfsToDbA(value);
  }
  return out;
}

/** Legacy dBFS value of a dB(A) level, written next to it so an older build still plays a scene. */
export function dbAToLegacyDbfs(levelDbA: number): number {
  return levelDbA - SOURCE_LEVEL.SPL_AT_0_DBFS;
}

/** Playback gain in dB of a sound at `levelDbA` whose file is calibrated to `baseDbfs`. */
export function playbackGainDb(levelDbA: number, baseDbfs: number, correctionDb = 0): number {
  return dbAToLegacyDbfs(levelDbA) - baseDbfs - correctionDb;
}

/**
 * Linear playback gain of a sound (see `playbackGainDb`), at most
 * LEVEL_DBA.MAX_GAIN_OVER_BASE_DB over the file and never negative.
 */
export function playbackGain(levelDbA: number, baseDbfs: number, correctionDb = 0): number {
  const gainDb = Math.min(playbackGainDb(levelDbA, baseDbfs, correctionDb), LEVEL_DBA.MAX_GAIN_OVER_BASE_DB);
  return Math.max(0, dbToLinear(gainDb));
}

/** Level of a sound the backend returned: `level_dba`, else its legacy `volume_dbfs` echo. */
export function backendSoundLevelDbA(sound: { level_dba?: number | null; volume_dbfs?: number | null }): number | undefined {
  if (typeof sound.level_dba === 'number' && Number.isFinite(sound.level_dba)) return sound.level_dba;
  if (typeof sound.volume_dbfs === 'number' && Number.isFinite(sound.volume_dbfs)) return legacyDbfsToDbA(sound.volume_dbfs);
  return undefined;
}

/** A level clamped to its category band (LEVEL_DBA.CLAMP), else to LEVEL_DBA.MIN..MAX. */
export function clampLevelDbA(levelDbA: number, category?: string | null): number {
  const key = normalizeSoundCategory(category);
  const [min, max]: readonly [number, number] = key ? LEVEL_DBA.CLAMP[key] : [LEVEL_DBA.MIN, LEVEL_DBA.MAX];
  return Math.max(min, Math.min(max, levelDbA));
}

/** Default level of a new sound of `category` (sound events for an unknown category). */
export function defaultLevelDbA(category?: string | null): number {
  return LEVEL_DBA.DEFAULTS[normalizeSoundCategory(category) ?? 'sound_event'];
}

/**
 * Level in a text such as an orchestrator SPL: "62 dB(A)" or "62 dB" (positive) is dB(A) at
 * 1 m; "-18 dBFS" or any value ≤ 0 is a legacy dBFS level (+98). Clamped to the category band;
 * undefined when the text holds no number.
 */
export function parseLevelDbA(text: string | null | undefined, category?: string | null): number | undefined {
  const match = text?.match(/(-?\d+(?:\.\d+)?)/);
  if (!match) return undefined;
  const value = parseFloat(match[1]);
  const isDbfs = /dbfs/i.test(text ?? '') || value <= 0;
  return clampLevelDbA(isDbfs ? legacyDbfsToDbA(value) : value, category);
}

/**
 * Level of a foley entry (or a shared bed): the agent's `levelDbA` clamped to its category band,
 * else the legacy `spl` text of an older result, else the category default.
 */
export function foleyLevelDbA(sound: { levelDbA?: number; spl?: string; category?: string | null }): number {
  if (typeof sound.levelDbA === 'number' && Number.isFinite(sound.levelDbA)) {
    return clampLevelDbA(sound.levelDbA, sound.category);
  }
  return parseLevelDbA(sound.spl, sound.category) ?? defaultLevelDbA(sound.category);
}

/** The fields of a sound event a level reads. */
interface LeveledSound {
  id: string;
  prompt_index?: number;
  level_dba?: number;
}

/**
 * Level (dB(A) at 1 m) of each sound as playback applies it: its fader (`soundVolumes`), else
 * the fader of a variant of the same prompt (a track's fader is keyed by its primary variant,
 * and an overridden clip plays a sibling), else the sound's own level, else `fallbackDbA`;
 * plus `offsetDbOf(prompt_index)`, the relative dB of its sound group's fader
 * (`groupVolumeOffsetDb`), so playback and the heatmap levels agree. Undefined for an
 * unknown sound id.
 */
export function levelResolver(
  sounds: readonly LeveledSound[],
  soundVolumes: Readonly<Record<string, number>>,
  fallbackDbA: number,
  offsetDbOf: (promptIndex: number | undefined) => number = () => 0,
): (soundId: string) => number | undefined {
  const byId = new Map(sounds.map((s) => [s.id, s]));
  // Variants share a fader only through a defined prompt_index: sounds without one are unrelated.
  const promptOverride = new Map<number, number>();
  for (const s of sounds) {
    const v = soundVolumes[s.id];
    if (v !== undefined && s.prompt_index !== undefined && !promptOverride.has(s.prompt_index)) {
      promptOverride.set(s.prompt_index, v);
    }
  }
  return (id) => {
    const sound = byId.get(id);
    if (!sound) return undefined;
    const variantDbA = sound.prompt_index !== undefined ? promptOverride.get(sound.prompt_index) : undefined;
    const trackDbA = soundVolumes[id] ?? variantDbA ?? sound.level_dba ?? fallbackDbA;
    return trackDbA + offsetDbOf(sound.prompt_index);
  };
}

/** The fields of a sound event a measured level profile updates. */
interface LevelProfileTarget {
  id: string;
  level_dba?: number;
  current_level_dba?: number;
  level_from_dbfs?: true;
}

/** What `applyLevelProfile` changes: the event patch, and the sound's new fader level if it moved. */
interface LevelProfileUpdate {
  patch: {
    level_profile: SoundLevelProfile;
    level_dba?: number;
    current_level_dba?: number;
    level_from_dbfs?: undefined;
  };
  faderDbA?: number;
}

/**
 * Attach a measured level profile to a sound. A sound made by this build keeps its level: it
 * is the intended dB(A), and the profile's A correction now applies to its playback gain. A
 * level converted from a legacy dBFS save (`level_from_dbfs`) was a gain, not a dB(A): it, its
 * current level and its fader (`soundVolumes`) move up by the correction, once, so the playback
 * gain is unchanged and the number becomes a true dB(A) at 1 m.
 */
export function applyLevelProfile(
  event: LevelProfileTarget,
  profile: SoundLevelProfile,
  soundVolumes: Readonly<Record<string, number>>,
): LevelProfileUpdate {
  if (!event.level_from_dbfs) return { patch: { level_profile: profile } };
  const shift = (level: number | undefined) => (level === undefined ? undefined : level + profile.a_correction_db);
  return {
    patch: {
      level_profile: profile,
      level_dba: shift(event.level_dba),
      current_level_dba: shift(event.current_level_dba),
      level_from_dbfs: undefined,
    },
    faderDbA: shift(soundVolumes[event.id]),
  };
}

/** The fields of a sound event its level profile request reads. */
interface ProfiledSound {
  url: string;
  isPending?: boolean;
  level_profile?: SoundLevelProfile;
}

/**
 * Files whose level profile is still to be asked (`apiService.getLevelProfiles`): the served
 * file of each sound without a profile, once, skipping placeholders, local `blob:` / `data:`
 * files the backend cannot read, and those in `asked`.
 */
export function soundUrlsWithoutProfile(sounds: readonly ProfiledSound[], asked: ReadonlySet<string>): string[] {
  const urls = new Set<string>();
  for (const s of sounds) {
    if (s.level_profile || s.isPending || !s.url || /^(blob|data):/.test(s.url) || asked.has(s.url)) continue;
    urls.add(s.url);
  }
  return [...urls];
}
