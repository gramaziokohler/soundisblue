/**
 * Audio Controls Store
 *
 * Replaces useAudioControls hook. Manages all audio playback state globally so
 * SpeckleScene, SoundGenerationSection, and WaveSurferTimeline
 * can all read from one source of truth without prop drilling through page.tsx.
 *
 * Sync:  page.tsx must call syncGeneratedSounds() whenever soundGen.generatedSounds
 *        changes so that playAll / stopAll / handleVariantChange / handleVolumeChange
 *        have the correct sound list available.
 *
 * Undo covers the user-facing mix + timeline (see audioControlsPartialize) —
 * never play state, buffer metadata or the output device.
 *
 * Scheduling is purely timestamp-driven: `soundTimestamps[soundId]` is the only stored
 * schedule. A track with NO entry is an "auto" track — the timeline derives a default
 * loop from its event's interval_seconds (0 = back-to-back) reactively; the first DAW
 * edit freezes those positions into soundTimestamps (see ensureTrackMaterialized).
 */

import { create } from 'zustand';
import { temporal } from 'zundo';
import { devtools, persist, createJSONStorage } from 'zustand/middleware';
import { UNDO_HISTORY_LIMIT, undoEquality, runWithoutUndo, type RegisterTemporalStoreOptions } from './undoRedoRegistry';
import type { SoundState, SoundGenerationConfig } from '@/types';
import type { AmbisonicOrder, AmbisonicSendStatus, AmbisonicSendTransport, IterationLink, TrimRange, ClipVariationMode, ClipVariationOverride } from '@/types/audio';
import { iterationKey, remapIterationKeys, clearIterationKeysForSound } from '@/lib/audio/utils/iteration-keys';
import { trimmedDuration } from '@/lib/audio/utils/iteration-trim';
import { orderVariants, trackVariants } from '@/lib/audio/utils/variant-sound-id';
import { isParamExpression } from '@/lib/audio/utils/trigger-ref';
import {
  solveOrchestrateSchedule,
  scheduleEntryKey,
  resolveManualTimestamps,
  isPlacedTimestamp,
} from '@/lib/audio/orchestrate-schedule';
import { serializeTrackOverlaps } from '@/lib/audio/utils/serialize-track-overlaps';
import { parseAuthoredSeconds, formatReanchorReason } from '@/lib/audio/utils/timeline-utils';
import { computeTimelineOverrun } from '@/components/audio/daw/daw-overrun';
import { pausePreviewInstance, pauseAllPreviewInstances } from '@/lib/audio/previewRegistry';
import { requireAccount } from '@/lib/auth/requireAccount';
import { AMBISONIC_SEND, AUDIO_CONTROL, AUDIO_PLAYBACK, AUDIO_TIMELINE, AUDIO_OUTPUT, DEFAULT_DBFS, LISTENING_GAIN, STORAGE_KEYS, TTS_DEFAULT_LANGUAGE } from '@/utils/constants';
import { legacySoundVolumesToDbA } from '@/lib/audio/utils/calibrated-level';
import { apiService } from '@/services/api';
import { useSoundscapeStore } from './soundscapeStore';
import { useSpeckleEngineStore } from './speckleEngineStore';
import { useUIStore } from './uiStore';
import { useAnalysisStore } from './analysisStore';
import { createSceneGroupMixSlice, type SceneGroupMixSlice } from './sceneGroupMixSlice';
import { recordInflightJob, removeInflightJob } from '@/lib/job-tracker';
import type { ScenarioConfig } from '@/types/analysis';

/**
 * Write-through: when the active sound section belongs to a scenario card, persist any
 * DAW timeline-length change (inline DAW edit, bake auto-extend) back to that scenario's
 * own timelineDurationMs, so each scenario keeps its own sound-scene duration across
 * section switches and page refreshes. Non-scenario sections keep the global value.
 */
function syncTimelineToActiveScenario(ms: number): void {
  const active = useUIStore.getState().activeSoundParentIndex;
  if (active === null || active === undefined) return;
  const cfg = useAnalysisStore.getState().analysisConfigs[active];
  if (!cfg || cfg.type !== 'scenario') return;
  if (cfg.timelineDurationMs === ms) return;
  useAnalysisStore.getState().handleUpdateConfig(active, { timelineDurationMs: ms } as Partial<ScenarioConfig>);
}

/** Timeline bound of the currently-active scenario section (ms), or null when none. */
function getActiveScenarioTimelineMs(): number | null {
  const active = useUIStore.getState().activeSoundParentIndex;
  if (active === null || active === undefined) return null;
  const cfg = useAnalysisStore.getState().analysisConfigs[active];
  if (!cfg || cfg.type !== 'scenario') return null;
  const ms = cfg.timelineDurationMs;
  return ms && ms > 0 ? ms : null;
}

/**
 * Every sound ID that belongs to the same DAW track as `soundId` — i.e. all
 * variant copies sharing its `prompt_index`. Mute/solo are track-level: muting
 * any variant must silence the whole track (the timeline may play a different
 * copy per iteration). Falls back to `[soundId]` when the sound isn't known or
 * carries no `prompt_index`.
 */
function resolveTrackSoundIds(sounds: any[], soundId: string): string[] {
  const target = sounds.find((s) => s.id === soundId);
  const pi = target?.prompt_index;
  if (pi === undefined || pi === null) return [soundId];
  const ids = sounds.filter((s) => s.prompt_index === pi).map((s) => s.id);
  return ids.length > 0 ? ids : [soundId];
}

/**
 * A clip trim is a fraction of its variant's buffer — once a clip switches to a
 * different variant (different length/content) the old trim is meaningless, so
 * drop it for every key whose `variantIndex` actually changes.
 */
function dropTrimsOnVariantChange(
  trims: Record<string, TrimRange>,
  prevLinks: Record<string, IterationLink>,
  keys: string[],
  link: Partial<IterationLink>,
): Record<string, TrimRange> {
  if (link.variantIndex === undefined) return trims;
  const stale = keys.filter(
    (k) => trims[k] && (prevLinks[k]?.variantIndex ?? 0) !== link.variantIndex,
  );
  if (stale.length === 0) return trims;
  const next = { ...trims };
  stale.forEach((k) => delete next[k]);
  return next;
}


/** A clip's trim override + the variant it is relative to, carried onto a duplicate/paste. */
export interface ClipTrimCopy {
  trim: TrimRange;
  variantIndex?: number;
}

/** True for background cards: the bake pins them and never reads their plan. */
function isBackgroundConfig(config: SoundGenerationConfig): boolean {
  const normCat = (config.category ?? '').toLowerCase().replace(/[\s_-]+/g, '_');
  return normCat === 'background' || normCat === 'background_sound';
}

/**
 * Index of the orchestrated, non-background card whose primary timeline sound
 * is `soundId`, else null — the cards whose plan has one slot per DAW clip.
 */
function orchestratedConfigIndex(
  state: Pick<AudioControlsStoreState, '_soundConfigs' | '_generatedSounds'>,
  soundId: string,
): number | null {
  const idx = state._soundConfigs.findIndex(
    (c, i) => !!c.orchestrateMeta && !isBackgroundConfig(c)
      && trackVariants(i, state._generatedSounds)[0]?.id === soundId,
  );
  return idx >= 0 ? idx : null;
}

/**
 * 0-based variant a clip plays: its DAW link, else its orchestrated plan's
 * variant, else the first. Read it BEFORE an insert re-keys the track.
 */
export function readClipVariantIndex(soundId: string, iterationIndex: number): number {
  const state = useAudioControlsStore.getState();
  const linked = state.iterationLinks[iterationKey(soundId, iterationIndex)]?.variantIndex;
  if (linked !== undefined) return linked;
  const meta = state._soundConfigs[orchestratedConfigIndex(state, soundId) ?? -1]?.orchestrateMeta;
  return (meta?.variants[iterationIndex] ?? 1) - 1;
}

export interface AudioControlsStoreState extends SceneGroupMixSlice {
  // ── State ──
  individualSoundStates: Record<string, SoundState>;
  selectedVariants: Record<number, number>;
  /** The user's fader level per sound (dB(A) at 1 m), keyed by the track's primary variant id. */
  soundVolumes: Record<string, number>;
  soundTrims: Record<string, TrimRange>;
  /** Mute intent (variant ids). Resolve what is silent with computeMuteSolo / useMuteSolo. */
  mutedSounds: Set<string>;
  /**
   * Every variant sound id of each soloed track (several tracks may be soloed).
   * Non-empty = solo mode: only these tracks are audible, scoped to the active scene (see computeMuteSolo).
   */
  soloedSounds: Set<string>;
  previewingSoundId: string | null;
  /** Fixed timeline length in milliseconds — both visual and audio are bounded to this. */
  timelineDurationMs: number;
  /** Internal: synced from useSoundGeneration. Used by playAll / stopAll / handleVariantChange. */
  _generatedSounds: any[];
  /** Internal: synced from soundscapeStore. Used by bakeOrchestrateSchedule. */
  _soundConfigs: SoundGenerationConfig[];
  /** Actual decoded audio buffer durations (seconds), keyed by soundId. Set by SoundSphereManager on load. */
  soundBufferDurations: Record<string, number>;
  /**
   * Per-sound explicit playback timestamps in seconds. This is the ONLY stored
   * schedule. A track with NO entry is "auto": the timeline derives a default
   * loop from its event's interval_seconds (see extractTimelineSoundsFromData).
   */
  soundTimestamps: Record<string, number[]>;
  /**
   * Per-sound loopable flag, keyed by soundId. When true, DAW playback
   * narrows to the detected loop region (the sound's trim) and applies a seam
   * fade so the loop wraps without clicking.
   */
  soundLoopable: Record<string, boolean>;
  /** Per-sound flag while loop analysis is running (id → true). */
  loopAnalysisInProgress: Record<string, boolean>;
  /**
   * Per-iteration audio durations in seconds, keyed by soundId.
   * Parallel to soundTimestamps — each entry matches the iteration array length.
   * Used so that DAW blocks show the correct visual width when variants have different lengths.
   */
  soundIterationDurations: Record<string, number[]>;
  /**
   * Per-sound iteration indices the orchestrate solver EXCLUDED because a link
   * could not be satisfied strictly (cycle, bad ref, missing duration, no
   * anchor). Keyed by soundId; persisted so the DAW can mark them across refresh.
   */
  excludedIterations: Record<string, number[]>;
  /** Reason per excluded iteration. Key = `${soundId}-${iterationIndex}`. */
  exclusionReasons: Record<string, string>;
  /**
   * Iterations whose timing link could not be followed, so the bake placed
   * them at their written (authored) time. Key = `${soundId}-${iterationIndex}`.
   * The DAW outlines them lightly; dragging the clip clears the entry. Derived
   * by every bake (one runs on load), so never persisted.
   */
  reanchorReasons: Record<string, string>;
  /** True while bakeOrchestrateSchedule is asynchronously computing; used to show a loading UI. */
  isBakingSchedule: boolean;
  /** True when bake ran before all variant buffers were loaded; DFS is deferred.
   *  Cleared to false once all durations are known and DFS has run successfully. */
  isDeferredCycleBakePending: boolean;
  /** Internal: set to true by playAll() so PlaybackSchedulerService applies stagger.
   *  Consumed and cleared on the first updateSoundPlayback call. */
  _pendingPlayAllStagger: boolean;
  /**
   * Monotonic nonce bumped on every playAll(). Lets UI (e.g. the right sidebar
   * handle) react to a "Play all" press without subscribing to play state.
   * Transient — never persisted.
   */
  playAllNonce: number;
  /** Internal: true while any generation holds the bake gate (suppress bake mid-gen). */
  _generationInProgress: boolean;
  /**
   * Per-iteration overrides.  Key = `${soundId}-${iterationIndex}`.
   * Stores variant and/or entity overrides for individual DAW blocks.
   */
  iterationLinks: Record<string, IterationLink>;
  /**
   * Per-clip trim overrides set by dragging a DAW clip's edges. Key =
   * `${soundId}-${iterationIndex}` (same keys as iterationLinks, remapped with
   * them on insert/remove). Fractions (0–1) of the clip's variant source buffer;
   * an entry REPLACES that variant's card trim (`soundTrims`) for this clip only.
   */
  iterationTrims: Record<string, TrimRange>;
  /**
   * Hand-set pitch / level of single occurrences (DAW clip menu). Key =
   * `${soundId}-${iterationIndex}`, remapped with iterationTrims. Absent = the
   * automatic, hash-seeded variation (lib/audio/utils/clip-variation.ts).
   */
  iterationVariations: Record<string, ClipVariationOverride>;
  /** Per-sound variation range (sound card chip). Absent = CLIP_VARIATION.DEFAULT_MODE. */
  soundVariationModes: Record<string, ClipVariationMode>;

