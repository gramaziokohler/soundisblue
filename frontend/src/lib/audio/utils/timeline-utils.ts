/**
 * Timeline Utilities
 *
 * Helper functions for extracting and formatting scheduled sound data
 * for the AudioTimeline component.
 */

import { AUDIO_TIMELINE } from '@/utils/constants';
import type { TimelineSound, SoundMetadata, IterationLink, TrimRange } from '@/types/audio';
import type { SoundEvent } from '@/types';
import { orderVariants, resolveVariantSoundIdByPrompt, trackVariants } from '@/lib/audio/utils/variant-sound-id';
import { resolveSoundAudioUrl } from '@/lib/audio/utils/resolve-sound-url';
import { resolveIterationTrim, trimmedDuration } from '@/lib/audio/utils/iteration-trim';

/** Per-iteration audio URL + duration derived from the assigned variant's loaded buffer. */
function getIterationVariantInfo(
  primarySoundId: string,
  iterationIndex: number,
  soundMetadata: Map<string, SoundMetadata>,
  primaryMetadata: SoundMetadata,
  iterationLinks: Record<string, IterationLink> | undefined,
  soundTrims: Record<string, TrimRange> | undefined,
  fallbackDurationMs: number,
  soundEvents?: SoundEvent[],
  iterationTrims?: Record<string, TrimRange>,
): { audioUrl: string; durationMs: number; trim?: TrimRange; sourceDurationMs?: number } {
  const link = iterationLinks?.[`${primarySoundId}-${iterationIndex}`];
  const variantIdx = link?.variantIndex ?? 0;
  // Resolve by explicit prompt_index + copy_index grouping (works for every id
  // shape, including duplicated/AI-detected tracks) — not by parsing the id.
  const variantId = resolveVariantSoundIdByPrompt(
    primarySoundId,
    variantIdx,
    primaryMetadata.soundEvent.prompt_index,
    soundEvents ?? [],
  );
  const variantMeta = soundMetadata.get(variantId);
  const eventOverride = soundEvents?.find((e) => e.id === variantId);

  // Trim is PER-VARIANT: each copy has its own trim (set from the sound card), so
  // use the resolved variant's trim. Reading the primary's trim here applied
  // variant A's trim to every clip regardless of which variant the iteration plays.
  // A DAW clip trim on this iteration overrides the variant's card trim.
  const trim = resolveIterationTrim(primarySoundId, iterationIndex, variantId, iterationTrims, soundTrims);
  let durationMs = fallbackDurationMs;
  let sourceDurationMs: number | undefined;
  if (variantMeta?.buffer) {
    sourceDurationMs = variantMeta.buffer.duration * 1000;
    durationMs = trimmedDuration(sourceDurationMs, trim);
  }

  const audioUrl =
    (eventOverride ? resolveSoundAudioUrl(eventOverride) : undefined) ||
    variantMeta?.soundEvent.url ||
    primaryMetadata.soundEvent.url;
  return { audioUrl, durationMs, trim, sourceDurationMs };
}

/**
 * Compute a deterministic stagger delay for a sound based on its ID.
 * Using a hash instead of Math.random() ensures the delay is stable across renders,
 * so the timeline can show the correct offset before playback starts.
 */
function computeInitialDelay(soundId: string, maxDelayMs: number): number {
  if (maxDelayMs <= 0) return 0;
  // djb2-style hash → deterministic, sound-specific offset in [0, maxDelayMs)
  let hash = 5381;
  for (let i = 0; i < soundId.length; i++) {
    hash = ((hash << 5) + hash) ^ soundId.charCodeAt(i);
    hash = hash >>> 0; // keep unsigned 32-bit
  }
  return hash % Math.round(maxDelayMs);
}

/**
 * Finalize a 32-bit integer hash so a 1-bit difference in any input bit
 * (e.g. consecutive iteration indices, which differ only in low bits) is
 * diffused across all 32 bits. Without an avalanche, djb2's trailing ASCII
 * digit only toggles the low bits of the final value, so consecutive indices
 * hash to near-identical offsets and the "random" gaps collapse into fixed,
 * block-wise spacing (first N iterations all share one gap, next block another).
 */
