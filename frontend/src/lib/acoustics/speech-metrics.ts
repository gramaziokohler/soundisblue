/**
 * Live speech intelligibility (STI) and level (SPL) at a listener — pure, so a fader, mute, solo,
 * category or timeline change only recomputes numbers and never re-runs a simulation.
 *
 * Each simulated pair (source s → listener r) stores its noise-free MTF and its octave band gains re
 * the free field at 1 m (`speech_transfer`, backend utils/acoustic_measurement.measure_ir; a grid
 * point: the heatmap's `bands.spl` rows and speech.bin). Per octave band k (125 Hz – 8 kHz):
 *
 *   band level of sound n at r   L(n,k) = L_n + octave_db(n,k) + gain_db(s(n)→r, k)
 *
 * with L_n its dB(A) at 1 m as playback resolves it (fader, group fader), `octave_db` its measured
 * level profile (unweighted band level minus its LAeq). A sound without a complete profile is taken
 * as flat: the same value in every band, such that the A-weighted sum is L_n (about L_n − 7 dB per
 * band). A global room tone uses gain 0 in every band: its level is the level in the room.
 *
 *   SPL(r) = 10·log10 Σ_n share(n) Σ_k 10^((L(n,k) + A_k) / 10)      dB(A), LAeq over the scene
 *
 * of every audible sound of every category, `share` = its part of the scene time (sound-activity.ts).
 *
 * A talker is a speech card (all its lines) at one simulated source; several talkers may share a
 * source (a dialog) and so its pair. For talker T, speech S_k = its band levels over its speaking
 * time; noise N_k = every other audible sound (other talkers included), each weighted by
 * overlap = |T active ∩ n active| / |T active|. Then m_k(F) = mtf_k(F) / (1 + N_k/S_k) with the
 * auditory masking and reception threshold of IEC 60268-16:2020 Annex A, male weights and
 * redundancy: the same terms, constant for constant, as backend utils/room_acoustics/sti.py
 * (SPEECH_METRICS; both pass backend/tests/fixtures/room_acoustics/sti_vectors.json). The listener's
 * STI is the talkers' mean weighted by speaking time.
 *
 * A band-limited pair (a wave run below its max frequency: null bands) gives no STI or SPL; an
 * uploaded IR (no gains: unknown scale) neither. A sound at no simulated source of the run is left
 * out and listed (`unplacedIds`).
 */

import { SPEECH_METRICS, DEFAULT_DURATION_SECONDS, normalizeSoundCategory } from '@/utils/constants';
import { cardIndexOfPrompt, computeMuteSolo, type MuteSoloGroups } from '@/lib/audio/utils/mute-solo';
import { isConfigGlobal } from '@/lib/audio/utils/global-source';
import { parseAuthoredSeconds } from '@/lib/audio/utils/timeline-utils';
import { collapseVariantsToOne } from '@/utils/positionKey';
import { overlapSeconds, sceneShare, soundIntervals, type Interval } from './sound-activity';
import type { SoundLevelProfile, SpeechTransfer } from '@/types/audio';

type Bands = readonly number[];
type MaybeBands = ReadonlyArray<number | null>;
/** A (7 bands x 14 modulation frequencies) MTF; a band outside a band-limited response is null. */
type Mtf = ReadonlyArray<ReadonlyArray<number> | null>;

const N_BANDS = SPEECH_METRICS.BANDS_HZ.length;
const dbToEnergy = (db: number) => 10 ** (db / 10);
const energyToDb = (e: number) => 10 * Math.log10(e);

// ─── STI (IEC 60268-16:2020 Annex A, as sti.py) ─────────────────────────────

/** The masking level L_a,k (dB) of Table A.2 for the level of the band below. */
function auditoryMaskingDb(levelBelowDb: number): number {
  for (const [upper, slope, offset] of SPEECH_METRICS.MASKING_LEVEL_PIECES) {
    if (levelBelowDb < upper) return slope * levelBelowDb + offset;
  }
  return Number.NaN;
}