  // ── Sync ──
  syncGeneratedSounds: (sounds: any[]) => void;
  syncSoundConfigs: (configs: SoundGenerationConfig[]) => void;

  // ── Actions ──
  toggleSound: (soundId: string) => void;
  handleVariantChange: (promptIdx: number, variantIdx: number) => void;
  /** Set a sound's fader level (dB(A) at 1 m). */
  handleVolumeChange: (soundId: string, levelDbA: number) => void;
  handleTimestampsChange: (soundId: string, timestamps: number[]) => void;
  /** Apply timestamp updates for multiple tracks in a single store commit — one undo entry per gesture, instead of one per affected track. */
  handleTimestampsChangeBatch: (updates: Record<string, number[]>) => void;
  handleRemoveTimestamp: (soundId: string, iterationIndex: number) => void;
  /**
   * Shift iterationLinks + iterationTrims for one track so a newly-inserted clip at
   * `insertAt` doesn't silently reassign existing overrides. `copy` (read from the
   * source clip, see `readClipTrimCopy`) gives the new clip the same trim — and the
   * variant that trim is relative to — so duplicate / paste keep the trim.
   * `sourceVariant` (0-based, from `readClipVariantIndex` before any insert)
   * gives the new slot of an orchestrated plan the source clip's variant.
   */
  remapIterationLinksForInsert: (soundId: string, insertAt: number, copy?: ClipTrimCopy, sourceVariant?: number) => void;
  /**
   * Set (or clear with `null`) one clip's trim override. When `newStartSec` is
   * given, that iteration's timestamp is written in the SAME commit (left-edge
   * trims move the clip start) — one undo entry. Re-bakes orchestrate schedules
   * so trigger-linked dependents follow the clip's new length.
   */
  setIterationTrim: (soundId: string, iterationIndex: number, trim: TrimRange | null, newStartSec?: number) => void;
  setIterationLink: (soundId: string, iterationIndex: number, link: Partial<IterationLink>) => void;
  /** Apply one override (variant / entity) to every listed iteration of a track in a single store commit. */
  setIterationLinkForAllIterations: (soundId: string, iterationIndices: number[], link: Partial<IterationLink>) => void;
  clearIterationLink: (soundId: string, iterationIndex: number) => void;
  clearAllIterationLinksForSound: (soundId: string) => void;
  /** Re-derive every iteration link's stored `entityPosition` from the current
   *  config entity bounds (called after a model update moves linked objects). */
  refreshIterationEntityPositions: () => void;
  handleMute: (soundId: string) => void;
  handleSolo: (soundId: string) => void;
  setSoundTrim: (soundId: string, trim: TrimRange) => void;
  /**
   * Toggle "loopable" for a generated sound. Turning it on runs the client-side
   * loop analysis against `url`, then narrows the sound's trim to the detected
   * periodic loop region (so DAW playback loops seamlessly with a seam
   * fade). Turning it off restores nothing else — the trim is left wherever it
   * landed so the user can keep a manual trim if desired.
   */
  toggleSoundLoopable: (soundId: string, url: string) => Promise<void>;
  setTimelineDurationMs: (ms: number) => void;
  resetTimelineDurationMs: () => void;
  /**
   * Calibration level of every sound file (dBFS): files are calibrated to it and each
   * sound's dB(A) level is played relative to it. Internal (no longer a user setting).
   */
  globalBaseDbfs: number;
  setGlobalBaseDbfs: (dbfs: number) => void;
  resetGlobalBaseDbfs: () => void;
  /** Language/accent passed to Gemini 3.8 TTS as `speech_config.language`. */
  ttsLanguage: string;
  setTtsLanguage: (lang: string) => void;
  /**
   * Scene listening gain (dB) on the master bus, before the limiter. Saved with the
   * scene (`global_settings.listening_gain_db`); a new scene starts at
   * LISTENING_GAIN.NEW_SCENE_DB, a scene saved before it at 0 dB.
   */
  listeningGainDb: number;
  setListeningGainDb: (db: number) => void;
  /**
   * Selected audio output device (`AudioDeviceInfo.deviceId`). The sentinel
   * AUDIO_OUTPUT.DEFAULT_DEVICE_ID routes playback to the system default output.
   */
  outputDeviceId: string;
  setOutputDeviceId: (deviceId: string) => void;
  /**
   * Multichannel ambisonic send (16-ch AmbiX to Dante / a DAW). Session-only so a
   * reload never silently diverts playback away from the headphones.
   */
  ambisonicSendEnabled: boolean;
  setAmbisonicSendEnabled: (enabled: boolean) => void;
  /** Device the send is routed to (persisted; independent of `outputDeviceId`). */
  ambisonicSendDeviceId: string;
  setAmbisonicSendDeviceId: (deviceId: string) => void;
  /**
   * How the send leaves the browser: an output device, or the local ASIO bridge.
   * Not persisted — set from the detected OS by `useAmbisonicSendSync` (Windows → bridge).
   */
  ambisonicSendTransport: AmbisonicSendTransport;
  setAmbisonicSendTransport: (transport: AmbisonicSendTransport) => void;
  /** WebSocket URL of the local ASIO bridge (persisted). */
  ambisonicSendBridgeUrl: string;
  /** Send order: 3 (16 ch, dome) … 1 (4 ch, small virtual devices). Persisted. */
  ambisonicSendOrder: AmbisonicOrder;
  setAmbisonicSendOrder: (order: AmbisonicOrder) => void;
  /** Rotate the sent field with the listener (camera) vs keep it world-fixed (persisted). */
  ambisonicSendRotateWithListener: boolean;
  setAmbisonicSendRotateWithListener: (enabled: boolean) => void;
  /** Last status reported by the orchestrator (session-only). */
  ambisonicSendStatus: AmbisonicSendStatus | null;
  setAmbisonicSendStatus: (status: AmbisonicSendStatus | null) => void;
  /** Master output volume (0..1), persisted as a UI preference and mirrored onto the AudioOrchestrator by SceneVolumeButton. */
  masterVolume: number;
  setMasterVolume: (volume: number) => void;
  /** Mute (volume 0) or restore the default master volume — bottom-bar button and `M` shortcut. */
  toggleMasterMute: () => void;
  /** Set actual buffer duration for a sound — called by SoundSphereManager on buffer load. */
  setSoundBufferDuration: (soundId: string, durationSec: number) => void;
  /**
   * Hold the mid-generation bake gate. Generations run concurrently (parallel
   * scenes), so the gate is a counter: it opens once every hold is released.
   */
  acquireGenerationHold: () => void;
  /** Release one hold taken with acquireGenerationHold. */
  releaseGenerationHold: () => void;
  /**
   * Called once after orchestrate pipeline sends configs to sound generation.
   * Sets iterationLinks (variant + entity per iteration) from orchestrateMeta.
   *
   * `preserveExisting: true` is the passive mode (re-syncs after unrelated
   * edits): it only fills iterations that have no link yet and never overwrites
   * a variant/entity the user picked in the DAW. Only an authoritative
   * orchestrator result (fresh generation, re-orchestrate) may overwrite them.
   */
  setOrchestrateIterationLinks: (configs: SoundGenerationConfig[], opts?: { preserveExisting?: boolean }) => void;
  /**
   * Re-bakes all orchestrate schedule timestamps from the dependency graph.
   * Safe to call repeatedly — only updates when values change.
   * Call after: initial config load, each sound generation, or trim changes.
   * @param onDone Optional callback fired after the (async) bake applies its result.
   * @param opts Optional. `notify: true` marks this as an authoritative bake that
   *   may surface orchestrate warnings (exclusions / authored-fallback placement /
   *   self-overlap) as toasts. Only the orchestrator-agent job (initial finalize +
   *   re-orchestrate) sets it — passive re-bakes (buffer loads, timeline edits,
   *   project restore) must stay silent to avoid toast spam.
   */
  bakeOrchestrateSchedule: (onDone?: () => void, opts?: { notify?: boolean }) => void;
  handlePreviewPlayPause: (soundId: string) => void;
  handlePreviewStop: (soundId: string) => void;
  stopSoundcardPreview: () => void;
  playAll: () => void;
  pauseAll: () => void;
  stopAll: () => void;
  isAnyPlaying: () => boolean;
  /** Restore per-sound volumes after a soundscape load. */
  restoreVolumes: (volumes: Record<string, number>) => void;
  /** Restore the stored per-track timestamps after a soundscape load. Tracks without an entry stay "auto". */
  restoreSoundTimestamps: (timestamps: Record<string, number[]>) => void;
  /** Restore persisted per-iteration exclusions after a soundscape load. */
  restoreExclusions: (excluded: Record<string, number[]>, reasons: Record<string, string>) => void;
  /**
   * Remove one iteration from the exclusion set (and its reason). Used when the
   * user manually places/duplicates a clip onto an excluded slot — the hatched
   * ghost disappears because the user has taken over that iteration.
   */
  clearIterationExclusion: (soundId: string, iterationIndex: number) => void;
  /** Drop the re-anchored highlight of one iteration (the user placed it by hand). */
  clearIterationReanchor: (soundId: string, iterationIndex: number) => void;
  /** Set (or clear with `null`) one occurrence's hand-set variation. */
  setIterationVariation: (soundId: string, iterationIndex: number, override: ClipVariationOverride | null) => void;
  /** Variation range of every occurrence of one sound (off / subtle / strong). */
  setSoundVariationMode: (soundId: string, mode: ClipVariationMode) => void;
  /** Domain load: restore saved variations. */
  restoreVariations: (iterationVariations: Record<string, ClipVariationOverride>, modes: Record<string, ClipVariationMode>) => void;
  /** Remove a track's stored schedule entirely — it returns to its auto default loop. */
  clearSoundTimestampsEntry: (soundId: string) => void;
  /**
   * Drop every stored per-sound schedule/state for the given ids. Used right
   * after a fresh generation so a reused sound id (config indices are recycled
   * across scenarios/models) cannot inherit a stale manual timestamp from a
   * previous soundscape via the persisted `soundTimestamps`.
   */
  clearSoundTimestampsFor: (soundIds: string[]) => void;
  restoreIterationLinks: (links: Record<string, IterationLink>) => void;
  restoreIterationTrims: (trims: Record<string, TrimRange>) => void;
  restoreMuteSolo: (mutedSoundIds: string[], soloedSoundIds: string[]) => void;
  /**
   * Snapshot of the LAST orchestrator-produced schedule (per-track timestamps +
   * iteration links), captured right after an orchestrate bake. "Reset track"
   * restores a track from this so it reverts to the orchestrator's result rather
   * than to an empty/auto loop.
   */
  orchestrateResult: {
    timestamps: Record<string, number[]>;
    iterationLinks: Record<string, IterationLink>;
  } | null;
  /** Capture the current schedule as the orchestrator result (called after an orchestrate bake). */
  saveOrchestrateResult: () => void;
  /** Restore a track from the saved orchestrator result; falls back to clearing it. */
  resetTrack: (soundId: string) => void;
  /**
   * Drop all per-sound state (timestamps / iteration durations / volumes / trims
   * / loop flags / iterationLinks / mute-solo membership) for the given sound IDs.
   * Used when a sound config is deleted so its orphaned schedule can never be
   * baked back into the timeline, then re-bakes the parametric schedule.
   */
  pruneSounds: (soundIds: string[]) => void;
  /**
   * Copy per-sound DAW state (timestamps / iteration durations / volumes / trims
   * / loop flags / iterationLinks / iterationTrims / mute / orchestrator result)
   * from each source id to its copy (`idMap`: source → copy). Used by a sound
   * scene duplicate so the copy plays the same edited timeline.
   */
  copySoundState: (idMap: Record<string, string>) => void;
}