function fmix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Compute a deterministic jitter offset for a sound's specific iteration.
 * Uses sound ID + iteration index to ensure the offset is stable across renders,
 * preventing timeline refreshes when metadata updates trigger re-extraction.
 *
 * The hash is run through an fmix32 avalanche so consecutive iteration indices
 * produce well-distributed, independent-looking offsets in [-maxJitterMs, maxJitterMs]
 * rather than the blocky values raw djb2 yields for incrementing indices.
 *
 * @param soundId - Unique sound identifier
 * @param iterationIndex - Zero-based iteration number (0, 1, 2, ...)
 * @param maxJitterMs - Maximum jitter magnitude in milliseconds
 * @returns Jitter offset in range [-maxJitterMs, maxJitterMs]
 */
export function computeIterationJitter(soundId: string, iterationIndex: number, maxJitterMs: number): number {
  if (maxJitterMs <= 0) return 0;

  // Combine soundId and iterationIndex for unique per-iteration hash
  const combined = `${soundId}#${iterationIndex}`;
  let hash = 5381;
  for (let i = 0; i < combined.length; i++) {
    hash = ((hash << 5) + hash) ^ combined.charCodeAt(i);
    hash = hash >>> 0;
  }

  // Avalanche: diffuse the low-bit differences of incrementing indices.
  hash = fmix32(hash);

  // Map hash to range [0, 1]
  const normalized = hash / 0x100000000;
  // Map to [-1, 1] then multiply by maxJitterMs
  return (normalized * 2 - 1) * maxJitterMs;
}

export interface GenerateLoopTimestampsArgs {
  /** Seed id so deterministic jitter offsets are stable per track. */
  soundId: string;
  /**
   * Seconds of each consecutive iteration, used to advance to the next start
   * (start_{i+1} = start_i + dur_i + gap_i). Falls back to the last entry then to
   * `fallbackDurationSec`. Absent/empty ⇒ the resolver (if any) then `fallbackDurationSec`.
   */
  durationSecPerIteration?: number[];
  /**
   * Resolve the duration (seconds) for a given iteration index when no explicit
   * `durationSecPerIteration` is available. Lets the caller drive spacing from the
   * variant assigned to each iteration, so tracks whose iterations use variants of
   * different lengths still advance by the correct per-iteration duration.
   */
  durationSecResolver?: (iterationIndex: number) => number | undefined;
  /** Duration to use when no per-iteration durations are provided. */
  fallbackDurationSec: number;
  /** Base gap (seconds) between the end of one clip and the start of the next. 0 = back-to-back. */
  intervalSec: number;
  /** Max deterministic per-iteration offset (seconds) applied to each gap (humanizing variability). */
  jitterSec: number;
  /** Timeline length (seconds). Iterations are generated from t=0 until this is reached. */
  timelineSec: number;
}

/**
 * Generate a default/repeated clip schedule as explicit timestamps (seconds).
 *
 * This is the materialisation of the old "interval mode" algorithm: the first
 * clip sits at t=0 (staggered by a deterministic initial delay when jitter > 0),
 * then each clip starts `clipDuration` + `interval ± jitter` after the previous
 * one, filling the timeline. It is used both as the reactive "auto" default for
 * tracks with no stored schedule and as the one-shot "Distribute evenly" tool.
 */