/**
 * Per band, the factor the levels apply to the MTF: I_s / (I_k + I_am,k + I_rt,k) (sti.py
 * `level_factors`): the noise term of A.2.3 times the masking and threshold term of A.2.4.
 */
function levelFactors(speechDb: Bands, noiseDb: Bands | null | undefined): number[] {
  const speech = speechDb.map(dbToEnergy);
  const total = speech.map((s, k) => s + (noiseDb ? dbToEnergy(noiseDb[k]) : 0));
  return total.map((t, k) => {
    const masking = k === 0 ? 0 : total[k - 1] * dbToEnergy(auditoryMaskingDb(energyToDb(total[k - 1])));
    return speech[k] / (t + masking + dbToEnergy(SPEECH_METRICS.RECEPTION_THRESHOLD_DB[k]));
  });
}

/** The MTI per band (A.2.1) of the MTF with the level terms (none without speech levels); null for a missing band. */
export function modulationTransferIndices(mtf: Mtf, speechDb?: Bands | null, noiseDb?: Bands | null): Array<number | null> {
  if (!speechDb && noiseDb) throw new Error('noise levels need the speech levels: the noise term is their ratio');
  const factors = speechDb ? levelFactors(speechDb, noiseDb) : null;
  const limit = SPEECH_METRICS.SNR_LIMIT_DB;
  return SPEECH_METRICS.BANDS_HZ.map((_, k) => {
    const row = mtf[k];
    if (!row || row.length !== SPEECH_METRICS.MODULATION_FREQUENCY_COUNT || row.some((v) => !Number.isFinite(v))) return null;
    let sum = 0;
    for (const value of row) {
      const m = Math.min(1, Math.max(0, value * (factors ? factors[k] : 1)));
      const snr = Math.min(limit, Math.max(-limit, 10 * Math.log10(m / (1 - m))));
      sum += (snr + limit) / (2 * limit);
    }
    return sum / row.length;
  });
}

/** The STI (male weights, at most 1) of an MTF with optional speech and noise band levels (dB SPL); null when a band is missing. */
export function stiFromMtf(mtf: Mtf, speechDb?: Bands | null, noiseDb?: Bands | null): number | null {
  const mti = modulationTransferIndices(mtf, speechDb, noiseDb);
  if (mti.some((v) => v === null)) return null;
  const m = mti as number[];
  let sti = 0;
  for (let k = 0; k < N_BANDS; k++) sti += SPEECH_METRICS.MALE_ALPHA[k] * m[k];
  for (let k = 0; k < N_BANDS - 1; k++) sti -= SPEECH_METRICS.MALE_BETA[k] * Math.sqrt(m[k] * m[k + 1]);
  return Math.min(sti, 1);
}

/** A listener's STI: the talkers' mean weighted by speaking time (talkers without a value left out); null without any. */
export function receiverSti(talkers: ReadonlyArray<{ sti: number | null; speakingSec: number }>): number | null {
  let weighted = 0;
  let total = 0;
  for (const t of talkers) {
    if (t.sti === null || t.speakingSec <= 0) continue;
    weighted += t.sti * t.speakingSec;
    total += t.speakingSec;
  }
  return total > 0 ? weighted / total : null;
}

// ─── Band levels ────────────────────────────────────────────────────────────

/** A-weighted energy sum of octave band levels, dB(A). */
export function aWeightedDb(bandDb: Bands): number {
  return energyToDb(bandDb.reduce((sum, level, k) => sum + dbToEnergy(level + SPEECH_METRICS.A_WEIGHTING_DB[k]), 0));
}

/** The flat spectrum shape: one value in every band whose A-weighted sum is 0 dB (about −7 dB). */
const FLAT_OCTAVE_DB = -aWeightedDb(SPEECH_METRICS.BANDS_HZ.map(() => 0));