// ─── Partialize (exported for snapshot registry) ───────────────────────────

// The user-facing mix + timeline. Play state, buffer metadata and the output
// device (hardware routing, not project content) are not history. Every action
// replaces these objects (never mutates), so references are safe in history.
// The orchestrate bake is a derived recomputation and runs untracked.
export const audioControlsPartialize = (state: AudioControlsStoreState) => ({
  soundVolumes: state.soundVolumes,
  soundTrims: state.soundTrims,
  iterationTrims: state.iterationTrims,
  iterationVariations: state.iterationVariations,
  soundVariationModes: state.soundVariationModes,
  iterationLinks: state.iterationLinks,
  selectedVariants: state.selectedVariants,
  mutedSounds: state.mutedSounds,
  soloedSounds: state.soloedSounds,
  mutedGroups: state.mutedGroups,
  soloedGroups: state.soloedGroups,
  groupVolumesDb: state.groupVolumesDb,
  timelineDurationMs: state.timelineDurationMs,
  globalBaseDbfs: state.globalBaseDbfs,
  ttsLanguage: state.ttsLanguage,
  listeningGainDb: state.listeningGainDb,
  soundTimestamps: state.soundTimestamps,
  soundLoopable: state.soundLoopable,
  excludedIterations: state.excludedIterations,
  exclusionReasons: state.exclusionReasons,
});

export const audioControlsUndo: RegisterTemporalStoreOptions<
  AudioControlsStoreState,
  ReturnType<typeof audioControlsPartialize>
> = { partialize: audioControlsPartialize };

// Module-level counter used to cancel superseded bake calls (set inside setTimeout).
/** Concurrent generations holding the bake gate (see acquireGenerationHold). */
let _generationHolds = 0;

let _pendingBakeId = 0;
// Carried across superseded bakes: if the bake that requested a callback is
// replaced by a newer bake (e.g. a late buffer load), the newer bake invokes it
// instead — so the final applied schedule is the one captured.
let _pendingBakeOnDone: (() => void) | null = null;
// Carried across superseded bakes (like `_pendingBakeOnDone`): true when an
// authoritative orchestrator-job bake requested user-facing reporting. The next
// bake that actually completes reports (a deferred authoritative bake carries
// the flag to the later, duration-complete bake).
let _pendingBakeNotify = false;
// Signature of the last broken-link set surfaced to the user, so a persistent
// failure (e.g. a cycle) does not fire a toast on every re-bake.
let _lastReportedBrokenLinks = '';
// Signature of the last same-track overlap serialization, so it does not re-toast.
let _lastReportedSelfOverlap = '';
// Signature of the last authored-fallback set, so the warning does not re-toast.
let _lastReportedFallbacks = '';