export function generateLoopTimestamps({
  soundId,
  durationSecPerIteration,
  durationSecResolver,
  fallbackDurationSec,
  intervalSec,
  jitterSec,
  timelineSec,
}: GenerateLoopTimestampsArgs): number[] {
  const jitterMs = Math.max(0, jitterSec) * 1000;
  const baseGapMs = Math.max(0, intervalSec) * 1000;
  const out: number[] = [];
  let tMs = jitterMs > 0 ? computeInitialDelay(soundId, jitterMs) : 0;
  let idx = 0;

  while (tMs < timelineSec * 1000 && out.length < AUDIO_TIMELINE.MAX_ITERATIONS_TO_DISPLAY) {
    out.push(parseFloat((tMs / 1000).toFixed(3)));
    // Advance by THIS iteration's own duration so iterations of different lengths
    // (e.g. different variants) keep a constant gap instead of overlapping.
    const perIter = durationSecPerIteration && durationSecPerIteration.length > 0
      ? durationSecPerIteration[idx] ?? durationSecPerIteration[durationSecPerIteration.length - 1]
      : durationSecResolver?.(idx);
    const durSec = perIter ?? fallbackDurationSec;
    const gapMs = Math.max(0, baseGapMs + computeIterationJitter(soundId, idx, jitterMs));
    tMs += Math.max(0, durSec) * 1000 + gapMs;
    idx++;
  }

  return out;
}

/**
 * Parse an authored timestamp to seconds.
 *
 * Authoring uses `"MM:SS"` strings, but after save/restore the serializer writes
 * store timestamps as plain numeric seconds. Treating a numeric `114.04` as
 * `MM:SS` produced `114*60 = 6842 s` — the "far away clip" bug. Accept both:
 * numbers pass through, `MM:SS` is parsed, any other string falls back to Number.
 */