/** Unweighted octave band levels at 1 m of a sound at `levelDbA`: its profile's spectrum, or flat without a complete one. */
export function bandLevelsAt1m(levelDbA: number, octaveDb: MaybeBands | null | undefined): number[] {
  const complete = !!octaveDb && octaveDb.length === N_BANDS && octaveDb.every((v) => typeof v === 'number' && Number.isFinite(v));
  return SPEECH_METRICS.BANDS_HZ.map((_, k) => levelDbA + (complete ? (octaveDb[k] as number) : FLAT_OCTAVE_DB));
}

/** Band levels at a listener: the levels at 1 m plus the pair's band gains; null when a gain is missing. */
export function bandLevelsAtReceiver(at1m: Bands, gainDb: MaybeBands | null | undefined): number[] | null {
  if (!gainDb || gainDb.length !== N_BANDS) return null;
  const out: number[] = [];
  for (let k = 0; k < N_BANDS; k++) {
    const g = gainDb[k];
    if (typeof g !== 'number' || !Number.isFinite(g)) return null;
    out.push(at1m[k] + g);
  }
  return out;
}

/**
 * The level at 1 m (dB(A)) a positioned source needs for the mean SPL over the listeners, from it
 * alone, to be `targetDbA` (each listener: its band gains from the source). Listeners missing a gain
 * are skipped; null without any.
 */
export function levelForRoomTarget(
  targetDbA: number,
  gainsByReceiver: ReadonlyArray<MaybeBands>,
  octaveDb: MaybeBands | null | undefined,
): number | null {
  const shape = bandLevelsAt1m(0, octaveDb);
  const offsets = gainsByReceiver
    .map((gains) => bandLevelsAtReceiver(shape, gains))
    .filter((bands): bands is number[] => bands !== null)
    .map(aWeightedDb);
  if (offsets.length === 0) return null;
  return targetDbA - offsets.reduce((a, b) => a + b, 0) / offsets.length;
}

// ─── A scene at a listener ──────────────────────────────────────────────────

/** One audible sound of the scene, as the listener metrics read it. */
export interface MetricSound {
  id: string;
  /** dB(A) at 1 m as playback resolves it (a global room tone: dB(A) in the room). */
  levelDbA: number;
  /** Its level profile's `octave_db`; flat when missing or incomplete. */
  octaveDb: MaybeBands | null | undefined;
  /** The run's simulated source it plays from; null when it sits at none. */
  sourceId: string | null;
  /** Global room tone: gain 0 at every listener. */
  isGlobal: boolean;
  /** Its talker (a speech card), or null when it is not speech. */
  talkerKey: string | null;
  /** Name of its card. */
  label: string;
  /** When it plays in the scene, merged. */
  intervals: ReadonlyArray<Interval>;
}

interface PreparedSound {
  sound: MetricSound;
  at1m: number[];
  /** Its share of the scene time. */
  share: number;
}

interface PreparedTalker {
  key: string;
  label: string;
  sourceId: string | null;
  /** Its lines: indices into the scene's sounds, with each line's share of the talker's speaking time. */
  lines: Array<{ index: number; share: number }>;
  speakingSec: number;
  /** Every other sound with its overlap = |T active ∩ n active| / |T active|. */
  noise: Array<{ index: number; overlap: number }>;
}

/** A scene prepared once (levels at 1 m, shares, talkers, overlaps) for many listeners. */
export interface ListenerScene {
  sounds: PreparedSound[];
  talkers: PreparedTalker[];
  sceneSec: number;
}

const totalSeconds = (intervals: ReadonlyArray<Interval>) => intervals.reduce((sum, [a, b]) => sum + (b - a), 0);