export const useAudioControlsStore = create<AudioControlsStoreState>()(
  persist(
    temporal(
      devtools(
      (set, get) => ({
        // ── Initial state ──
        individualSoundStates: {},
        selectedVariants: {},
        soundVolumes: {},
        soundTrims: {},
        mutedSounds: new Set(),
        soloedSounds: new Set(),
        // Group mute / solo / fader (keys `sceneId::groupId`) and their actions.
        ...createSceneGroupMixSlice(set),
        previewingSoundId: null,
        timelineDurationMs: AUDIO_PLAYBACK.TIMELINE_FIXED_DURATION_MS,
        globalBaseDbfs: DEFAULT_DBFS,
        ttsLanguage: TTS_DEFAULT_LANGUAGE,
        outputDeviceId: AUDIO_OUTPUT.DEFAULT_DEVICE_ID,
        ambisonicSendEnabled: false,
        ambisonicSendDeviceId: AUDIO_OUTPUT.DEFAULT_DEVICE_ID,
        ambisonicSendOrder: AMBISONIC_SEND.DEFAULT_ORDER,
        ambisonicSendTransport: 'device',
        ambisonicSendBridgeUrl: AMBISONIC_SEND.BRIDGE.DEFAULT_URL,
        ambisonicSendRotateWithListener: AMBISONIC_SEND.DEFAULT_ROTATE_WITH_LISTENER,
        ambisonicSendStatus: null,
        listeningGainDb: LISTENING_GAIN.NEW_SCENE_DB,
        masterVolume: AUDIO_CONTROL.MASTER_VOLUME.MAX,
        _generatedSounds: [],
        _soundConfigs: [],
        soundBufferDurations: {},
        soundTimestamps: {},
        soundLoopable: {},
        loopAnalysisInProgress: {},
        soundIterationDurations: {},
        excludedIterations: {},
        exclusionReasons: {},
        reanchorReasons: {},
        isBakingSchedule: false,
        isDeferredCycleBakePending: false,
        _pendingPlayAllStagger: false,
        playAllNonce: 0,
        _generationInProgress: false,
        iterationLinks: {},
        iterationTrims: {},
        iterationVariations: {},
        soundVariationModes: {},
        orchestrateResult: null,

        // ── Sync ──
        syncGeneratedSounds: (sounds) => {
          set({ _generatedSounds: sounds }, false, 'audio/syncGeneratedSounds');
        },

        syncSoundConfigs: (configs) =>
          set({ _soundConfigs: configs }, false, 'audio/syncSoundConfigs'),

        setSoundBufferDuration: (soundId, durationSec) => {
          set(
            (state) => ({ soundBufferDurations: { ...state.soundBufferDurations, [soundId]: durationSec } }),
            false,
            'audio/setSoundBufferDuration',
          );
          // Skip the rebake when generation is in progress — the final bake
          // runs once when generation completes.
          if (!get()._generationInProgress) {
            get().bakeOrchestrateSchedule();
          }
        },

        acquireGenerationHold: () => {
          _generationHolds += 1;
          if (!get()._generationInProgress) set({ _generationInProgress: true }, false, 'audio/acquireGenerationHold');
        },

        releaseGenerationHold: () => {
          _generationHolds = Math.max(0, _generationHolds - 1);
          if (_generationHolds === 0 && get()._generationInProgress) {
            set({ _generationInProgress: false }, false, 'audio/releaseGenerationHold');
          }
        },

        // ── Actions ──
        toggleSound: (soundId) =>
          set(
            (state) => {
              const current = state.individualSoundStates[soundId] || 'stopped';
              return {
                individualSoundStates: {
                  ...state.individualSoundStates,
                  [soundId]: current === 'playing' ? 'paused' : 'playing',
                },
              };
            },
            false,
            'audio/toggleSound',
          ),

        handleVariantChange: (promptIdx, variantIdx) => {
          // Timeline playback is intentionally decoupled from the card variant selector.
          // Only update selectedVariants (drives sphere display + card preview) and
          // transfer the preview sound ID if the user was previewing the old variant.
          // individualSoundStates is NOT touched so the timeline keeps playing variant 0.
          const { _generatedSounds, selectedVariants, previewingSoundId } = get();

          const byPrompt: Record<number, any[]> = {};
          _generatedSounds.forEach((s) => {
            const idx = s.prompt_index ?? 0;
            if (!byPrompt[idx]) byPrompt[idx] = [];
            byPrompt[idx].push(s);
          });

          let sounds = byPrompt[promptIdx];

          // If promptIdx is a card index (not found directly), it may be a
          // speech-line TTS card where sounds encode the card index as
          // prompt_index = cardIndex * 10000 + lineIdx.
          if (!sounds) {
            sounds = _generatedSounds.filter((s) => {
              const pi = s.prompt_index ?? 0;
              return pi >= 10000 && Math.floor(pi / 10000) === promptIdx;
            });
          }
          sounds = orderVariants(sounds);

          if (!sounds || sounds.length === 0) return;

          const oldVariantIdx = selectedVariants[promptIdx] || 0;
          const oldSound = sounds[oldVariantIdx];
          const newSound = sounds[variantIdx];
          const wasPreviewPlaying = oldSound && previewingSoundId === oldSound.id;

          set(
            {
              selectedVariants: { ...selectedVariants, [promptIdx]: variantIdx },
              previewingSoundId:
                wasPreviewPlaying && newSound ? newSound.id : previewingSoundId,
            },
            false,
            'audio/handleVariantChange',
          );
        },

        handleVolumeChange: (soundId, levelDbA) =>
          set(
            (state) => ({ soundVolumes: { ...state.soundVolumes, [soundId]: levelDbA } }),
            false,
            'audio/handleVolumeChange',
          ),

        handleTimestampsChange: (soundId, timestamps) => {
          // No stopAll(): the transport rebuilds its score reactively (see
          // Transport.ts) — dragging/deleting/duplicating a clip no longer needs to
          // interrupt playback for the change to take effect on the next tick.
          set(
            (state) => ({
              soundTimestamps: { ...state.soundTimestamps, [soundId]: timestamps },
            }),
            false,
            'audio/handleTimestampsChange',
          );
        },

        handleTimestampsChangeBatch: (updates) => {
          // No stopAll(): see handleTimestampsChange. A single set() call here means
          // one drag that propagates through several trigger-linked tracks produces
          // exactly one undo entry, instead of one per affected track.
          set(
            (state) => ({
              soundTimestamps: { ...state.soundTimestamps, ...updates },
            }),
            false,
            'audio/handleTimestampsChangeBatch',
          );
        },

        handleRemoveTimestamp: (soundId, iterationIndex) => {
          set(
            (state) => {
              const timestamps = state.soundTimestamps[soundId] ?? [];
              const newTimestamps = timestamps.filter((_, i) => i !== iterationIndex);

              // Remap iterationLinks/iterationTrims so overrides on iterations AFTER
              // the removed one keep following their own clip instead of being
              // silently reassigned by the array-index shift — this was one of two
              // root causes of variant/entity overrides appearing to "revert" after
              // deleting an earlier clip. The removed clip's own overrides drop.
              const shiftDown = (idx: number) =>
                idx === iterationIndex ? null : idx > iterationIndex ? idx - 1 : idx;

              return {
                soundTimestamps: { ...state.soundTimestamps, [soundId]: newTimestamps },
                iterationLinks: remapIterationKeys(state.iterationLinks, soundId, shiftDown),
                iterationTrims: remapIterationKeys(state.iterationTrims, soundId, shiftDown),
                iterationVariations: remapIterationKeys(state.iterationVariations, soundId, shiftDown),
              };
            },
            false,
            'audio/handleRemoveTimestamp',
          );
          // An orchestrated track's plan has one slot per clip: drop it there too,
          // or the next bake (a drag, a reload) brings the deleted clip back.
          const configIndex = orchestratedConfigIndex(get(), soundId);
          if (configIndex !== null) {
            useSoundscapeStore.getState().removeOrchestratePlanIteration(configIndex, iterationIndex);
          }
        },

        remapIterationLinksForInsert: (soundId, insertAt, copy, sourceVariant) => {
          set(
            (state) => {
              // Shift every override at/after `insertAt` up by one index — used
              // when a new clip (e.g. from duplicate) is spliced into the middle of a
              // track's timestamp array, so existing overrides keep following their
              // own clip instead of the array-index shift silently reassigning them.
              const shiftUp = (idx: number) => (idx >= insertAt ? idx + 1 : idx);
              const iterationTrims = remapIterationKeys(state.iterationTrims, soundId, shiftUp);
              const iterationLinks = remapIterationKeys(state.iterationLinks, soundId, shiftUp);
              if (copy) {
                const newKey = iterationKey(soundId, insertAt);
                iterationTrims[newKey] = { ...copy.trim };
                // The trim is relative to the source clip's variant buffer, so the
                // copy must play that same variant for the trim to stay valid.
                if (copy.variantIndex !== undefined) {
                  iterationLinks[newKey] = { ...iterationLinks[newKey], variantIndex: copy.variantIndex };
                }
              }
              const iterationVariations = remapIterationKeys(state.iterationVariations, soundId, shiftUp);
              return { iterationLinks, iterationTrims, iterationVariations };
            },
            false,
            'audio/remapIterationLinksForInsert',
          );
          // Give the new clip its own (hand-placed) slot in an orchestrated plan,
          // or the next bake drops it and shifts the clips after it.
          const configIndex = orchestratedConfigIndex(get(), soundId);
          if (configIndex !== null) {
            useSoundscapeStore.getState().insertOrchestratePlanIteration(
              configIndex, insertAt, (copy?.variantIndex ?? sourceVariant ?? 0) + 1,
            );
          }
        },

        setIterationTrim: (soundId, iterationIndex, trim, newStartSec) => {
          set(
            (state) => {
              const key = iterationKey(soundId, iterationIndex);
              const iterationTrims = { ...state.iterationTrims };
              if (trim) iterationTrims[key] = { start: trim.start, end: trim.end };
              else delete iterationTrims[key];
              if (newStartSec === undefined) return { iterationTrims };
              const timestamps = [...(state.soundTimestamps[soundId] ?? [])];
              timestamps[iterationIndex] = parseFloat(Math.max(0, newStartSec).toFixed(3));
              return {
                iterationTrims,
                soundTimestamps: { ...state.soundTimestamps, [soundId]: timestamps },
              };
            },
            false,
            'audio/setIterationTrim',
          );
          // Trigger-linked dependents (after / alignEnd) follow the new clip length.
          if (get()._soundConfigs.some(c => c.orchestrateMeta)) {
            get().bakeOrchestrateSchedule();
          }
        },

        setIterationLink: (soundId, iterationIndex, link) =>
          set(
            (state) => {
              const key = iterationKey(soundId, iterationIndex);
              const existing = state.iterationLinks[key] ?? {};
              return {
                iterationLinks: { ...state.iterationLinks, [key]: { ...existing, ...link } },
                iterationTrims: dropTrimsOnVariantChange(state.iterationTrims, state.iterationLinks, [key], link),
              };
            },
            false,
            'audio/setIterationLink',
          ),

        setIterationLinkForAllIterations: (soundId, iterationIndices, link) =>
          set(
            (state) => {
              if (iterationIndices.length === 0) return {};
              const next = { ...state.iterationLinks };
              const keys = iterationIndices.map((i) => iterationKey(soundId, i));
              for (const key of keys) {
                next[key] = { ...(next[key] ?? {}), ...link };
              }
              return {
                iterationLinks: next,
                iterationTrims: dropTrimsOnVariantChange(state.iterationTrims, state.iterationLinks, keys, link),
              };
            },
            false,
            'audio/setIterationLinkForAllIterations',
          ),

        clearIterationLink: (soundId, iterationIndex) =>
          set(
            (state) => {
              const key = `${soundId}-${iterationIndex}`;
              const { [key]: _removed, ...rest } = state.iterationLinks;
              return {
                iterationLinks: rest,
                // Without a link the clip plays variant A again.
                iterationTrims: dropTrimsOnVariantChange(state.iterationTrims, state.iterationLinks, [key], { variantIndex: 0 }),
              };
            },
            false,
            'audio/clearIterationLink',
          ),

        clearAllIterationLinksForSound: (soundId) =>
          set(
            (state) => ({
              iterationLinks: clearIterationKeysForSound(state.iterationLinks, soundId),
              iterationTrims: clearIterationKeysForSound(state.iterationTrims, soundId),
            }),
            false,
            'audio/clearAllIterationLinksForSound',
          ),

        refreshIterationEntityPositions: () =>
          set(
            (state) => {
              const { iterationLinks, _soundConfigs, _generatedSounds } = state;
              if (Object.keys(iterationLinks).length === 0) return {};

              // soundId → config card index (speech sounds encode cardIndex*10000+line).
              const cardIndexBySoundId = new Map<string, number>();
              _generatedSounds.forEach((s: any) => {
                const pi = s.prompt_index;
                if (pi === undefined || pi === null) return;
                cardIndexBySoundId.set(s.id, pi >= 10000 ? Math.floor(pi / 10000) : pi);
              });

              const next: Record<string, IterationLink> = { ...iterationLinks };
              let changed = false;
              for (const [key, link] of Object.entries(iterationLinks)) {
                if (link.entityIndex === undefined) continue;
                const dash = key.lastIndexOf('-');
                const soundId = dash > 0 ? key.substring(0, dash) : key;
                const cardIndex = cardIndexBySoundId.get(soundId);
                if (cardIndex === undefined) continue;
                const entity = _soundConfigs[cardIndex]?.entities?.[link.entityIndex];
                const live = entity?.bounds?.center ?? entity?.position;
                if (!live || live.length < 3) continue;
                const prev = link.entityPosition;
                if (
                  prev &&
                  prev[0] === live[0] &&
                  prev[1] === live[1] &&
                  prev[2] === live[2]
                ) {
                  continue;
                }
                next[key] = {
                  ...link,
                  entityPosition: [live[0], live[1], live[2]] as [number, number, number],
                };
                changed = true;
              }

              if (!changed) return {};
              return { iterationLinks: next };
            },
            false,
            'audio/refreshIterationEntityPositions',
          ),

        handleMute: (soundId) =>
          set(
            (state) => {
              // Track-level mute: every variant copy of the sound card is
              // toggled together, so the DAW's per-iteration variant overrides
              // all go silent when the track is muted.
              const sounds = state._generatedSounds.length > 0
                ? state._generatedSounds
                : useSoundscapeStore.getState().generatedSounds;
              const trackIds = resolveTrackSoundIds(sounds, soundId);
              const newMuted = new Set(state.mutedSounds);
              const isMuted = trackIds.some((id) => newMuted.has(id));
              if (isMuted) {
                trackIds.forEach((id) => newMuted.delete(id));
              } else {
                trackIds.forEach((id) => newMuted.add(id));
              }
              const newSoloed = new Set(state.soloedSounds);
              trackIds.forEach((id) => newSoloed.delete(id));
              return { mutedSounds: newMuted, soloedSounds: newSoloed };
            },
            false,
            'audio/handleMute',
          ),

        handleSolo: (soundId) =>
          set(
            (state) => {
              // Track-level and additive: soloing toggles every variant copy of
              // this track (so per-iteration variant overrides stay audible) and
              // leaves other soloed tracks soloed. Clearing mute must drop every
              // variant copy, otherwise a mute→solo→unsolo cycle would leave the
              // track half-muted.
              const sounds = state._generatedSounds.length > 0
                ? state._generatedSounds
                : useSoundscapeStore.getState().generatedSounds;
              const trackIds = resolveTrackSoundIds(sounds, soundId);
              const newMuted = new Set(state.mutedSounds);
              trackIds.forEach((id) => newMuted.delete(id));
              const newSoloed = new Set(state.soloedSounds);
              const isSoloed = trackIds.some((id) => newSoloed.has(id));
              trackIds.forEach((id) => (isSoloed ? newSoloed.delete(id) : newSoloed.add(id)));
              return { mutedSounds: newMuted, soloedSounds: newSoloed };
            },
            false,
            'audio/handleSolo',
          ),

        setSoundTrim: (soundId, trim) => {
          set(
            (state) => ({ soundTrims: { ...state.soundTrims, [soundId]: trim } }),
            false,
            'audio/setSoundTrim',
          );
          // Recompute orchestrate schedule so alignEnd placements stay valid after trim
          if (get()._soundConfigs.some(c => c.orchestrateMeta)) {
            get().bakeOrchestrateSchedule();
          }
        },

        toggleSoundLoopable: async (soundId, url) => {
          const currentlyLoopable = get().soundLoopable[soundId] ?? false;
          if (currentlyLoopable) {
            set(
              (state) => ({
                soundLoopable: { ...state.soundLoopable, [soundId]: false },
              }),
              false,
              'audio/setSoundLoopableOff',
            );
            return;
          }

          if (get().loopAnalysisInProgress[soundId]) return;
          // The loop search runs on the server: a signed-out visitor gets the sign-up prompt, no pending state.
          if (!requireAccount()) return;

          set(
            (state) => ({
              loopAnalysisInProgress: { ...state.loopAnalysisInProgress, [soundId]: true },
            }),
            false,
            'audio/loopAnalysisStart',
          );

          let loopJobId: string | null = null;
          try {
            // The heavy period-search runs server-side on the CPU pool (same
            // queue pattern as trim_silence / SED) — the browser only polls.
            const { analysis_id } = await apiService.analyzeLoop(url);
            loopJobId = analysis_id;
            recordInflightJob(analysis_id, 'loop', { soundId });

            const deadline = Date.now() + 60_000;
            let outcome: { start: number; end: number; length_sec?: number; match_score?: number } | null | undefined;
            for (;;) {
              if (Date.now() > deadline) {
                throw new Error('Loop analysis timed out.');
              }
              const st = await apiService.getLoopAnalysisStatus(analysis_id);
              if (st.error) {
                throw new Error(st.error);
              }
              if (st.completed) {
                outcome = st.result ?? null;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 700));
            }

            if (!outcome) {
              throw new Error('Could not find a loopable region in this audio.');
            }

            const startFrac = Math.max(0, Math.min(1, outcome.start));
            const endFrac = Math.max(0, Math.min(1, outcome.end));

            set(
              (state) => ({
                soundLoopable: { ...state.soundLoopable, [soundId]: true },
              }),
              false,
              'audio/setSoundLoopableOn',
            );
            // The loop region IS the trim — DAW blocks, playback and the
            // card preview all narrow to it automatically.
            get().setSoundTrim(soundId, {
              start: startFrac,
              end: Math.max(startFrac + 0.02, endFrac),
            });

            const { notifyError } = await import('@/store/errorsStore');
            notifyError(
              `Loop ready — ${(outcome.length_sec ?? 0).toFixed(1)}s, ${Math.round((outcome.match_score ?? 0) * 100)}% match`,
              'info',
            );
          } catch (err) {
            const { notifyError } = await import('@/store/errorsStore');
            notifyError(err instanceof Error ? err.message : 'Loop analysis failed');
            set(
              (state) => ({
                soundLoopable: { ...state.soundLoopable, [soundId]: false },
              }),
              false,
              'audio/loopAnalysisFailed',
            );
          } finally {
            if (loopJobId) removeInflightJob(loopJobId);
            set(
              (state) => {
                const next = { ...state.loopAnalysisInProgress };
                delete next[soundId];
                return { loopAnalysisInProgress: next };
              },
              false,
              'audio/loopAnalysisEnd',
            );
          }
        },

        setTimelineDurationMs: (ms) => {
          syncTimelineToActiveScenario(ms);
          set({ timelineDurationMs: ms }, false, 'audio/setTimelineDurationMs');
        },

        resetTimelineDurationMs: () =>
          set({ timelineDurationMs: AUDIO_PLAYBACK.TIMELINE_FIXED_DURATION_MS }, false, 'audio/resetTimelineDurationMs'),

        setGlobalBaseDbfs: (dbfs) =>
          set({ globalBaseDbfs: dbfs }, false, 'audio/setGlobalBaseDbfs'),

        resetGlobalBaseDbfs: () =>
          set({ globalBaseDbfs: DEFAULT_DBFS }, false, 'audio/resetGlobalBaseDbfs'),

        setTtsLanguage: (lang) =>
          set({ ttsLanguage: lang }, false, 'audio/setTtsLanguage'),

        setListeningGainDb: (db) =>
          set(
            { listeningGainDb: Math.max(LISTENING_GAIN.MIN, Math.min(LISTENING_GAIN.MAX, db)) },
            false,
            'audio/setListeningGainDb',
          ),

        setOutputDeviceId: (deviceId) =>
          set({ outputDeviceId: deviceId }, false, 'audio/setOutputDeviceId'),

        setAmbisonicSendEnabled: (enabled) =>
          set({ ambisonicSendEnabled: enabled }, false, 'audio/setAmbisonicSendEnabled'),

        setAmbisonicSendDeviceId: (deviceId) =>
          set({ ambisonicSendDeviceId: deviceId }, false, 'audio/setAmbisonicSendDeviceId'),

        setAmbisonicSendTransport: (transport) =>
          set({ ambisonicSendTransport: transport }, false, 'audio/setAmbisonicSendTransport'),

        setAmbisonicSendOrder: (order) =>
          set({ ambisonicSendOrder: order }, false, 'audio/setAmbisonicSendOrder'),

        setAmbisonicSendRotateWithListener: (enabled) =>
          set({ ambisonicSendRotateWithListener: enabled }, false, 'audio/setAmbisonicSendRotateWithListener'),

        setAmbisonicSendStatus: (status) =>
          set({ ambisonicSendStatus: status }, false, 'audio/setAmbisonicSendStatus'),

        setMasterVolume: (volume) =>
          set({ masterVolume: volume }, false, 'audio/setMasterVolume'),

        toggleMasterMute: () =>
          set(
            (state) => ({ masterVolume: state.masterVolume === 0 ? AUDIO_CONTROL.MASTER_VOLUME.RESET : 0 }),
            false,
            'audio/toggleMasterMute',
          ),

        setOrchestrateIterationLinks: (configs, opts) => {
          const { _generatedSounds, iterationLinks } = get();

          // Build new links first so we know which soundIds are being re-linked
          const freshLinks: Record<string, IterationLink> = {};

          configs.forEach((config, configIndex) => {
            const meta = config.orchestrateMeta;
            if (!meta) return;
            const normCat = (config.category ?? '').toLowerCase().replace(/[\s_-]+/g, '_');
            if (normCat === 'background' || normCat === 'background_sound') return;

            const soundId = trackVariants(configIndex, _generatedSounds)[0]?.id;
            if (!soundId) return; // not yet generated

            const variants = meta.variants; // 1-based [1,2,1,2]
            const entities = (config.entities ?? []) as any[];
            const entityCount = entities.length;

            variants.forEach((variantOneBased, iterIdx) => {
              const key = `${soundId}-${iterIdx}`;
              const entityIdx = entityCount > 0 ? iterIdx % entityCount : undefined;
              const entity = entityIdx !== undefined ? entities[entityIdx] : undefined;
              const link: IterationLink = {
                variantIndex: variantOneBased - 1,
                ...(entity ? {
                  entityIndex: entityIdx,
                  entityNodeId: entity.nodeId ?? entity.id,
                  ...(entity.bounds?.center
                    ? { entityPosition: [entity.bounds.center[0], entity.bounds.center[1], entity.bounds.center[2]] as [number, number, number] }
                    : entity.position?.length >= 3
                      ? { entityPosition: [entity.position[0], entity.position[1], entity.position[2]] as [number, number, number] }
                      : {}),
                } : {}),
              };
              freshLinks[key] = link;
            });
          });

          if (Object.keys(freshLinks).length === 0) return;

          if (opts?.preserveExisting) {
            // Passive re-sync: fill only iterations without a link. A user's DAW
            // variant/entity pick always wins over the authored orchestrateMeta.
            const missing = Object.entries(freshLinks).filter(([k]) => iterationLinks[k] === undefined);
            if (missing.length === 0) return;
            set(
              { iterationLinks: { ...iterationLinks, ...Object.fromEntries(missing) } },
              false,
              'audio/setOrchestrateIterationLinks/fill',
            );
            return;
          }

          // Remove stale keys for sound IDs that are being re-linked so that
          // an old tts_8_0_Kore-2 from a previous (3-variant) generation doesn't
          // linger when the current generation only has 2 variants.
          // Key format: "${soundId}-${iterIdx}" — we extract soundId via lastIndexOf('-').
          const freshSoundIds = new Set<string>();
          Object.keys(freshLinks).forEach(k => {
            const dash = k.lastIndexOf('-');
            if (dash > 0) freshSoundIds.add(k.substring(0, dash));
          });

          const filteredExisting: Record<string, IterationLink> = {};
          Object.entries(iterationLinks).forEach(([k, v]) => {
            const dash = k.lastIndexOf('-');
            const sid = dash > 0 ? k.substring(0, dash) : k;
            if (!freshSoundIds.has(sid)) filteredExisting[k] = v;
          });

          // Clip trims on re-linked tracks survive only where the iteration still
          // exists and keeps the same variant (the trim is relative to its buffer).
          const iterationTrims: Record<string, TrimRange> = {};
          Object.entries(get().iterationTrims).forEach(([k, v]) => {
            const dash = k.lastIndexOf('-');
            const sid = dash > 0 ? k.substring(0, dash) : k;
            const sameVariant = freshLinks[k] !== undefined
              && (iterationLinks[k]?.variantIndex ?? 0) === (freshLinks[k].variantIndex ?? 0);
            if (!freshSoundIds.has(sid) || sameVariant) iterationTrims[k] = v;
          });

          set(
            { iterationLinks: { ...filteredExisting, ...freshLinks }, iterationTrims },
            false,
            'audio/setOrchestrateIterationLinks',
          );
        },

        bakeOrchestrateSchedule: (onDone, opts) => {
          if (onDone) _pendingBakeOnDone = onDone;
          // An authoritative (orchestrator-job) bake arms reporting; it survives
          // supersession so a deferred bake's eventual duration-complete re-bake
          // still reports.
          if (opts?.notify) _pendingBakeNotify = true;
          // Show loading indicator immediately, then do computation in the next tick
          // so React can render the skeleton before the synchronous work blocks the thread.
          const bakeId = ++_pendingBakeId;
          set({ isBakingSchedule: true }, false, 'audio/bakeOrchestrateSchedule/start');

          // The bake re-derives the schedule from the inputs — never an undo step
          // of its own (inside a user interaction it is part of that step).
          setTimeout(() => runWithoutUndo(() => {
          if (bakeId !== _pendingBakeId) return; // superseded — the newer bake will run the pending callback

          const {
            _soundConfigs, _generatedSounds, soundTrims, iterationTrims, soundTimestamps, soundBufferDurations,
            soundIterationDurations,
          } = get();

          if (!_soundConfigs.some(c => c.orchestrateMeta)) {
            _pendingBakeNotify = false;
            if (bakeId === _pendingBakeId) {
              set(
                { isBakingSchedule: false, excludedIterations: {}, exclusionReasons: {}, reanchorReasons: {} },
                false,
                'audio/bakeOrchestrateSchedule/noop',
              );
            }
            const cb = _pendingBakeOnDone; _pendingBakeOnDone = null; cb?.();
            return;
          }

          // User-facing orchestrate warnings are only surfaced from an
          // authoritative orchestrator-job bake — never from the passive re-bakes
          // that project restore triggers as each audio buffer loads.
          const notify = _pendingBakeNotify;

          type EntryInfo = {
            configIndex: number;
            soundId: string | null; // primary generated sound ID (null = not yet generated)
            meta: NonNullable<SoundGenerationConfig['orchestrateMeta']>;
            /** Duration per variant (0-based `trackVariants` position). null = not yet generated. */
            variantDurations: (number | null)[];
            /** Per-iteration duration from a DAW clip trim (null = use the variant's). */
            iterationDurations: (number | null)[];
            /** Resolved start time per expression/iteration slot. null = not yet resolved. */
            timestamps: (number | null)[];
            /** Iteration indices the solver excluded (unsatisfiable constraint). */
            excludedIndices: number[];
            /** False while durations are still theoretical (pre-generation). */
            durationsKnown: boolean;
            /** Per-slot fallback: the DAW-edited time, else the authored one (seconds). */
            manualTimestamps: (number | null | undefined)[];
            /** The entry's written (authored) times in seconds, per iteration. */
            authoredTimestamps: (number | null)[];
            /** Solver expressions (backgrounds are pinned to a constant anchor). */
            expressions: string[];
            /** Solver delays, parallel to `expressions`. */
            delays: number[];
            /** True for background tracks — anchor-only, never schedule-written. */
            isBackground: boolean;
          };

          // Keyed by `orchestrateId::entryId` so duplicate entry ids across
          // scenario sets can never collide.
          const entryMap = new Map<string, EntryInfo>();

          /** Played length (s) of iteration `i`: its clip-trim override, else its variant's. */
          const iterDurationSec = (entry: EntryInfo, i: number): number => {
            const override = entry.iterationDurations[i];
            if (override !== null && override !== undefined) return override;
            const variantIdx = (entry.meta.variants[i] ?? 1) - 1;
            return entry.variantDurations[variantIdx] ?? entry.variantDurations[0] ?? 0;
          };

          _soundConfigs.forEach((config, configIndex) => {
            const meta = config.orchestrateMeta;
            if (!meta) return;
            // Background sounds are not parametrically placed — they keep their own
            // auto/back-to-back schedule and are never overwritten by the bake.
            // Normalize category to handle variations like "background sound" / "background_sound".
            const normCat = (config.category ?? '').toLowerCase().replace(/[\s_-]+/g, '_');
            const isBackground = normCat === 'background' || normCat === 'background_sound';

            // Same list (and order) playback resolves `variantIndex` against, so
            // variant N's duration is the duration of the sound variant N plays.
            const generatedForConfig = trackVariants(configIndex, _generatedSounds);
            const soundId = generatedForConfig[0]?.id ?? null;
            const numCopies = Math.max(1, config.seed_copies ?? 1, generatedForConfig.length);
            const variantDurations: (number | null)[] = new Array(numCopies).fill(null);
            // Untrimmed length per variant — DAW clip trims are fractions of this.
            const rawVariantDurations: (number | null)[] = new Array(numCopies).fill(null);

            generatedForConfig.forEach((s: any, variantIdx) => {
              // Prefer the REAL decoded buffer duration over the requested/reported
              // `s.duration` — for ML (TangoFlux) the backend reports the requested
              // length, which differs from the actual WAV, so using it makes
              // after()/alignEnd() place dependent sounds at the wrong time.
              const rawDur = soundBufferDurations[s.id] ?? s.duration ?? 0;
              if (rawDur <= 0) return;
              // Trim is keyed by the primary timeline sound id (sound card level).
              // Trim values are FRACTIONS (0-1) of the buffer, so the effective
              // duration is `rawDur * (end - start)` — matching timeline-utils.
              const trim = soundId ? soundTrims[soundId] : undefined;
              variantDurations[variantIdx] = trimmedDuration(rawDur, trim);
              rawVariantDurations[variantIdx] = rawDur;
            });
            if (variantDurations[0] === null) variantDurations[0] = variantDurations.find((d) => d !== null) ?? null;
            if (rawVariantDurations[0] === null) rawVariantDurations[0] = rawVariantDurations.find((d) => d !== null) ?? null;

            // Durations are only "known" once EVERY generated copy has a decoded
            // buffer — otherwise the solver defers instead of guessing from the
            // backend's requested length.
            const durationsKnown =
              generatedForConfig.length > 0 &&
              generatedForConfig.every((s: any) => soundBufferDurations[s.id] != null);

            // Backgrounds are pinned to a constant anchor at t=0 so other sounds
            // may reference them (e.g. `overlap(hvac_hum_1)`). They are never
            // schedule-written — their timeline loop is generated downstream.
            const expressions = isBackground ? ['0'] : meta.trigger.expression;
            const delays = isBackground ? [0] : (meta.trigger.delay ?? []);
            // Fallback for slots the parametric graph cannot satisfy strictly:
            // the user's DAW edits win, otherwise the entry's authored times
            // (MM:SS or seconds) keep the track sequenced instead of dropping it.
            const editedTimestamps = soundId ? soundTimestamps[soundId] : undefined;
            const authoredTimestamps = (meta.timestamps ?? []).map((t) => parseAuthoredSeconds(t));
            // A DAW clip trim gives that one iteration its own length, so after() /
            // alignEnd() dependents and same-track serialization follow the trim.
            // Per-occurrence variation (clip-variation.ts) only changes pitch and
            // level at playback — it never moves clips, so it is not part of the bake.
            const iterationDurations = expressions.map((_, i): number | null => {
              const clipTrim = soundId && !isBackground ? iterationTrims[iterationKey(soundId, i)] : undefined;
              if (!clipTrim) return null;
              const variantIdx = (meta.variants[i] ?? 1) - 1;
              const raw = rawVariantDurations[variantIdx] ?? rawVariantDurations[0];
              return raw ? trimmedDuration(raw, clipTrim) : null;
            });
            entryMap.set(scheduleEntryKey(meta.orchestrateId, meta.entryId), {
              configIndex,
              soundId,
              meta,
              variantDurations,
              iterationDurations,
              timestamps: new Array(expressions.length).fill(null),
              excludedIndices: [],
              durationsKnown: isBackground ? true : durationsKnown,
              manualTimestamps: resolveManualTimestamps(editedTimestamps, authoredTimestamps),
              authoredTimestamps,
              expressions,
              delays,
              isBackground,
            });
          });

          // ── Strict constraint resolution + same-track serialization ───────────
          // Every slot is resolved by its exact formula (after / alignEnd /
          // overlap). Anything unsatisfiable is EXCLUDED per iteration and
          // reported. Then one sound track can never have two iterations playing
          // at once, so overlapping iterations are serialized. A serialized param
          // slot deviates from its formula, so it is pinned as an absolute anchor
          // and the whole graph is RE-SOLVED — otherwise dependents keep the
          // pre-nudge end and can overlap the iteration that was pushed forward.
          const buildSolverInputs = (overrides: Map<string, number>) =>
            Array.from(entryMap.values()).map((entry) => {
              const entryKey = scheduleEntryKey(entry.meta.orchestrateId, entry.meta.entryId);
              const expressions = entry.expressions.map((e, i) => {
                const ov = overrides.get(`${entryKey}::${i}`);
                return ov === undefined ? e : ov.toFixed(3);
              });
              const delays = entry.delays.map((d, i) =>
                overrides.has(`${entryKey}::${i}`) ? 0 : d,
              );
              return {
                orchestrateId: entry.meta.orchestrateId,
                entryId: entry.meta.entryId,
                expressions,
                delays,
                variants: entry.meta.variants ?? [],
                variantDurations: entry.variantDurations,
                iterationDurations: entry.iterationDurations,
                durationsKnown: entry.durationsKnown,
                manualTimestamps: entry.manualTimestamps,
              };
            });

          const projectEntries = (result: ReturnType<typeof solveOrchestrateSchedule>) => {
            entryMap.forEach((entry) => {
              const resolved = result.byEntry[scheduleEntryKey(entry.meta.orchestrateId, entry.meta.entryId)];
              if (resolved) {
                entry.timestamps = resolved.timestamps;
                entry.excludedIndices = resolved.excludedIndices;
              }
            });
          };

          const serializeEntries = (): number => {
            let paramNudges = 0;
            entryMap.forEach((entry) => {
              if (entry.isBackground) return;
              const exprs = entry.meta.trigger.expression;
              const durations = entry.timestamps.map((_, i) => iterDurationSec(entry, i));
              const paramFlags = entry.timestamps.map((_, i) => isParamExpression(exprs[i]));
              const result = serializeTrackOverlaps(entry.timestamps, durations, paramFlags);
              entry.timestamps = result.starts;
              paramNudges += result.paramNudges;
            });
            return paramNudges;
          };

          const overrides = new Map<string, number>();
          const MAX_SERIALIZE_PASSES = 6;
          let serializedParamCount = 0;
          let solver = solveOrchestrateSchedule(buildSolverInputs(overrides));

          for (let pass = 0; pass < MAX_SERIALIZE_PASSES && !solver.deferred; pass++) {
            projectEntries(solver);
            serializedParamCount = Math.max(serializedParamCount, serializeEntries());

            // Feed any serialized slot back as a fixed anchor so dependents move
            // with it, then re-solve. Stop once nothing new was nudged.
            let changed = false;
            entryMap.forEach((entry) => {
              const entryKey = scheduleEntryKey(entry.meta.orchestrateId, entry.meta.entryId);
              const resolved = solver.byEntry[entryKey];
              if (!resolved) return;
              entry.timestamps.forEach((t, i) => {
                const s = resolved.timestamps[i];
                if (t !== null && s !== null && Math.abs(t - s) > 0.001) {
                  const nk = `${entryKey}::${i}`;
                  if (!overrides.has(nk)) {
                    overrides.set(nk, t);
                    changed = true;
                  }
                }
              });
            });
            if (!changed) break;
            solver = solveOrchestrateSchedule(buildSolverInputs(overrides));
          }

          // Normalize to the final solver result (the loop may have exited right
          // after a re-solve).
          if (!solver.deferred) {
            projectEntries(solver);
            serializedParamCount = Math.max(serializedParamCount, serializeEntries());
          }

          if (solver.deferred) {
            // A real measured duration is still missing — never persist a guessed
            // schedule. A later buffer-load bake will run authoritatively.
            if (bakeId === _pendingBakeId) {
              set(
                { isBakingSchedule: false, isDeferredCycleBakePending: true },
                false,
                'audio/bakeOrchestrateSchedule/deferred',
              );
            }
            const cb = _pendingBakeOnDone; _pendingBakeOnDone = null; cb?.();
            return;
          }

          // Map the solver's per-iteration exclusions onto generated sound ids so
          // the DAW can mark them and the schedule can skip them.
          const newExcludedIterations: Record<string, number[]> = {};
          const newExclusionReasons: Record<string, string> = {};
          solver.exclusions.forEach((ex) => {
            const entry = entryMap.get(scheduleEntryKey(ex.orchestrateId, ex.entryId));
            if (!entry?.soundId) return;
            const list = newExcludedIterations[entry.soundId] ?? [];
            if (!list.includes(ex.iterationIndex)) list.push(ex.iterationIndex);
            newExcludedIterations[entry.soundId] = list;
            newExclusionReasons[`${entry.soundId}-${ex.iterationIndex}`] = ex.reason;
          });

          // Only exclusions that map to a real generated sound are user-visible —
          // the raw solver count also includes configs whose audio was never made.
          const mappedExclusionCount = Object.values(newExcludedIterations)
            .reduce((n, list) => n + list.length, 0);

          // Surface excluded iterations once per distinct set. Only an
          // authoritative orchestrator-job bake (`notify`) may toast — passive
          // re-bakes during project restore stay silent.
          if (notify && (mappedExclusionCount > 0 || solver.cycles.length > 0)) {
            const detail = solver.exclusions
              .map((ex) => `${ex.entryId}[${ex.iterationIndex}] ${ex.reason}`)
              .join('\n  ');
            console.warn(
              `[bakeOrchestrateSchedule] ${mappedExclusionCount} excluded iteration(s)` +
              ` (solver reported ${solver.exclusions.length})` +
              (solver.cycles.length ? ` / ${solver.cycles.length} cycle(s):\n  ${solver.cycles.join('\n  ')}` : '') +
              `\n  ${detail}`,
            );
            const signature = [...solver.cycles, ...solver.exclusions.map((e) => `${e.entryId}-${e.iterationIndex}-${e.reason}`)].join('|');
            if (signature !== _lastReportedBrokenLinks) {
              _lastReportedBrokenLinks = signature;
              if (mappedExclusionCount > 0) {
                void import('@/store/errorsStore').then(({ notifyError }) => {
                  notifyError(
                    `Orchestrate: ${mappedExclusionCount} iteration(s) excluded (timing link could not be satisfied). Marked in the timeline.`,
                    'warning',
                  );
                });
              }
            }
          } else if (notify) {
            _lastReportedBrokenLinks = '';
          }

          // Slots the parametric graph could not satisfy strictly but which were
          // placed from the authored / edited time. These ARE scheduled — surface
          // a gentle, deduped warning so the deviation is visible.
          if (notify && solver.fallbacks.length > 0) {
            const signature = `fallback:${solver.fallbacks
              .map((f) => `${f.entryId}-${f.iterationIndex}`)
              .join(',')}`;
            if (signature !== _lastReportedFallbacks) {
              _lastReportedFallbacks = signature;
              console.warn('[bakeOrchestrateSchedule] authored-fallback placement:', solver.fallbacks);
              void import('@/store/errorsStore').then(({ notifyError }) => {
                notifyError(
                  `Orchestrate: ${solver.fallbacks.length} timing link(s) could not be satisfied strictly — authored times used.`,
                  'warning',
                );
              });
            }
          } else if (notify) {
            _lastReportedFallbacks = '';
          }

          if (notify && serializedParamCount > 0) {
            const signature = `self-overlap:${serializedParamCount}`;
            if (signature !== _lastReportedSelfOverlap) {
              _lastReportedSelfOverlap = signature;
              void import('@/store/errorsStore').then(({ notifyError }) => {
                notifyError(
                  `Orchestrate: ${serializedParamCount} same-track iteration(s) overlapped and were serialized.`,
                  'warning',
                );
              });
            }
          } else if (notify) {
            _lastReportedSelfOverlap = '';
          }

          // Reporting is one-shot per authoritative orchestrate bake — clear the
          // carried flag now that this duration-complete bake has consumed it.
          _pendingBakeNotify = false;

          // Re-anchored iterations: slots placed at their written time because
          // their link could not be followed. The DAW outlines them lightly.
          const newReanchorReasons: Record<string, string> = {};
          solver.fallbacks.forEach((fb) => {
            const entry = entryMap.get(scheduleEntryKey(fb.orchestrateId, fb.entryId));
            if (!entry?.soundId || entry.isBackground) return;
            newReanchorReasons[`${entry.soundId}-${fb.iterationIndex}`] = formatReanchorReason(
              entry.expressions[fb.iterationIndex], fb.reason, fb.timestamp,
            );
          });
          const writeTimeReanchors: string[] = [];

          // Apply resolved timestamps — use actual generated sound ID as key.
          const UNRESOLVED = AUDIO_TIMELINE.UNRESOLVED_TIMESTAMP_SEC;
          const newTimestamps = { ...soundTimestamps };
          let anyChange = false;
          let maxResolvedSec = 0; // track furthest resolved timestamp for auto-extending

          entryMap.forEach((entry) => {
            const { soundId, timestamps, meta, excludedIndices, isBackground } = entry;
            // Backgrounds own their loop downstream — never write their schedule.
            if (!soundId || isBackground) return;

            // Interval-type triggers with nothing resolved yet stay "auto" (no
            // stored timestamps) — writing UNRESOLVED sentinels would empty them.
            const isIntervalType = meta.trigger.type === 'interval';
            if (isIntervalType && !timestamps.some(t => t !== null)) return;

            // Build final timestamps: use resolved parametric values for non-empty
            // expressions; excluded iterations are cleared to UNRESOLVED (never
            // preserve a stale value — that produced far-away ghost-slot clips);
            // for empty expressions (cleared by manual drag), preserve the existing
            // concrete timestamp so dragged positions survive save/load.
            // Safety net: a slot that would still be written as UNRESOLVED but
            // has a written time is placed there (and flagged) instead of dropped.
            const finalTs = timestamps.map((t, i) => {
              if (t !== null) return parseFloat(t.toFixed(3));
              if (excludedIndices.includes(i)) return UNRESOLVED;
              const existingT = soundTimestamps[soundId]?.[i];
              if (existingT != null && existingT < UNRESOLVED) return existingT;
              const authoredT = entry.authoredTimestamps[i];
              if (isPlacedTimestamp(authoredT)) {
                newReanchorReasons[`${soundId}-${i}`] = formatReanchorReason(
                  entry.expressions[i], 'unresolved at write time', authoredT,
                );
                writeTimeReanchors.push(`${meta.entryId}#${i + 1} → ${authoredT}s`);
                return authoredT;
              }
              return UNRESOLVED;
            });

            // Track the furthest real timestamp to potentially extend the timeline
            finalTs.forEach((t, i) => {
              if (t < UNRESOLVED) {
                maxResolvedSec = Math.max(maxResolvedSec, t + iterDurationSec(entry, i));
              }
            });

            const existing = newTimestamps[soundId];
            const isDifferent = !existing ||
              existing.length !== finalTs.length ||
              existing.some((v, i) => v !== finalTs[i]);

            if (isDifferent) {
              newTimestamps[soundId] = finalTs;
              anyChange = true;
            }
          });

          if (writeTimeReanchors.length > 0) {
            console.warn('[orchestrate] re-anchored to written time:', writeTimeReanchors);
            if (notify) {
              void import('@/store/errorsStore').then(({ notifyError }) => {
                notifyError(
                  `Orchestrate: ${writeTimeReanchors.length} occurrence(s) could not follow their link — placed at their written time (outlined in the timeline).`,
                  'warning',
                );
              });
            }
          }

          // Auto-extend timeline so that all resolved content is visible.
          // Round up to the nearest 30s with a 10s margin.
          const currentDurationMs = get().timelineDurationMs;
          const requiredMs = Math.ceil((maxResolvedSec + 10) / 30) * 30 * 1000;
          // When the active sound section is a scenario card, its own slider
          // duration is the authoritative DAW timeline bound — never auto-extend
          // past it (content beyond the bound is trimmed, like any fixed timeline).
          const activeScenarioMs = getActiveScenarioTimelineMs();
          let newDurationMs = activeScenarioMs !== null
            ? activeScenarioMs
            : Math.min(
                requiredMs > currentDurationMs ? requiredMs : currentDurationMs,
                AUDIO_TIMELINE.MAX_DURATION_MS,
              );

          // Compute per-iteration durations (ms) so each DAW block shows its
          // actual variant length rather than the primary copy's length.
          const newIterDurations = { ...soundIterationDurations };
          entryMap.forEach((entry) => {
            const { soundId, timestamps, isBackground } = entry;
            if (!soundId || isBackground) return;
            const UNRESOLVED_CHECK = AUDIO_TIMELINE.UNRESOLVED_TIMESTAMP_SEC;
            // Written schedule (includes slots re-anchored at write time).
            const written = newTimestamps[soundId] ?? [];
            const iterDursMs = timestamps.map((resolvedT, i) => {
              const t = resolvedT ?? written[i] ?? null;
              if (t === null || t >= UNRESOLVED_CHECK) return 0;
              return iterDurationSec(entry, i) * 1000;
            });
            newIterDurations[soundId] = iterDursMs;
          });

          // Authoritative orchestrator bake: if the scheduled scene runs past the
          // requested timeline (e.g. a scenario's own duration), extend it exactly as
          // the DAW ruler's "Scene runs to … · Extend" button would. Passive
          // re-bakes (project restore, buffer loads) never resize the timeline.
          if (notify) {
            const overrun = computeTimelineOverrun(
              Array.from(entryMap.values())
                .filter((entry) => entry.soundId && !entry.isBackground)
                .map((entry) => ({
                  startsSec: newTimestamps[entry.soundId as string],
                  iterationDurationsMs: newIterDurations[entry.soundId as string],
                  fallbackDurationMs: iterDurationSec(entry, 0) * 1000,
                })),
              newDurationMs,
            );
            if (overrun) {
              newDurationMs = Math.min(overrun.proposedDurationMs, AUDIO_TIMELINE.MAX_DURATION_MS);
              syncTimelineToActiveScenario(newDurationMs);
            }
          }

          // Check whether iteration durations changed separately from timestamps
          // (buffers can load AFTER timestamps are already resolved, so timestamps won't
          //  flag anyChange but the per-iteration widths still need updating).
          const iterDurationsChanged = Object.keys(newIterDurations).some(k => {
            const prev = soundIterationDurations[k];
            const next = newIterDurations[k];
            if (!prev || prev.length !== next.length) return true;
            return next.some((v, i) => v !== prev[i]);
          });

          if (bakeId !== _pendingBakeId) return; // superseded

          if (anyChange || newDurationMs !== currentDurationMs || iterDurationsChanged) {
            set({
              soundTimestamps: newTimestamps,
              soundIterationDurations: newIterDurations,
              excludedIterations: newExcludedIterations,
              exclusionReasons: newExclusionReasons,
              reanchorReasons: newReanchorReasons,
              timelineDurationMs: newDurationMs,
              isBakingSchedule: false,
              isDeferredCycleBakePending: false,
            }, false, 'audio/bakeOrchestrateSchedule');
          } else {
            // Timestamps unchanged but still clear the loading flag.
            // Always write newIterDurations so UI picks up correct variant widths.
            set({
              isBakingSchedule: false,
              soundIterationDurations: newIterDurations,
              excludedIterations: newExcludedIterations,
              exclusionReasons: newExclusionReasons,
              reanchorReasons: newReanchorReasons,
              isDeferredCycleBakePending: false,
            }, false, 'audio/bakeOrchestrateSchedule/done');
          }
          const cb = _pendingBakeOnDone; _pendingBakeOnDone = null; cb?.();
          }), 0); // end of setTimeout
        },

        handlePreviewPlayPause: (soundId) => {
          const { individualSoundStates, previewingSoundId } = get();
          // Starting a card preview must stop the timeline transport (not just the
          // legacy individualSoundStates bookkeeping) so the two playback paths
          // never sound simultaneously.
          const scheduler = useSpeckleEngineStore.getState().playbackScheduler;
          if (scheduler?.isPlaying()) {
            scheduler.stop();
          }
          if (Object.values(individualSoundStates).some((s) => s === 'playing')) {
            const stopped: Record<string, SoundState> = {};
            Object.keys(individualSoundStates).forEach((id) => { stopped[id] = 'stopped'; });
            set({ individualSoundStates: stopped }, false, 'audio/previewStopTimeline');
          }
          // Pause imperatively — a prop-driven `isPlaying=false` effect may never
          // run if the previous card unmounts/collapses in the same React commit.
          if (previewingSoundId) pausePreviewInstance(previewingSoundId);
          set(
            (state) => ({
              previewingSoundId:
                state.previewingSoundId === soundId ? null : soundId,
            }),
            false,
            'audio/handlePreviewPlayPause',
          );
        },

        handlePreviewStop: (soundId) => {
          pausePreviewInstance(soundId);
          set(
            (state) => ({
              previewingSoundId:
                state.previewingSoundId === soundId ? null : state.previewingSoundId,
            }),
            false,
            'audio/handlePreviewStop',
          );
        },

        stopSoundcardPreview: () => {
          pauseAllPreviewInstances();
          set({ previewingSoundId: null }, false, 'audio/stopSoundcardPreview');
        },

        playAll: () => {
          pauseAllPreviewInstances();
          set({ previewingSoundId: null }, false, 'audio/playAll/clearPreview');
          set({ _pendingPlayAllStagger: true }, false, 'audio/playAll/stagger');

          const { _generatedSounds } = get();

          const byPrompt: Record<number, any[]> = {};
          _generatedSounds.forEach((s) => {
            const idx = s.prompt_index ?? 0;
            if (!byPrompt[idx]) byPrompt[idx] = [];
            byPrompt[idx].push(s);
          });

          // Always play variant A per prompt so that timeline playback is
          // completely independent of the sound card's variant selector.
          set(
            (state) => {
              const newStates = { ...state.individualSoundStates };
              Object.entries(byPrompt).forEach(([, sounds]) => {
                // Stop all variants for this prompt first.
                sounds.forEach((s) => { newStates[s.id] = 'stopped'; });
                const sel = orderVariants(sounds)[0];
                if (sel) newStates[sel.id] = 'playing';
              });
              return { individualSoundStates: newStates, playAllNonce: state.playAllNonce + 1 };
            },
            false,
            'audio/playAll',
          );
        },

        pauseAll: () =>
          set(
            (state) => {
              const newStates = { ...state.individualSoundStates };
              Object.keys(newStates).forEach((id) => {
                if (newStates[id] === 'playing') newStates[id] = 'paused';
              });
              return { individualSoundStates: newStates };
            },
            false,
            'audio/pauseAll',
          ),

        stopAll: () =>
          set(
            (state) => {
              // Stop ALL tracked sounds — not just _generatedSounds, which may lag behind
              // individualSoundStates and leave orphaned 'playing' entries that cause
              // the sync effect to restart the timeline after it ends naturally.
              const newStates: Record<string, SoundState> = {};
              Object.keys(state.individualSoundStates).forEach((id) => {
                newStates[id] = 'stopped';
              });
              return { individualSoundStates: newStates };
            },
            false,
            'audio/stopAll',
          ),

        isAnyPlaying: () =>
          Object.values(get().individualSoundStates).some((s) => s === 'playing'),

        restoreVolumes: (volumes) =>
          set(
            { soundVolumes: volumes },
            false,
            'audio/restoreVolumes',
          ),

        restoreSoundTimestamps: (timestamps) =>
          set(
            { soundTimestamps: timestamps },
            false,
            'audio/restoreSoundTimestamps',
          ),

        clearSoundTimestampsEntry: (soundId) =>
          set(
            (state) => {
              const { [soundId]: _removed, ...rest } = state.soundTimestamps;
              // Back to the auto loop: iteration indices are regenerated, so clip
              // trims keyed by the old indices no longer belong to any clip.
              return {
                soundTimestamps: rest,
                iterationTrims: clearIterationKeysForSound(state.iterationTrims, soundId),
                iterationVariations: clearIterationKeysForSound(state.iterationVariations, soundId),
              };
            },
            false,
            'audio/clearSoundTimestampsEntry',
          ),

        clearSoundTimestampsFor: (soundIds) =>
          set(
            (state) => {
              if (soundIds.length === 0) return {};
              const drop = new Set(soundIds);
              const soundTimestamps = { ...state.soundTimestamps };
              const soundIterationDurations = { ...state.soundIterationDurations };
              const excludedIterations = { ...state.excludedIterations };
              const exclusionReasons = { ...state.exclusionReasons };
              let iterationTrims = state.iterationTrims;
              let iterationVariations = state.iterationVariations;
              drop.forEach((id) => {
                iterationTrims = clearIterationKeysForSound(iterationTrims, id);
                iterationVariations = clearIterationKeysForSound(iterationVariations, id);
                delete soundTimestamps[id];
                delete soundIterationDurations[id];
                delete excludedIterations[id];
                Object.keys(exclusionReasons).forEach((k) => {
                  if (k.startsWith(`${id}-`)) delete exclusionReasons[k];
                });
              });
              return { soundTimestamps, soundIterationDurations, excludedIterations, exclusionReasons, iterationTrims, iterationVariations };
            },
            false,
            'audio/clearSoundTimestampsFor',
          ),

        restoreExclusions: (excluded, reasons) =>
          set(
            { excludedIterations: excluded, exclusionReasons: reasons },
            false,
            'audio/restoreExclusions',
          ),

        clearIterationExclusion: (soundId, iterationIndex) =>
          set(
            (state) => {
              const current = state.excludedIterations[soundId];
              if (!current || !current.includes(iterationIndex)) return {};
              const nextList = current.filter((i) => i !== iterationIndex);
              const nextExcluded = { ...state.excludedIterations };
              if (nextList.length === 0) delete nextExcluded[soundId];
              else nextExcluded[soundId] = nextList;
              const nextReasons = { ...state.exclusionReasons };
              delete nextReasons[`${soundId}-${iterationIndex}`];
              return { excludedIterations: nextExcluded, exclusionReasons: nextReasons };
            },
            false,
            'audio/clearIterationExclusion',
          ),

        clearIterationReanchor: (soundId, iterationIndex) =>
          set(
            (state) => {
              const key = `${soundId}-${iterationIndex}`;
              if (!(key in state.reanchorReasons)) return {};
              const next = { ...state.reanchorReasons };
              delete next[key];
              return { reanchorReasons: next };
            },
            false,
            'audio/clearIterationReanchor',
          ),

        // Variation changes pitch / level only: no re-bake, clips keep their place.
        setIterationVariation: (soundId, iterationIndex, override) => {
          set(
            (state) => {
              const key = iterationKey(soundId, iterationIndex);
              const next = { ...state.iterationVariations };
              if (override) next[key] = { ...override };
              else delete next[key];
              return { iterationVariations: next };
            },
            false,
            'audio/setIterationVariation',
          );
        },

        setSoundVariationMode: (soundId, mode) => {
          set(
            (state) => ({ soundVariationModes: { ...state.soundVariationModes, [soundId]: mode } }),
            false,
            'audio/setSoundVariationMode',
          );
        },

        restoreVariations: (iterationVariations, modes) =>
          set(
            { iterationVariations, soundVariationModes: modes },
            false,
            'audio/restoreVariations',
          ),

        // Every domain load / reset passes through here. `selectedVariants` is
        // keyed by card position, so a previous project's picks must not carry over.
        restoreIterationLinks: (links) =>
          set(
            { iterationLinks: links, selectedVariants: {} },
            false,
            'audio/restoreIterationLinks',
          ),

        restoreIterationTrims: (trims) =>
          set(
            { iterationTrims: trims },
            false,
            'audio/restoreIterationTrims',
          ),

        restoreMuteSolo: (mutedSoundIds, soloedSoundIds) =>
          set(
            (state) => {
              // Expand to whole tracks: legacy saves stored a single variant id.
              const sounds = state._generatedSounds.length > 0
                ? state._generatedSounds
                : useSoundscapeStore.getState().generatedSounds;
              const soloedSounds = new Set(soloedSoundIds.flatMap((id) => resolveTrackSoundIds(sounds, id)));
              return { mutedSounds: new Set(mutedSoundIds), soloedSounds };
            },
            false,
            'audio/restoreMuteSolo',
          ),

        copySoundState: (idMap) => {
          if (Object.keys(idMap).length === 0) return;
          // Iteration keys are `${soundId}-${iterIdx}`; ids may contain '-'.
          const copyKeyed = <T,>(obj: Record<string, T>): Record<string, T> => {
            const next = { ...obj };
            for (const [k, v] of Object.entries(obj)) {
              const to = idMap[k];
              if (to) next[to] = structuredClone(v);
            }
            return next;
          };
          const copyIterationKeyed = <T,>(obj: Record<string, T>): Record<string, T> => {
            const next = { ...obj };
            for (const [k, v] of Object.entries(obj)) {
              const dash = k.lastIndexOf('-');
              const to = dash > 0 ? idMap[k.substring(0, dash)] : undefined;
              if (to) next[`${to}${k.substring(dash)}`] = structuredClone(v);
            }
            return next;
          };
          set(
            (state) => {
              const mutedSounds = new Set(state.mutedSounds);
              Object.entries(idMap).forEach(([from, to]) => {
                if (state.mutedSounds.has(from)) mutedSounds.add(to);
              });
              return {
                soundTimestamps: copyKeyed(state.soundTimestamps),
                soundIterationDurations: copyKeyed(state.soundIterationDurations),
                soundVolumes: copyKeyed(state.soundVolumes),
                soundTrims: copyKeyed(state.soundTrims),
                soundLoopable: copyKeyed(state.soundLoopable),
                iterationLinks: copyIterationKeyed(state.iterationLinks),
                iterationTrims: copyIterationKeyed(state.iterationTrims),
                mutedSounds,
                orchestrateResult: state.orchestrateResult
                  ? {
                      timestamps: copyKeyed(state.orchestrateResult.timestamps),
                      iterationLinks: copyIterationKeyed(state.orchestrateResult.iterationLinks),
                    }
                  : state.orchestrateResult,
              };
            },
            false,
            'audio/copySoundState',
          );
        },

        pruneSounds: (soundIds) => {
          if (soundIds.length === 0) return;
          const remove = new Set(soundIds);
          // iterationLinks keys are `${soundId}-${iterIdx}` and soundIds may
          // themselves contain '-' (duplicate-*, sed-*), so strip the trailing
          // iteration segment with lastIndexOf.
          const stripIteration = (key: string): string => {
            const dash = key.lastIndexOf('-');
            return dash > 0 ? key.substring(0, dash) : key;
          };
          set(
            (state) => {
              const keep = <T,>(obj: Record<string, T>): Record<string, T> => {
                const next: Record<string, T> = {};
                for (const [k, v] of Object.entries(obj)) if (!remove.has(k)) next[k] = v;
                return next;
              };
              const keepLinks = <T,>(obj: Record<string, T>): Record<string, T> => {
                const next: Record<string, T> = {};
                for (const [k, v] of Object.entries(obj)) if (!remove.has(stripIteration(k))) next[k] = v;
                return next;
              };
              const newMuted = new Set(state.mutedSounds);
              soundIds.forEach((id) => newMuted.delete(id));
              const newSoloed = new Set(state.soloedSounds);
              soundIds.forEach((id) => newSoloed.delete(id));
              const prunedOrchestrateResult = state.orchestrateResult
                ? {
                    timestamps: keep(state.orchestrateResult.timestamps),
                    iterationLinks: keepLinks(state.orchestrateResult.iterationLinks),
                  }
                : state.orchestrateResult;
              const keepReasons = (obj: Record<string, string>): Record<string, string> => {
                const next: Record<string, string> = {};
                for (const [k, v] of Object.entries(obj)) if (!remove.has(stripIteration(k))) next[k] = v;
                return next;
              };
              return {
                soundTimestamps: keep(state.soundTimestamps),
                soundIterationDurations: keep(state.soundIterationDurations),
                excludedIterations: keep(state.excludedIterations),
                exclusionReasons: keepReasons(state.exclusionReasons),
                soundVolumes: keep(state.soundVolumes),
                soundTrims: keep(state.soundTrims),
                soundLoopable: keep(state.soundLoopable),
                iterationLinks: keepLinks(state.iterationLinks),
                iterationTrims: keepLinks(state.iterationTrims),
                orchestrateResult: prunedOrchestrateResult,
                mutedSounds: newMuted,
                soloedSounds: newSoloed,
              };
            },
            false,
            'audio/pruneSounds',
          );
          // Callers are responsible for re-syncing _soundConfigs / _generatedSounds
          // and re-baking afterwards (they own the fresh config arrays).
        },

        saveOrchestrateResult: () => {
          const { soundTimestamps, iterationLinks } = get();
          set(
            {
              orchestrateResult: {
                timestamps: JSON.parse(JSON.stringify(soundTimestamps)),
                iterationLinks: JSON.parse(JSON.stringify(iterationLinks)),
              },
            },
            false,
            'audio/saveOrchestrateResult',
          );
        },

        resetTrack: (soundId) => {
          const { orchestrateResult } = get();
          const savedTs = orchestrateResult?.timestamps[soundId];
          if (!savedTs || savedTs.length === 0) {
            // Not an orchestrator track (or no saved result) — fall back to the
            // previous behaviour: drop the schedule so it reverts to the auto loop.
            get().clearSoundTimestampsEntry(soundId);
            get().clearAllIterationLinksForSound(soundId);
            return;
          }
          set(
            (state) => {
              // Restore this track's timestamps + iteration links from the saved
              // orchestrator result, leaving every other track untouched.
              const prefix = `${soundId}-`;
              const restoredLinks: Record<string, IterationLink> = {};
              Object.entries(state.iterationLinks).forEach(([k, v]) => {
                if (!k.startsWith(prefix)) restoredLinks[k] = v;
              });
              Object.entries(orchestrateResult!.iterationLinks).forEach(([k, v]) => {
                if (k.startsWith(prefix)) restoredLinks[k] = v;
              });
              return {
                soundTimestamps: { ...state.soundTimestamps, [soundId]: [...savedTs] },
                iterationLinks: restoredLinks,
                // The orchestrator result carries no clip trims — reset reverts them too.
                iterationTrims: clearIterationKeysForSound(state.iterationTrims, soundId),
              };
            },
            false,
            'audio/resetTrack',
          );
        },
      }),
      { name: 'AudioControlsStore' },
    ),
    {
      // Only record history for user-facing config (not play state / internal)
      partialize: audioControlsPartialize,
      equality: undoEquality,
      limit: UNDO_HISTORY_LIMIT,
    },
  ),
  {
    name: STORAGE_KEYS.AUDIO_CONTROLS,
    storage: createJSONStorage(() => localStorage),
    skipHydration: true,
    // 1: fader levels (soundVolumes) are dB(A) at 1 m, no longer dBFS.
    version: 1,
    migrate: (persisted: unknown, version: number) => {
      if (version >= 1 || !persisted || typeof persisted !== 'object') return persisted as AudioControlsStoreState;
      const old = persisted as Record<string, unknown>;
      return { ...old, soundVolumes: legacySoundVolumesToDbA(old.soundVolumes) } as unknown as AudioControlsStoreState;
    },
    partialize: (state: AudioControlsStoreState) => {
      // `selectedVariants` is model-bound (keyed by card position) — never persisted.
      const { individualSoundStates, previewingSoundId, _generatedSounds, _soundConfigs, selectedVariants,
        soundBufferDurations, isBakingSchedule, isDeferredCycleBakePending, reanchorReasons,
        _pendingPlayAllStagger, _generationInProgress, loopAnalysisInProgress,
        ambisonicSendEnabled, ambisonicSendStatus, ambisonicSendTransport, ...persistable } = state;
      return {
        ...persistable,
        mutedSounds: [...(state.mutedSounds || [])],
        soloedSounds: [...(state.soloedSounds || [])],
        mutedGroups: [...(state.mutedGroups || [])],
        soloedGroups: [...(state.soloedGroups || [])],
      } as any;
    },
    merge: (persisted: any, current: AudioControlsStoreState) => {
      // Legacy single-solo key (pre multi-solo) — superseded by soloedSounds.
      // ambisonicSendTransport was persisted before it became OS-detected — drop stale values.
      // selectedVariants was persisted before it was recognised as model-bound.
      // normalizeImpulseResponses: the IR peak normalization was removed.
      const { soloedSound: legacySolo, ambisonicSendTransport: _legacyTransport,
        selectedVariants: _legacySelectedVariants, normalizeImpulseResponses: _legacyNormalize, ...rest } = persisted ?? {};
      return {
        ...current,
        ...rest,
        mutedSounds: new Set<string>(rest.mutedSounds || []),
        soloedSounds: new Set<string>(rest.soloedSounds || (legacySolo ? [legacySolo] : [])),
        mutedGroups: new Set<string>(rest.mutedGroups || []),
        soloedGroups: new Set<string>(rest.soloedGroups || []),
        groupVolumesDb: rest.groupVolumesDb ?? {},
      };
    },
  },
),
);