export function parseAuthoredSeconds(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const s = String(value).trim();
  const m = s.match(/^(\d+):(\d+(?:\.\d+)?)$/);
  if (m) return parseInt(m[1], 10) * 60 + parseFloat(m[2]);
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Get color based on sound generation method
 * @param metadata - Sound metadata containing soundEvent
 * @returns Color hex string
 */
function getSoundColor(metadata: SoundMetadata): string {
  const soundEvent = metadata.soundEvent;

  if (!soundEvent) {
    return 'var(--color-primary)'; // Default to TTA color
  }

  // Imported sounds (uploaded)
  if (soundEvent.isUploaded) {
    return 'var(--color-material-start)';
  }

  // Library sounds (from BBC or Freesound)
  // Check if URL contains library indicators
  if (soundEvent.url && (soundEvent.url.includes('library') || soundEvent.url.includes('bbc') || soundEvent.url.includes('freesound'))) {
    return 'var(--color-success)';
  }

  // Text-to-Audio (TangoFlux generated)
  return 'var(--color-primary)';
}

/**
 * Extract timeline sounds from soundscape data (when schedulers don't exist)
 *
 * This function creates timeline visualization from configured sounds,
 * independent of whether sounds are currently playing/scheduled.
 * Used to keep timeline visible when sounds are stopped.
 *
 * Scheduling is purely timestamp-driven. A track either has an explicit
 * `soundTimestamps` entry (store) or is "auto" — in which case a default loop is
 * derived reactively from the event's interval_seconds (0 = back-to-back pack).
 *
 * @param soundMetadata - Map of sound metadata (contains buffers, URLs, display names)
 * @param timelineDuration - Timeline duration in milliseconds
 * @returns Array of TimelineSound objects ready for visualization
 */
export function extractTimelineSoundsFromData(
  soundMetadata: Map<string, SoundMetadata>,
  timelineDuration: number = AUDIO_TIMELINE.DEFAULT_DURATION_MS,
  soundEvents?: SoundEvent[],
  soundTrims?: Record<string, TrimRange>,
  soundTimestamps?: Record<string, number[]>,
  soundIterationDurations?: Record<string, number[]>,
  iterationLinks?: Record<string, IterationLink>,
  excludedIterations?: Record<string, number[]>,
  exclusionReasons?: Record<string, string>,
  iterationTrims?: Record<string, TrimRange>,
): TimelineSound[] {
  const timelineSounds: TimelineSound[] = [];

  console.log('[timeline:extract] === BEGIN === metadata.size:', soundMetadata.size,
    'soundEvents.length:', soundEvents?.length ?? 0);
  if (soundEvents?.length) {
    console.log('[timeline:extract] soundEvent IDs (first 10):',
      soundEvents.slice(0, 10).map((e: any) => ({ id: e.id, pi: e.prompt_index, sci: e.speech_card_index, cat: e.category })));
  }
  // Log metadata entries too
  const metaEntries = Array.from(soundMetadata.entries());
  if (metaEntries.length) {
    console.log('[timeline:extract] metadata entries (first 10):',
      metaEntries.slice(0, 10).map(([id, meta]) => ({
        id,
        pi: meta.soundEvent.prompt_index,
        sci: (meta.soundEvent as any).speech_card_index,
        cat: (meta.soundEvent as any).category,
        hasBuffer: !!meta.buffer,
      })));
  }

  // For multi-variant sounds (generated_X_0, generated_X_1, …) only render one track per
  // prompt_index — variant A of `trackVariants`, the id the schedule bake writes
  // `soundTimestamps` / `iterationLinks` under. It must not depend on which buffer
  // finished loading first or on the card's selected variant: a track whose id changes
  // between sessions shows another variant's schedule and the user's drags look lost.
  // All variants remain loaded in the AudioOrchestrator so per-iteration overrides still work.
  const primarySoundIds = new Set<string>();
  const loadedByPrompt = new Map<number, SoundMetadata['soundEvent'][]>();
  soundMetadata.forEach((metadata, soundId) => {
    const pi = metadata.soundEvent.prompt_index;
    if (pi === undefined) { primarySoundIds.add(soundId); return; }
    loadedByPrompt.set(pi, [...(loadedByPrompt.get(pi) ?? []), metadata.soundEvent]);
  });
  loadedByPrompt.forEach((loaded, pi) => {
    const variantA = soundEvents?.length ? trackVariants(pi, soundEvents)[0] : undefined;
    if (variantA && resolveSoundAudioUrl(variantA)) {
      // Not loaded yet → the track appears once variant A's buffer is in.
      if (soundMetadata.has(variantA.id)) primarySoundIds.add(variantA.id);
      return;
    }
    // Variant A has no audio file: fall back to the lowest loaded variant.
    primarySoundIds.add(orderVariants(loaded)[0].id);
  });
  console.log('[timeline:extract] dedup: prompts:', loadedByPrompt.size,
    'primarySoundIds.size:', primarySoundIds.size,
    'keys:', [...loadedByPrompt.keys()]);

  soundMetadata.forEach((metadata, soundId) => {
    if (!primarySoundIds.has(soundId)) {
      console.log('[timeline:extract] SKIP soundId:', soundId, 'reason: not primary');
      return;
    }
    if (!metadata.buffer) {
      console.log('[timeline:extract] SKIP soundId:', soundId, 'reason: no buffer');
      return;
    }

    const bufferDurationMs = metadata.buffer.duration * 1000;
    const trim = soundTrims?.[soundId];
    const soundDurationMs = trim ? bufferDurationMs * (trim.end - trim.start) : bufferDurationMs;

    // Override display name from soundEvents if available (reflects user renames via handleSaveName)
    const eventOverride = soundEvents?.find(e => e.id === soundId);
    const displayName = eventOverride?.display_name || metadata.soundEvent.display_name || soundId;

    // Get color based on generation method
    const color = getSoundColor(metadata);

    // ── Resolve the track's source schedule (seconds) ────────────────────────
    // Explicit store schedules (DAW drag, "Distribute evenly", orchestration) win
    // for EVERY category — including background. With no explicit entry a track is
    // "auto": background tiles back-to-back from 0, other tracks use their authored
    // timestamps or a loop from interval_seconds (0 = back-to-back pack).
    const rawEvent = metadata.soundEvent as any;
    const rawCategory = eventOverride?.category ?? (metadata.soundEvent as any).category;
    const isBackground = (() => {
      const cat = (rawCategory ?? '').toLowerCase().replace(/[\s-]+/g, '_');
      return cat === 'background' || cat === 'background_sound';
    })();
    const rawDurs = soundIterationDurations?.[soundId];
    const authored = rawEvent.timestamps?.length
      ? (rawEvent.timestamps as unknown[]).map(parseAuthoredSeconds)
      : null;
    const fallbackDurationSec = soundDurationMs / 1000;

    // Advance spacing by the duration of the variant actually assigned to each
    // iteration (via `iterationLinks`), so a track mixing variants of different
    // lengths still tiles / distributes without overlaps or gaps.
    const resolveIterationDurationSec = (idx: number): number | undefined => {
      const info = getIterationVariantInfo(
        soundId,
        idx,
        soundMetadata,
        metadata,
        iterationLinks,
        soundTrims,
        soundDurationMs,
        soundEvents,
        iterationTrims,
      );
      return info.durationMs > 0 ? info.durationMs / 1000 : undefined;
    };

    const explicitSec = soundTimestamps?.[soundId];
    let sourceSec: number[];
    if (explicitSec !== undefined) {
      sourceSec = explicitSec;
    } else if (isBackground) {
      sourceSec = generateLoopTimestamps({
        soundId,
        durationSecResolver: resolveIterationDurationSec,
        fallbackDurationSec,
        intervalSec: 0,
        jitterSec: 0,
        timelineSec: timelineDuration / 1000,
      });
    } else {
      sourceSec = authored ?? generateLoopTimestamps({
        soundId,
        durationSecPerIteration: rawDurs,
        durationSecResolver: resolveIterationDurationSec,
        fallbackDurationSec,
        intervalSec: rawEvent.current_interval_seconds ?? rawEvent.interval_seconds ?? 30,
        jitterSec: 0,
        timelineSec: timelineDuration / 1000,
      });
    }

    // ── Build visible clips: source timestamps (seconds) → ms, filtered to the
    // timeline bounds. Original index is tracked so the DAW can look up the
    // correct iterationLink badge even when earlier iterations are filtered out
    // (e.g. UNRESOLVED/out-of-range parametric slots).
    const rawMs = sourceSec.map((s) => s * 1000);
    console.log('[timeline:extract] soundId:', soundId, 'timelineDurMs:', timelineDuration,
      'rawTsMs:', rawMs.map(m => Math.round(m)));
    // Solver-excluded iterations are NEVER part of scheduledIterations (so they
    // are never scheduled/played/exported) — they only surface as ghost clips.
    const excludedIdxs = excludedIterations?.[soundId] ?? [];
    const iterations: number[] = [];
    const iterationOriginalIndices: number[] = [];
    const iterationDurationsMs: number[] = [];
    const iterationAudioUrls: string[] = [];
    const resolvedTrims: (TrimRange | undefined)[] = [];
    const iterationSourceDurationsMs: (number | undefined)[] = [];
    for (let idx = 0; idx < rawMs.length && iterations.length < AUDIO_TIMELINE.MAX_ITERATIONS_TO_DISPLAY; idx++) {
      if (excludedIdxs.includes(idx)) continue;
      const ms = rawMs[idx];
      if (ms >= 0 && ms < timelineDuration) {
        iterations.push(ms);
        iterationOriginalIndices.push(idx);
        const storeDur = rawDurs?.[idx];
        const fallbackDur = storeDur && storeDur > 0 ? storeDur : soundDurationMs;
        const variantInfo = getIterationVariantInfo(
          soundId,
          idx,
          soundMetadata,
          metadata,
          iterationLinks,
          soundTrims,
          fallbackDur,
          soundEvents,
          iterationTrims,
        );
        iterationDurationsMs.push(variantInfo.durationMs);
        iterationAudioUrls.push(variantInfo.audioUrl);
        resolvedTrims.push(variantInfo.trim);
        iterationSourceDurationsMs.push(variantInfo.sourceDurationMs);
      }
    }

    // ── Excluded iterations → display-only ghost clips at their authored time.
    // They are NOT in scheduledIterations (so never scheduled/played); the DAW
    // renders them hatched so the user sees what could not be placed strictly.
    const excludedClips = excludedIdxs
      .map((origIdx) => {
        const authoredSec = authored?.[origIdx];
        if (authoredSec == null) return null;
        const storeDur = rawDurs?.[origIdx];
        const durationMs = storeDur && storeDur > 0 ? storeDur : soundDurationMs;
        return {
          originalIndex: origIdx,
          startMs: authoredSec * 1000,
          durationMs,
          reason: exclusionReasons?.[`${soundId}-${origIdx}`],
        };
      })
      .filter((c): c is NonNullable<typeof c> => c !== null)
      // Hide a ghost once a real scheduled clip of this track covers its slot —
      // the user dragged/copied an iteration into the place the ghost marked.
      .filter((ghost) => {
        return !iterations.some((startMs, i) => {
          const durMs = iterationDurationsMs[i] ?? soundDurationMs;
          return startMs < ghost.startMs + ghost.durationMs && ghost.startMs < startMs + durMs;
        });
      });

    // Primary copy URL — used as fallback when iterationAudioUrls is absent
    const audioUrl = eventOverride
      ? resolveSoundAudioUrl(eventOverride)
      : metadata.soundEvent.url;

    // Map category → soundGroup for DAW grouping
    let soundGroup: 'background' | 'sound_event' | 'speech' | undefined;
    if (rawCategory) {
      const cat = rawCategory.toLowerCase().replace(/[\s-]+/g, '_');
      if (cat === 'background' || cat === 'background_sound') soundGroup = 'background';
      else if (cat === 'sound_event' || cat === 'sound event') soundGroup = 'sound_event';
      else if (cat === 'speech') soundGroup = 'speech';
    }

    // cardIndex  — always the 0-based config array position (even for speech-line
    //               TTS sounds where prompt_index encodes line+card together).
    // promptIndex — the sound's raw prompt_index from the backend, used for
    //               deduplication and variant/entity filtering.
    const rawPromptIndex = eventOverride?.prompt_index ?? metadata.soundEvent.prompt_index;
    const speechCardIndex = (eventOverride as any)?.speech_card_index ?? (metadata.soundEvent as any).speech_card_index;
    const cardIndex = (speechCardIndex != null) ? speechCardIndex : rawPromptIndex;

    timelineSounds.push({
      id: soundId,
      displayName,
      color,
      soundDurationMs,
      scheduledIterations: iterations,
      scheduledIterationOriginalIndices: iterationOriginalIndices,
      iterationDurationsMs,
      iterationAudioUrls,
      iterationTrims: resolvedTrims,
      iterationSourceDurationsMs,
      audioUrl: audioUrl || undefined,
      trimStartFraction: trim?.start,
      trimEndFraction: trim?.end,
      soundGroup,
      promptIndex: rawPromptIndex,
      cardIndex,
      ...(excludedIdxs.length > 0 ? { excludedIterations: excludedIdxs } : {}),
      ...(excludedClips.length > 0 ? { excludedClips } : {}),
    });
    console.log('[timeline:extract] ADDED soundId:', soundId,
      'displayName:', displayName,
      'promptIndex:', rawPromptIndex,
      'cardIndex:', cardIndex,
      'soundGroup:', soundGroup,
      'category:', rawCategory,
      'speechCardIndex:', speechCardIndex,
      'eventOverride:', !!eventOverride,
      'iterations:', iterations.length);
  });

  return timelineSounds;
}

/**
 * Format time in milliseconds to display string
 *
 * @param ms - Time in milliseconds
 * @returns Formatted time string (e.g., "1:23.4")
 */
function formatTimelineTime(ms: number): string {
  const totalSeconds = ms / 1000;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = (totalSeconds % 60).toFixed(1);

  if (minutes > 0) {
    return `${minutes}:${seconds.padStart(4, '0')}`;
  }

  return `${seconds}s`;
}

/**
 * Tooltip text for an iteration the schedule bake re-anchored to its written
 * time, e.g. "Couldn't follow after(Clara_1#2) (cycle broken): placed at its
 * written time 17.0s".
 */
export function formatReanchorReason(expression: string | undefined, reason: string, atSec: number): string {
  const link = expression?.trim() ? expression.trim() : 'its timing link';
  return `Couldn't follow ${link} (${reason}): placed at its written time ${formatTimelineTime(atSec * 1000)}`;
}