/** Merge sorted-or-not interval lists into one sorted, merged list. */
function union(lists: ReadonlyArray<ReadonlyArray<Interval>>): Interval[] {
  const sorted = lists.flat().slice().sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const [start, end] of sorted) {
    const last = out[out.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/** Levels, shares, talkers (speech card x source) and each talker's noise overlaps of the audible sounds. */
export function prepareListenerScene(sounds: ReadonlyArray<MetricSound>, sceneSec: number): ListenerScene {
  const prepared = sounds.map((sound) => ({
    sound,
    at1m: bandLevelsAt1m(sound.levelDbA, sound.octaveDb),
    share: sceneShare(sound.intervals, sceneSec),
  }));
  const groups = new Map<string, number[]>();
  sounds.forEach((s, i) => {
    if (s.talkerKey === null) return;
    const key = `${s.talkerKey}@${s.sourceId ?? ''}`;
    const list = groups.get(key) ?? [];
    list.push(i);
    groups.set(key, list);
  });
  const talkers: PreparedTalker[] = [];
  for (const [key, indices] of groups) {
    const intervals = union(indices.map((i) => sounds[i].intervals));
    const speakingSec = totalSeconds(intervals);
    if (speakingSec <= 0) continue; // never speaks in the scene
    const own = new Set(indices);
    talkers.push({
      key,
      label: sounds[indices[0]].label,
      sourceId: sounds[indices[0]].sourceId,
      lines: indices.map((index) => ({ index, share: totalSeconds(sounds[index].intervals) / speakingSec })),
      speakingSec,
      noise: sounds
        .map((s, index) => ({ index, overlap: overlapSeconds(intervals, s.intervals) / speakingSec }))
        .filter((n) => !own.has(n.index)),
    });
  }
  return { sounds: prepared, talkers, sceneSec };
}

/** Why a listener value is missing. */
export type ListenerMetricReason = 'band-limited' | 'unknown-scale' | 'no-talker' | 'no-sound' | 'missing-pair';

interface TalkerMetrics {
  key: string;
  label: string;
  sourceId: string | null;
  speakingSec: number;
  sti: number | null;
  reason: ListenerMetricReason | null;
}

export interface ListenerMetrics {
  /** LAeq over the scene, dB(A). */
  spl: number | null;
  /** Its A-weighted octave band parts (they add up to `spl` in energy). */
  splBands: number[] | null;
  splReason: ListenerMetricReason | null;
  sti: number | null;
  stiReason: ListenerMetricReason | null;
  talkers: TalkerMetrics[];
  /** Audible sounds at no simulated source of the run: left out. */
  unplacedIds: string[];
}

type SoundAtReceiver = { bands: number[] } | { reason: ListenerMetricReason };

/** Why a pair cannot give levels: unknown scale (no gains) or band-limited (a null band); with `mtf`, nor an STI. */
function pairProblem(pair: SpeechTransfer, mtf: boolean): ListenerMetricReason | null {
  if (!pair.gain_db) return 'unknown-scale';
  if (pair.gain_db.some((g) => g === null) || (mtf && pair.mtf.some((row) => row === null))) return 'band-limited';
  return null;
}

function soundAtReceiver(p: PreparedSound, pairAt: (sourceId: string) => SpeechTransfer | null | undefined): SoundAtReceiver {
  if (p.sound.isGlobal) return { bands: p.at1m };
  const pair = p.sound.sourceId ? pairAt(p.sound.sourceId) : null;
  if (!pair) return { reason: 'missing-pair' };
  const problem = pairProblem(pair, false);
  if (problem) return { reason: problem };
  const bands = bandLevelsAtReceiver(p.at1m, pair.gain_db);
  return bands ? { bands } : { reason: 'band-limited' };
}

/**
 * SPL and STI at one listener, its pairs read through `pairAt` (source id → speech transfer). With
 * `sourceId`, the SPL of the sounds at that source only and the STI of its talkers only (every sound
 * still masks).
 */
export function listenerMetricsAt(
  scene: ListenerScene,
  pairAt: (sourceId: string) => SpeechTransfer | null | undefined,
  options: { sourceId?: string } = {},
): ListenerMetrics {
  const at = scene.sounds.map((p) => soundAtReceiver(p, pairAt));
  const unplacedIds = scene.sounds
    .filter((p, i) => { const a = at[i]; return 'reason' in a && a.reason === 'missing-pair' && p.share > 0; })
    .map((p) => p.sound.id);

  // SPL: LAeq over the scene of the audible sounds (of one source when asked)
  let splReason: ListenerMetricReason | null = null;
  const bandEnergy = SPEECH_METRICS.BANDS_HZ.map(() => 0);
  scene.sounds.forEach((p, i) => {
    if (options.sourceId !== undefined && (p.sound.isGlobal || p.sound.sourceId !== options.sourceId)) return;
    const a = at[i];
    if (p.share <= 0) return;
    if ('reason' in a) {
      if (a.reason !== 'missing-pair') splReason ??= a.reason;
      return;
    }
    a.bands.forEach((level, k) => { bandEnergy[k] += p.share * dbToEnergy(level + SPEECH_METRICS.A_WEIGHTING_DB[k]); });
  });
  const total = bandEnergy.reduce((a, b) => a + b, 0);
  if (splReason === null && total <= 0) splReason = 'no-sound';
  const splBands = splReason === null ? bandEnergy.map((e) => (e > 0 ? energyToDb(e) : Number.NEGATIVE_INFINITY)) : null;

  // STI per talker
  const talkers: TalkerMetrics[] = scene.talkers
    .filter((t) => options.sourceId === undefined || t.sourceId === options.sourceId)
    .map((t) => {
      const base = { key: t.key, label: t.label, sourceId: t.sourceId, speakingSec: t.speakingSec };
      const pair = t.sourceId ? pairAt(t.sourceId) : null;
      const problem = pair ? pairProblem(pair, true) : 'missing-pair';
      if (!pair || problem) return { ...base, sti: null, reason: problem };
      const speech = SPEECH_METRICS.BANDS_HZ.map(() => 0);
      for (const line of t.lines) {
        const a = at[line.index];
        if ('reason' in a) return { ...base, sti: null, reason: a.reason };
        a.bands.forEach((level, k) => { speech[k] += line.share * dbToEnergy(level); });
      }
      const noise = SPEECH_METRICS.BANDS_HZ.map(() => 0);
      for (const n of t.noise) {
        if (n.overlap <= 0) continue;
        const a = at[n.index];
        if ('reason' in a) {
          if (a.reason === 'missing-pair') continue;
          return { ...base, sti: null, reason: a.reason };
        }
        a.bands.forEach((level, k) => { noise[k] += n.overlap * dbToEnergy(level); });
      }
      return { ...base, sti: stiFromMtf(pair.mtf, speech.map(energyToDb), noise.map(energyToDb)), reason: null };
    });
  const sti = receiverSti(talkers);
  const stiReason: ListenerMetricReason | null = sti !== null
    ? null
    : talkers.length === 0 ? 'no-talker' : talkers.find((t) => t.reason)?.reason ?? 'no-talker';

  return {
    spl: splBands ? energyToDb(total) : null,
    splBands,
    splReason,
    sti,
    stiReason,
    talkers,
    unplacedIds,
  };
}

// ─── Gathering the scene ────────────────────────────────────────────────────

/** The fields of a soundscape event the listener metrics read. */
export interface MetricSceneSound {
  id: string;
  prompt_index?: number;
  copy_index?: number;
  isPending?: boolean;
  category?: string;
  display_name?: string;
  level_profile?: SoundLevelProfile;
  /** Authored start times ("MM:SS" or seconds). */
  timestamps?: ReadonlyArray<string | number>;
  interval_seconds?: number;
  current_interval_seconds?: number;
}

/** The fields of a sound card the listener metrics read. */
export interface MetricSceneCard {
  category?: string;
  global_playback?: boolean;
  display_name?: string;
  prompt?: string;
  duration?: number;
  interval_seconds?: number;
}

/** The timeline as the DAW plays it (audioControlsStore). */
export interface SceneTimeline {
  sceneSec: number;
  /** Baked / edited start times per sound id (the only stored schedule). */
  timestamps: Readonly<Record<string, readonly number[]>>;
  iterationDurations: Readonly<Record<string, readonly number[]>>;
  /** Decoded file lengths per sound id (s). */
  bufferDurations: Readonly<Record<string, number>>;
}

/**
 * Sounds that must not count: muted / not soloed tracks (computeMuteSolo) and every variant of a
 * prompt but the selected one. Speech lines each have their own prompt index, so all of them count.
 */
export function silencedSoundIds(
  sounds: ReadonlyArray<MetricSceneSound>,
  mutedSounds: ReadonlySet<string>,
  soloedSounds: ReadonlySet<string>,
  groups: MuteSoloGroups | null,
  selectedVariants: Readonly<Record<number, number>>,
): Set<string> {
  const { silencedIds } = computeMuteSolo(sounds, mutedSounds, soloedSounds, groups);
  const playing = new Set(collapseVariantsToOne([...sounds], { ...selectedVariants }).map((s) => s.id));
  const out = new Set<string>(silencedIds);
  for (const s of sounds) if (!playing.has(s.id)) out.add(s.id);
  return out;
}

/** The schedule of a sound: its own, else a sibling variant's (the track's), else none (auto loop or authored times). */
function storedSchedule(sound: MetricSceneSound, all: ReadonlyArray<MetricSceneSound>, timeline: SceneTimeline): readonly number[] | undefined {
  const own = timeline.timestamps[sound.id];
  if (own) return own;
  if (sound.prompt_index === undefined) return undefined;
  const sibling = all
    .filter((s) => s.prompt_index === sound.prompt_index && timeline.timestamps[s.id])
    .sort((a, b) => (a.copy_index ?? 0) - (b.copy_index ?? 0))[0];
  return sibling ? timeline.timestamps[sibling.id] : undefined;
}

/**
 * The audible sounds of a scene as `MetricSound`s: level (`levelOf`, as playback), category (the
 * event's, else its card's: a talker is a speech sound, keyed by its card), global room tone, the
 * simulated source it sits at (`sourceOf`: sound id → source id) and when it plays (the DAW's stored
 * schedule, else its authored times, else its auto loop).
 */
export function metricSoundsOf(
  sounds: ReadonlyArray<MetricSceneSound>,
  cards: ReadonlyArray<MetricSceneCard | undefined>,
  silenced: ReadonlySet<string>,
  levelOf: (soundId: string) => number | undefined,
  sourceOf: Readonly<Record<string, string>>,
  timeline: SceneTimeline,
): MetricSound[] {
  const out: MetricSound[] = [];
  for (const s of sounds) {
    if (s.isPending || silenced.has(s.id)) continue;
    const levelDbA = levelOf(s.id);
    if (levelDbA === undefined) continue;
    const cardIndex = s.prompt_index !== undefined ? cardIndexOfPrompt(s.prompt_index) : null;
    const card = cardIndex !== null ? cards[cardIndex] : undefined;
    const category = normalizeSoundCategory(s.category ?? card?.category);
    const durationSec = timeline.bufferDurations[s.id] ?? card?.duration ?? DEFAULT_DURATION_SECONDS;
    const stored = storedSchedule(s, sounds, timeline);
    const authored = s.timestamps?.length ? s.timestamps.map(parseAuthoredSeconds) : undefined;
    out.push({
      id: s.id,
      levelDbA,
      octaveDb: s.level_profile?.octave_db,
      sourceId: sourceOf[s.id] ?? null,
      isGlobal: card ? isConfigGlobal({ category: card.category ?? s.category, global_playback: card.global_playback }) : false,
      talkerKey: category === 'speech' ? (cardIndex !== null ? `card:${cardIndex}` : `sound:${s.id}`) : null,
      label: card?.display_name || card?.prompt || s.display_name || s.id,
      intervals: soundIntervals(
        timeline.sceneSec,
        durationSec,
        stored ?? authored,
        stored ? timeline.iterationDurations[s.id] : undefined,
        s.current_interval_seconds ?? s.interval_seconds ?? card?.interval_seconds ?? 0,
      ),
    });
  }
  return out;
}
