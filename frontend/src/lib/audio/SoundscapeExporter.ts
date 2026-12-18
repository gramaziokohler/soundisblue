/**
 * SoundscapeExporter
 *
 * Exports the full soundscape as a multi-format WAV file.
 * Uses OfflineAudioContext for faster-than-real-time rendering.
 *
 * Supported export formats:
 * - mono:     1-channel (W channel from ambisonic mix) with single-channel limiter
 * - binaural: 2-channel HRTF binaural with linked-stereo limiter
 * - ambisonic: raw ACN/SN3D ambisonics (no limiter) at the active simulation's
 *             IR order, 3rd order in Anechoic / Resonance (mixExportOrder)
 * - stems:    one dry 16-bit mono FLAC per track (zip), full timeline, no distance
 *
 * Supported audio modes:
 * - Anechoic:     AmbisonicMonoEncoder → ambisonic mix → format decoder
 * - AmbisonicIR:  AmbisonicConvolver (IR) → ambisonic mix → format decoder
 * - Resonance:    Google Resonance Audio scene → format output tap
 *
 * Mix exports use 24-bit PCM WAV. Dry tracks are 16-bit FLAC.
 */

import type {
  TimelineSound, Position, Position3D, Orientation, AmbisonicOrder, IterationLink, TrimRange,
  ClipVariation, ClipVariationMode, ClipVariationOverride,
} from '@/types/audio';
import { AudioMode } from '@/types/audio';
import { cartesianToSpherical } from './utils/ambisonic-utils';
import { AmbisonicMonoEncoder } from './utils/ambisonic-encoder';
import { AmbisonicConvolver } from './utils/ambisonic-convolver';
import { applyAmbisonicRotation } from './utils/ambisonic-rotation';
import { OmnitoneDecoder } from './decoders/OmnitoneDecoder';
import { applyFadeInOut, resolveClipFade, type FadeOptions } from './utils/fade-envelope';
import { audioBufferToWavBlob24 } from './utils/wav-encode';
import { resolveVariantSoundIdByPrompt } from './utils/variant-sound-id';
import { resolveIterationTrim } from './utils/iteration-trim';
import { clipVariation, variationKey } from './utils/clip-variation';
import { computeMuteSolo, type MuteSoloGroups } from './utils/mute-solo';
import { applyOmniToEncoder, toOmniFilter } from './utils/global-source';
import { groupDryStems, resolveClipEntityPosition, type StemEntityRef } from './utils/stem-groups';
import { zipFiles } from './utils/zip-files';
import { mixExportListeningGainDb, mixExportOrder, MIX_EXPORT_ORDER_LABEL, type MixExportFormat } from './utils/mix-export-order';
import { AUDIO_CONTROL, DRY_STEM_EXPORT, GLOBAL_SOURCE } from '@/utils/constants';
import { dbfsToLinear } from '@/utils/utils';
import { assignSourceRooms, isolateResonanceDirectPath } from './utils/resonance-rooms';
import type { ResonanceExportRoom } from '@/types/audio';

// ============================================================================
// Public Types
// ============================================================================

/** `stems` is the dry per-track zip, not a render of the spatial mix. */
export type ExportFormat = MixExportFormat | 'stems';

export interface SoundscapeExportConfig {
  mode: AudioMode;
  ambisonicOrder: AmbisonicOrder;
  sampleRate: number;

  /** Target export format */
  exportFormat: ExportFormat;

  /** Decoded audio buffers keyed by soundId, with 3D positions */
  sourceRegistry: Map<string, { buffer: AudioBuffer; position: Position }>;

  /** Listener pose at the time of export (snapshot) */
  listenerPosition: Position;
  listenerOrientation: Orientation;

  /**
   * Optional global listener forward direction from UI advanced settings.
   * Used for raw ambisonic export (FOA/TOA) to apply the same orientation
   * that is used when entering first-person mode.
   */
  globalListenerOrientation?: Position3D;

  /** Processed global IR buffer (AmbisonicIR mode with manual IR) */
  irBuffer?: AudioBuffer | null;

  /** Per-source processed IR buffers (simulation / pyroomacoustics mode) */
  perSourceIRBuffers?: Map<string, AudioBuffer>;

  /**
   * Original channel count of the IR before any mono/stereo→FOA conversion.
   * Used for AmbisonicIR mode to distinguish genuine multi-channel IRs.
   */
  originalIRChannelCount?: number;

  /** Active simulation card display name (included in exported filename when set) */
  simulationName?: string | null;

  /** Linear playback gain per sound (calibrated-level.ts playbackGain). Defaults to 1.0 if not present. The dry-stem manifest publishes this as `volume`. */
  soundGains: Map<string, number>;

  /** Scene master slider, linear 0–1. The dry-stem manifest publishes it as `master_volume`. */
  masterVolume?: number;

  /**
   * Scene listening gain (dB), applied to the mix before the limiter like live playback
   * (AudioOrchestrator). The dry-stem manifest publishes it as `listening_gain`. Default 0.
   */
  listeningGainDb?: number;

  /** Muted sound IDs */
  mutedSounds: Set<string>;

  /** Variant sound IDs of every soloed track (empty/undefined = no solo) */
  soloedSounds?: Set<string>;

  /** Scene-group mute / solo, resolved with the tracks' own (null = no groups). */
  muteSoloGroups: MuteSoloGroups | null;

  /** Audio trim settings per sound (start/end as fraction 0-1 of buffer duration) */
  soundTrims?: Record<string, TrimRange>;

  /** Per-clip trim overrides (DAW edge-drag), keyed `${soundId}-${iterationIndex}`. */
  iterationTrims?: Record<string, TrimRange>;

  /** Hand-set per-occurrence variations, keyed `${soundId}-${iterationIndex}` (clip-variation.ts). */
  iterationVariations?: Record<string, ClipVariationOverride>;

  /** Per-sound variation range (off / subtle / strong). */
  soundVariationModes?: Record<string, ClipVariationMode>;

  /** Per-sound loopable flag — mirrored from playback so export fades match. */
  soundLoopable?: Record<string, boolean>;

  /** Per-iteration variant/entity links (for resolving variant buffers per iteration) */
  iterationLinks?: Record<string, IterationLink>;

  /** Generated sound events — used to resolve variant ids by prompt_index. */
  variantEvents?: ReadonlyArray<{ id: string; prompt_index?: number | null; copy_index?: number | null }>;

  /**
   * Live entities per sound-card index. Dry stems place a linked clip at that
   * entity's current position, the same resolution playback uses.
   */
  entitiesByCard?: readonly (readonly StemEntityRef[] | undefined)[];

  /** Track ids rendered as global (non-spatial) beds, as in live playback. */
  globalSoundIds?: ReadonlySet<string>;

  // ── Resonance Audio specific ──

  /** Powered ShoeBox rooms (one scene each). */
  rooms?: import('@/types/audio').ResonanceExportRoom[];

  /** Speed of sound in m/s (for Resonance mode) */
  speedOfSound?: number;
}

export type ExportProgressCallback = (fraction: number) => void;

// ============================================================================
// Format descriptor helpers
// ============================================================================

interface FormatDescriptor {
  channels: number;
  order: AmbisonicOrder;
  label: string;
  /** Whether we apply a post-render linked limiter */
  usePostLimiter: boolean;
  /** Whether we output raw ambisonic channels (vs decoded) */
  rawAmbisonic: boolean;
}

function getFormatDescriptor(format: MixExportFormat, config: SoundscapeExportConfig): FormatDescriptor {
  switch (format) {
    case 'mono':     return { channels: 1, order: 1, label: 'mono',     usePostLimiter: true,  rawAmbisonic: false };
    case 'binaural': return { channels: 2, order: 3, label: 'binaural', usePostLimiter: true,  rawAmbisonic: false };
    case 'ambisonic': {
      const order = mixExportOrder(config.mode, config.originalIRChannelCount ?? 0);
      if (order === 0) throw new Error('The active simulation is mono: there is no ambisonic field to export');
      return {
        channels: (order + 1) ** 2, order, label: MIX_EXPORT_ORDER_LABEL[order].short,
        usePostLimiter: false, rawAmbisonic: true,
      };
    }
  }
}

/** Whether a track renders as a global (non-spatial) bed — mirrors live playback. */
function isGlobalSound(sound: TimelineSound, config: SoundscapeExportConfig): boolean {
  return config.globalSoundIds?.has(sound.id) ?? false;
}

// ============================================================================
// Lazy-load libraries
// ============================================================================

let resonanceAudioLib: any = null;
async function loadResonanceAudioLib(): Promise<any> {
  if (!resonanceAudioLib && typeof window !== 'undefined') {
    resonanceAudioLib = await import('resonance-audio');
  }
  return resonanceAudioLib;
}

function getResonanceAudioConstructor(lib: any): any {
  if (lib.default && typeof lib.default.ResonanceAudio === 'function') {
    return lib.default.ResonanceAudio;
  }
  if (typeof lib.default === 'function') {
    return lib.default;
  }
  return lib.ResonanceAudio;
}

// ============================================================================
// Audible tracks (mute / solo), shared by the mix and the dry stems
// ============================================================================

function audibleSounds(sounds: TimelineSound[], config: SoundscapeExportConfig): TimelineSound[] {
  // Same track-level, scene-scoped resolution as live playback: the timeline
  // tracks ARE the active scene, resolved by prompt via the variant events.
  const promptOf = new Map((config.variantEvents ?? []).map((e) => [e.id, e.prompt_index]));
  const { silencedIds } = computeMuteSolo(
    [
      ...(config.variantEvents ?? []).map((e) => ({ id: e.id, prompt_index: e.prompt_index ?? null })),
      ...sounds.map((s) => ({ id: s.id, prompt_index: promptOf.get(s.id) ?? null })),
    ],
    config.mutedSounds,
    config.soloedSounds ?? new Set(),
    config.muteSoloGroups,
  );
  return sounds.filter((s) => !silencedIds.has(s.id));
}

function trackPosition(config: SoundscapeExportConfig, soundId: string): [number, number, number] | null {
  const position = config.sourceRegistry.get(soundId)?.position;
  if (!position) return null;
  const tuple: [number, number, number] = [position.x, position.y, position.z];
  return tuple.every(Number.isFinite) ? tuple : null;
}

function safeStemName(name: string): string {
  const cleaned = name
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  return (cleaned || 'track').slice(0, 48);
}

interface WrittenStem {
  soundId: string;
  displayName: string;
  file: string;
  position: [number, number, number] | null;
  global: boolean;
}

/**
 * One 16-bit mono FLAC per track, each exactly the timeline long. Silence before
 * a clip is its start time. No distance, no room, no ambisonic encoding.
 * Trims, fades and per-clip pitch and level are in the file. The track slider
 * is not: `volume` in the manifest is the linear gain for Three.js
 * `Audio.setVolume`. Clips that play from different objects become separate
 * files, including a global bed — its position is where it sits when Global
 * is turned off.
 */
async function exportDryStems(
  sounds: TimelineSound[],
  durationMs: number,
  config: SoundscapeExportConfig,
  onProgress?: ExportProgressCallback,
): Promise<void> {
  onProgress?.(0.02);
  const activeSounds = audibleSounds(sounds, config);
  if (activeSounds.length === 0) throw new Error('No active sounds to export');
  if (!(durationMs > 0) || !(config.sampleRate > 0)) throw new Error('Timeline duration is empty');

  const totalSamples = Math.ceil((durationMs / 1000) * config.sampleRate);
  const timelineSec = totalSamples / config.sampleRate;
  const written: WrittenStem[] = [];
  const stemFiles: { name: string; data: Uint8Array }[] = [];
  let fileOrder = 0;

  for (const sound of activeSounds) {
    const clipCount = sound.scheduledIterations.length;
    if (clipCount === 0) continue;

    const global = isGlobalSound(sound, config);
    const card = sound.cardIndex ?? sound.promptIndex;
    const entities = card !== undefined ? config.entitiesByCard?.[card] : undefined;
    // Group by where the clip plays with Global off. A global bed keeps that
    // position in the manifest; the flag only tells the player to skip distance.
    const stems = groupDryStems(
      clipCount,
      (index) => {
        const original = sound.scheduledIterationOriginalIndices?.[index] ?? index;
        return resolveClipEntityPosition(config.iterationLinks?.[`${sound.id}-${original}`], entities);
      },
      trackPosition(config, sound.id),
      false,
    );
    const iterations = resolveIterationBuffers(sound, config.sourceRegistry, config);
    const fade = resolveClipFade(sound.soundGroup, !!config.soundLoopable?.[sound.id]);

    for (const stem of stems) {
      const playable = stem.clipIndices.filter((index) => {
        const startSec = sound.scheduledIterations[index] / 1000;
        return !!iterations[index]?.buffer && startSec >= 0 && startSec < timelineSec;
      });
      if (playable.length === 0) {
        console.warn(`[SoundscapeExporter] Dry stem "${sound.displayName}" has no audio — skipping`);
        continue;
      }

      const offline = new OfflineAudioContext(1, totalSamples, config.sampleRate);
      const gainNode = offline.createGain();
      // Unity. The track slider is `volume` in the manifest, not baked in.
      gainNode.gain.value = 1;
      gainNode.channelCount = 1;
      gainNode.channelCountMode = 'explicit';
      gainNode.channelInterpretation = 'speakers';
      gainNode.connect(offline.destination);
      scheduleIterations(
        offline,
        playable.map((index) => iterations[index]),
        playable.map((index) => sound.scheduledIterations[index]),
        gainNode,
        timelineSec,
        fade,
      );
      const rendered = await offline.startRendering();
      const { encodeMonoFlac16 } = await import('./utils/flac-encode');
      const flac = await encodeMonoFlac16(rendered);

      fileOrder += 1;
      const place = stem.position
        ? `__${stem.position.map((v) => v.toFixed(3)).join('_')}`
        : '';
      const file = `tracks/${String(fileOrder).padStart(2, '0')}-${safeStemName(sound.displayName)}${place}.flac`;
      written.push({
        soundId: sound.id,
        displayName: sound.displayName,
        file,
        position: stem.position,
        global,
      });
      stemFiles.push({ name: file, data: flac });
      onProgress?.(Math.min(0.9, fileOrder / Math.max(activeSounds.length, 1)));
    }
  }

  if (stemFiles.length === 0) throw new Error('No active sounds to export');

  const bySound = new Map<string, number>();
  const sources = written.map((stem) => {
    const seen = (bySound.get(stem.soundId) ?? 0) + 1;
    bySound.set(stem.soundId, seen);
    const siblings = written.filter((other) => other.soundId === stem.soundId).length;
    return {
      id: siblings === 1 ? stem.soundId : `${stem.soundId}__${seen}`,
      file: stem.file,
      name: stem.displayName,
      ...(stem.position ? { position: stem.position.map((v) => Math.round(v * 1000) / 1000) } : {}),
      volume: Math.round((config.soundGains.get(stem.soundId) ?? 1) * 1e6) / 1e6,
      loop: true,
      ...(stem.global ? { global: true } : {}),
    };
  });

  const manifest = {
    version: 1,
    units: 'meters',
    coordinate_system: 'right-handed, Z-up. +Z is up. Yaw 0 looks along (0, -1, 0).',
    sample_rate: config.sampleRate,
    format: 'flac',
    bit_depth: DRY_STEM_EXPORT.BIT_DEPTH,
    flac_compression_level: DRY_STEM_EXPORT.FLAC_COMPRESSION_LEVEL,
    channels: 1,
    duration_s: durationMs / 1000,
    duration_samples: totalSamples,
    master_volume: Math.round((config.masterVolume ?? 1) * 1e6) / 1e6,
    listening_gain: Math.round(dbfsToLinear(config.listeningGainDb ?? 0) * 1e6) / 1e6,
    distance: { model: 'inverse', ref_distance: 1, rolloff_factor: 1 },
    notes: `Dry mono stems of one timeline, ${DRY_STEM_EXPORT.BIT_DEPTH}-bit FLAC at compression level ${DRY_STEM_EXPORT.FLAC_COMPRESSION_LEVEL}. Decoding a file yields duration_samples samples at sample_rate. Sample 0 is the start and there is no encoder delay. Silence is the schedule. Trims, fades and per-clip pitch and level are in the file. volume is the track slider as a linear gain for Three.js Audio.setVolume (1 = slider at the calibration anchor, 2 = +6 dB). master_volume is the scene slider, a GainNode after the listener. listening_gain is the scene listening gain, a linear gain on the whole mix (apply it with master_volume). Distance is not in the file. For global false, use PositionalAudio with the distance block (gain = ref_distance / max(ref_distance, distance)). For global true, play at volume with no distance; position is where it sits when Global is turned off, and then the same distance block applies.`,
    sources,
  };

  const zipped = await zipFiles([
    ...stemFiles,
    { name: 'soundset.json', data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) },
  ]);
  downloadBlob(
    new Blob([zipped as BlobPart], { type: 'application/zip' }),
    `soundscape_dry_tracks_${Math.round(durationMs / 1000)}s.zip`,
  );
  onProgress?.(1);
}

// ============================================================================
// Main Export Entry Point
// ============================================================================

export async function exportSoundscapeToWav(
  sounds: TimelineSound[],
  durationMs: number,
  config: SoundscapeExportConfig,
  onProgress?: ExportProgressCallback
): Promise<void> {
  if (config.exportFormat === 'stems') {
    await exportDryStems(sounds, durationMs, config, onProgress);
    return;
  }

  onProgress?.(0.02);
  const activeSounds = audibleSounds(sounds, config);

  if (activeSounds.length === 0) {
    throw new Error('No active sounds to export');
  }

  onProgress?.(0.05);

  const fmt = getFormatDescriptor(config.exportFormat, config);
  const durationSecsVal = durationMs / 1000;
  const { sampleRate, mode } = config;
  const totalSamples = Math.ceil(durationSecsVal * sampleRate);

  const offlineCtx = new OfflineAudioContext(fmt.channels, totalSamples, sampleRate);

  // Configure destination for multi-channel raw ambisonic output
  if (fmt.rawAmbisonic && fmt.channels > 2) {
    offlineCtx.destination.channelCount = fmt.channels;
    offlineCtx.destination.channelCountMode = 'explicit';
    offlineCtx.destination.channelInterpretation = 'discrete';
  }

  const destinationNode: AudioNode = offlineCtx.destination;

  onProgress?.(0.08);

  // Dispatch by audio mode
  if (mode === AudioMode.NO_IR_RESONANCE) {
    await buildResonanceGraph(offlineCtx, activeSounds, config, fmt, destinationNode, onProgress);
  } else if (mode === AudioMode.ANECHOIC) {
    await buildAnechoicGraph(offlineCtx, activeSounds, config, fmt, destinationNode, onProgress);
  } else if (mode === AudioMode.AMBISONIC_IR) {
    await buildAmbisonicIRGraph(offlineCtx, activeSounds, config, fmt, destinationNode, onProgress);
  } else {
    await buildSimpleMixGraph(offlineCtx, activeSounds, config, fmt, destinationNode, onProgress);
  }

  onProgress?.(0.65);

  const renderedBuffer = await offlineCtx.startRendering();

  onProgress?.(0.85);

  // Scene listening gain on the whole mix, before the limiter (as the live master bus); none
  // on a raw ambisonic export, which has no limiter and would clip (mixExportListeningGainDb).
  scaleBufferInPlace(renderedBuffer, dbfsToLinear(mixExportListeningGainDb(config.exportFormat, config.listeningGainDb)));

  // Post-render linked limiter for mono / binaural
  let finalBuffer = renderedBuffer;
  if (fmt.usePostLimiter) {
    finalBuffer = applyLinkedLimiter(renderedBuffer);
  }

  // Post-render: apply orientation to raw ambisonic export
  if (fmt.rawAmbisonic && config.mode === AudioMode.AMBISONIC_IR &&
      (config.listenerOrientation.yaw !== 0 || config.listenerOrientation.pitch !== 0)) {
    finalBuffer = applyAmbisonicRotation(
      finalBuffer,
      fmt.order as AmbisonicOrder,
      config.listenerOrientation,
    );
  }

  onProgress?.(0.92);

  const wavBlob = audioBufferToWavBlob24(finalBuffer);
  const durationLabel = Math.round(durationSecsVal);
  const modeLabel = getModeLabel(mode);
  const simSuffix = config.simulationName
    ? `_${config.simulationName.replace(/[^a-zA-Z0-9_\-]/g, '_')}`
    : '';
  downloadBlob(wavBlob, `soundscape_${modeLabel}_${fmt.label}${simSuffix}_${durationLabel}s.wav`);

  onProgress?.(1.0);
}

// ============================================================================
// Anechoic Mode Graph
// AmbisonicMonoEncoder per source → ambisonic mix bus → format decoder
// ============================================================================

async function buildAnechoicGraph(
  offlineCtx: OfflineAudioContext,
  sounds: TimelineSound[],
  config: SoundscapeExportConfig,
  fmt: FormatDescriptor,
  destinationNode: AudioNode,
  onProgress?: ExportProgressCallback
): Promise<void> {
  const { sourceRegistry, listenerPosition, listenerOrientation, soundGains, ambisonicOrder } = config;
  const encodeOrder: AmbisonicOrder = fmt.rawAmbisonic ? fmt.order : ambisonicOrder;
  const numChannels = (encodeOrder + 1) ** 2;

  const mixBus = offlineCtx.createGain();
  mixBus.channelCount = numChannels;
  mixBus.channelCountMode = 'explicit';
  mixBus.channelInterpretation = 'discrete';

  // Format-specific output stage
  if (fmt.rawAmbisonic) {
    // Raw ambisonic: rotation baked into the per-source encoder positions
    mixBus.connect(destinationNode);
  } else if (fmt.label === 'binaural') {
    // binaural: OmnitoneDecoder handles all orders
    const decoder = new OmnitoneDecoder();
    await decoder.initialize(offlineCtx as unknown as AudioContext, encodeOrder);
    decoder.setRotationEnabled(false);
    decoder.updateOrientation({ yaw: 0, pitch: 0, roll: 0 });
    mixBus.connect(decoder.getInputNode());
    decoder.getOutputNode().connect(destinationNode);
  } else {
    // Mono: extract W channel (channel 0)
    setupMonoWExtract(offlineCtx, mixBus, numChannels, destinationNode);
  }

  onProgress?.(0.25);

  const cosYaw   = Math.cos(listenerOrientation.yaw);
  const sinYaw   = Math.sin(listenerOrientation.yaw);
  const cosPitch = Math.cos(listenerOrientation.pitch);
  const sinPitch = Math.sin(listenerOrientation.pitch);

  for (const sound of sounds) {
    const sourceInfo = sourceRegistry.get(sound.id);
    if (!sourceInfo) {
      console.warn(`[SoundscapeExporter] Sound "${sound.id}" not in source registry — skipping`);
      continue;
    }

    const gainNode = offlineCtx.createGain();
    gainNode.gain.value = soundGains.get(sound.id) ?? 1.0;

    const distNode = offlineCtx.createGain();
    const rel = {
      x: sourceInfo.position.x - listenerPosition.x,
      y: sourceInfo.position.y - listenerPosition.y,
      z: sourceInfo.position.z - listenerPosition.z,
    };

    const localRight   =  rel.x * cosYaw - rel.y * sinYaw;
    const localForward = -rel.x * sinYaw  - rel.y * cosYaw;
    const localUp      =  rel.z;

    const headForward = localForward * cosPitch + localUp * sinPitch;
    const headRight   = localRight;
    const headUp      = -localForward * sinPitch + localUp * cosPitch;

    const spherical = cartesianToSpherical({ x: headForward, y: -headRight, z: headUp });
    const refDist = 1.0;
    const dist = Math.max(refDist, spherical.distance);

    const encoder = new AmbisonicMonoEncoder(offlineCtx, encodeOrder);
    if (isGlobalSound(sound, config)) {
      // Global bed: omni, level-matched, no distance attenuation
      distNode.gain.value = 1.0;
      applyOmniToEncoder(encoder, encodeOrder);
    } else {
      distNode.gain.value = refDist / dist;
      // SN3D gains (mixBus stays SN3D throughout); negated azimuth as in AnechoicMode
      encoder.setDirection(-spherical.azimuth, spherical.elevation);
    }

    gainNode.connect(distNode);
    distNode.connect(encoder.in);
    encoder.out.connect(mixBus);

    scheduleIterations(offlineCtx, resolveIterationBuffers(sound, sourceRegistry, config), sound.scheduledIterations, gainNode, durationSecs(offlineCtx), resolveClipFade(sound.soundGroup, !!config.soundLoopable?.[sound.id]));
  }
}

// ============================================================================
// AmbisonicIR Mode Graph
// convolver per source → ambisonic mix bus → format decoder
// ============================================================================

function resolveIROrder(
  sounds: TimelineSound[],
  irBuffer: AudioBuffer | null | undefined,
  perSourceIRBuffers: Map<string, AudioBuffer> | undefined,
): AmbisonicOrder | null {
  for (const sound of sounds) {
    const ir = perSourceIRBuffers?.get(sound.id) ?? irBuffer ?? null;
    if (ir && ir.numberOfChannels > 0) {
      const order = Math.round(Math.sqrt(ir.numberOfChannels)) - 1;
      if (order >= 1 && order <= 3) return order as AmbisonicOrder;
    }
  }
  return null;
}

async function buildAmbisonicIRGraph(
  offlineCtx: OfflineAudioContext,
  sounds: TimelineSound[],
  config: SoundscapeExportConfig,
  fmt: FormatDescriptor,
  destinationNode: AudioNode,
  onProgress?: ExportProgressCallback
): Promise<void> {
  const {
    sourceRegistry,
    listenerOrientation,
    soundGains,
    irBuffer,
    perSourceIRBuffers,
  } = config;

  // Derive the convolver order from the IR channel count, not the export
  // format order.  A FOA IR (4ch) must use an order-1 convolver even when
  // exporting binaural (which would otherwise demand order 3).
  const irOrder = resolveIROrder(sounds, irBuffer, perSourceIRBuffers);
  if (irOrder === null) {
    console.warn('[SoundscapeExporter] Could not determine IR order — skipping');
    return;
  }
  const irChannels = (irOrder + 1) ** 2;

  const mixBus = offlineCtx.createGain();
  mixBus.channelCount = irChannels;
  mixBus.channelCountMode = 'explicit';
  mixBus.channelInterpretation = 'discrete';

  // Format-specific output stage
  if (fmt.rawAmbisonic) {
    if (irOrder === fmt.order) {
      // Same order: connect directly, apply post-render rotation after rendering
      mixBus.connect(destinationNode);
    } else if (irOrder < fmt.order) {
      // Upconvert: zero-pad to target channel count
      const padBus = offlineCtx.createGain();
      padBus.channelCount = fmt.channels;
      padBus.channelCountMode = 'explicit';
      padBus.channelInterpretation = 'discrete';
      const splitter = offlineCtx.createChannelSplitter(irChannels);
      mixBus.connect(splitter);
      for (let c = 0; c < irChannels; c++) splitter.connect(padBus, c, c);
      padBus.connect(destinationNode);
    } else {
      // Downconvert: extract first fmt.channels channels
      const splitter = offlineCtx.createChannelSplitter(irChannels);
      mixBus.connect(splitter);
      for (let c = 0; c < fmt.channels; c++) splitter.connect(destinationNode, c, c);
    }
  } else if (fmt.label === 'binaural') {
    // binaural: OmnitoneDecoder handles all orders with rotation
    const decoder = new OmnitoneDecoder();
    await decoder.initialize(offlineCtx as unknown as AudioContext, irOrder);
    decoder.setRotationEnabled(true);
    decoder.updateOrientation(listenerOrientation);
    mixBus.connect(decoder.getInputNode());
    decoder.getOutputNode().connect(destinationNode);
  } else {
    setupMonoWExtract(offlineCtx, mixBus, irChannels, destinationNode);
  }

  onProgress?.(0.25);

  for (const sound of sounds) {
    const sourceInfo = sourceRegistry.get(sound.id);
    if (!sourceInfo) {
      console.warn(`[SoundscapeExporter] Sound "${sound.id}" not in source registry — skipping`);
      continue;
    }

    const sourceIR = perSourceIRBuffers?.get(sound.id) ?? irBuffer ?? null;
    if (!sourceIR) {
      console.warn(`[SoundscapeExporter] No IR buffer for sound "${sound.id}" — skipping`);
      continue;
    }

    const gainNode = offlineCtx.createGain();
    gainNode.gain.value = soundGains.get(sound.id) ?? 1.0;

    const convolver = new AmbisonicConvolver(offlineCtx, irOrder);
    // Global room tone: the IR's omni (W) response only at unit energy — room reverb, no
    // direction, its level in the room whatever the listener (as live, AmbisonicIRMode)
    convolver.updateFilters(isGlobalSound(sound, config) ? toOmniFilter(offlineCtx, sourceIR) : sourceIR);

    gainNode.connect(convolver.in);
    convolver.out.connect(mixBus);

    scheduleIterations(offlineCtx, resolveIterationBuffers(sound, sourceRegistry, config), sound.scheduledIterations, gainNode, durationSecs(offlineCtx), resolveClipFade(sound.soundGroup, !!config.soundLoopable?.[sound.id]));
  }
}

// ============================================================================
// Resonance Mode Graph
// Google Resonance Audio scene → format output tap
// ============================================================================

async function buildResonanceGraph(
  offlineCtx: OfflineAudioContext,
  sounds: TimelineSound[],
  config: SoundscapeExportConfig,
  fmt: FormatDescriptor,
  destinationNode: AudioNode,
  onProgress?: ExportProgressCallback
): Promise<void> {
  const {
    sourceRegistry,
    listenerPosition,
    listenerOrientation,
    soundGains,
    rooms: exportRooms,
  } = config;

  try {
    const lib = await loadResonanceAudioLib();
    const ResonanceAudio = getResonanceAudioConstructor(lib);
    if (!ResonanceAudio) {
      throw new Error('ResonanceAudio constructor not found');
    }

    const rooms: ResonanceExportRoom[] = exportRooms ?? [];
    if (rooms.length === 0) {
      console.warn('[SoundscapeExporter] Resonance export has no rooms — writing silence');
      return;
    }

    const fwd = {
      x:  Math.sin(listenerOrientation.yaw) * Math.cos(listenerOrientation.pitch),
      y: -Math.cos(listenerOrientation.yaw) * Math.cos(listenerOrientation.pitch),
      z:  Math.sin(listenerOrientation.pitch),
    };
    const up = {
      x: Math.sin(listenerOrientation.roll),
      y: 0,
      z: Math.cos(listenerOrientation.roll),
    };

    const scenes = rooms.map((room) => {
      const scene = new ResonanceAudio(offlineCtx, {
        ambisonicOrder: fmt.order,
        speedOfSound: config.speedOfSound ?? 343,
      });
      scene.setRoomProperties(room.dimensions, room.materials);
      scene.setListenerPosition(
        listenerPosition.x - room.centerOffset.x,
        listenerPosition.y - room.centerOffset.y,
        listenerPosition.z - room.centerOffset.z,
      );
      scene.setListenerOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z);
      return { room, scene };
    });

    onProgress?.(0.25);

    const mix = offlineCtx.createGain();
    mix.channelCount = fmt.rawAmbisonic ? fmt.channels : 2;
    mix.channelCountMode = 'explicit';
    mix.channelInterpretation = 'discrete';

    if (fmt.rawAmbisonic) {
      for (const { scene } of scenes) {
        const ambiOut = (scene as { ambisonicOutput?: AudioNode }).ambisonicOutput;
        if (!ambiOut) throw new Error('ResonanceAudio scene has no ambisonicOutput');
        ambiOut.connect(mix);
      }
      mix.connect(destinationNode);
    } else if (fmt.label === 'binaural') {
      for (const { scene } of scenes) {
        scene.output.connect(mix);
      }
      mix.connect(destinationNode);
    } else {
      const numCh = (fmt.order + 1) ** 2;
      const splitter = offlineCtx.createChannelSplitter(numCh);
      for (const { scene } of scenes) {
        const ambiOut = (scene as { ambisonicOutput?: AudioNode }).ambisonicOutput;
        if (!ambiOut) throw new Error('ResonanceAudio scene has no ambisonicOutput');
        ambiOut.connect(mix);
      }
      mix.connect(splitter);
      splitter.connect(destinationNode, 0, 0);
    }

    const assignmentRooms = rooms.map((room, order) => ({
      id: room.id,
      bounds: room.bounds,
      order,
    }));

    for (const sound of sounds) {
      const sourceInfo = sourceRegistry.get(sound.id);
      if (!sourceInfo) {
        console.warn(`[SoundscapeExporter] Sound "${sound.id}" not in source registry — skipping`);
        continue;
      }

      const isGlobal = isGlobalSound(sound, config);
      const pos = isGlobal ? listenerPosition : sourceInfo.position;
      const sends = assignSourceRooms(pos, assignmentRooms);

      const gainNode = offlineCtx.createGain();
      gainNode.gain.value = soundGains.get(sound.id) ?? 1.0;

      for (const send of sends) {
        const entry = scenes.find((s) => s.room.id === send.roomId);
        if (!entry) continue;
        const { room, scene } = entry;
        const resonanceSource = scene.createSource();
        (resonanceSource as { setSourceWidth?: (d: number) => void }).setSourceWidth?.(isGlobal
          ? GLOBAL_SOURCE.RESONANCE_SOURCE_WIDTH_DEG
          : GLOBAL_SOURCE.RESONANCE_POINT_SOURCE_WIDTH_DEG);
        resonanceSource.setPosition(
          pos.x - room.centerOffset.x,
          pos.y - room.centerOffset.y,
          pos.z - room.centerOffset.z,
        );
        resonanceSource.setGain(1.0);
        (resonanceSource as { setRolloff?: (r: string) => void }).setRolloff?.('logarithmic');
        (resonanceSource as { setMinDistance?: (d: number) => void }).setMinDistance?.(1);
        (resonanceSource as { setMaxDistance?: (d: number) => void }).setMaxDistance?.(10000);

        const sendGain = offlineCtx.createGain();
        sendGain.gain.value = send.sendGain;
        const directGain = offlineCtx.createGain();
        directGain.gain.value = send.directGain;
        gainNode.connect(sendGain);
        sendGain.connect(resonanceSource.input);
        isolateResonanceDirectPath(
          resonanceSource as { _encoder?: { output: AudioNode } },
          (scene as { _listener: { input: AudioNode } })._listener.input,
          directGain,
        );
      }

      scheduleIterations(offlineCtx, resolveIterationBuffers(sound, sourceRegistry, config), sound.scheduledIterations, gainNode, durationSecs(offlineCtx), resolveClipFade(sound.soundGroup, !!config.soundLoopable?.[sound.id]));
    }

    await new Promise<void>(r => setTimeout(r, 0));
    for (const { room, scene } of scenes) {
      scene.setListenerPosition(
        listenerPosition.x - room.centerOffset.x,
        listenerPosition.y - room.centerOffset.y,
        listenerPosition.z - room.centerOffset.z,
      );
      scene.setListenerOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z);
    }

    console.log(`[SoundscapeExporter] Resonance graph built (${fmt.label}, order ${fmt.order})`);
  } catch (err) {
    console.warn('[SoundscapeExporter] Resonance export failed, falling back to simple mix:', err);
    await buildSimpleMixGraph(offlineCtx, sounds, config, fmt, destinationNode, onProgress);
  }
}

// ============================================================================
// Simple Mix (fallback / unknown modes)
// ============================================================================

async function buildSimpleMixGraph(
  offlineCtx: OfflineAudioContext,
  sounds: TimelineSound[],
  config: SoundscapeExportConfig,
  _fmt: FormatDescriptor,
  destinationNode: AudioNode,
  onProgress?: ExportProgressCallback
): Promise<void> {
  const { sourceRegistry, soundGains } = config;

  const masterGain = offlineCtx.createGain();
  masterGain.gain.value = 1.0;
  masterGain.connect(destinationNode);

  onProgress?.(0.25);

  for (const sound of sounds) {
    const sourceInfo = sourceRegistry.get(sound.id);
    if (!sourceInfo) {
      console.warn(`[SoundscapeExporter] Sound "${sound.id}" not in source registry — skipping`);
      continue;
    }

    const gainNode = offlineCtx.createGain();
    gainNode.gain.value = soundGains.get(sound.id) ?? 1.0;
    gainNode.connect(masterGain);

    scheduleIterations(offlineCtx, resolveIterationBuffers(sound, sourceRegistry, config), sound.scheduledIterations, gainNode, durationSecs(offlineCtx), resolveClipFade(sound.soundGroup, !!config.soundLoopable?.[sound.id]));
  }
}

// ============================================================================
// Output stage helpers
// ============================================================================

function setupMonoWExtract(
  offlineCtx: OfflineAudioContext,
  mixBus: GainNode,
  numChannels: number,
  destinationNode: AudioNode,
): void {
  const splitter = offlineCtx.createChannelSplitter(numChannels);

  mixBus.connect(splitter);
  splitter.connect(destinationNode, 0, 0);
}

// ============================================================================
// Linked-Stereo Limiter (post-render)
// ============================================================================

interface LimiterEnvelope {
  attackTime: number;
  releaseTime: number;
  threshold: number;
}

// Same ceiling as the live master limiter, so an export sounds like playback:
// only the summed mix's overs are caught; per-sound levels stay linear offsets.
const DEFAULT_LIMITER: LimiterEnvelope = {
  attackTime: 0.000001,
  releaseTime: AUDIO_CONTROL.LIMITER.EXPORT_RELEASE_SEC,
  threshold: dbfsToLinear(AUDIO_CONTROL.LIMITER.THRESHOLD_DB),
};

/** Multiply every sample of `buffer` by `gain` (no-op at unity). */
function scaleBufferInPlace(buffer: AudioBuffer, gain: number): void {
  if (gain === 1) return;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) data[i] *= gain;
  }
}

/**
 * Apply a linked-stereo brick-wall limiter to an AudioBuffer.
 *
 * Computes the peak of all channels, derives one gain-reduction coefficient,
 * and applies it to all channels simultaneously, preserving ILD.
 */
function applyLinkedLimiter(
  buffer: AudioBuffer,
  envelope: LimiterEnvelope = DEFAULT_LIMITER,
): AudioBuffer {
  const numChannels = buffer.numberOfChannels;
  const numSamples = buffer.length;
  const sampleRate = buffer.sampleRate;

  if (numChannels < 1 || numChannels > 2) {
    return buffer;
  }

  const channels = Array.from({ length: numChannels }, (_, c) =>
    new Float32Array(buffer.getChannelData(c)),
  );

  const dt = 1 / sampleRate;
  const attackCoeff = Math.exp(-dt / envelope.attackTime);
  const releaseCoeff = Math.exp(-dt / envelope.releaseTime);

  let smoothedGain = 1.0;

  for (let i = 0; i < numSamples; i++) {
    let peak = 0;
    for (let c = 0; c < numChannels; c++) {
      const absVal = Math.abs(channels[c][i]);
      if (absVal > peak) peak = absVal;
    }

    const targetGain = peak > envelope.threshold ? envelope.threshold / peak : 1.0;
    const coeff = targetGain < smoothedGain ? attackCoeff : releaseCoeff;
    smoothedGain = coeff * smoothedGain + (1 - coeff) * targetGain;

    for (let c = 0; c < numChannels; c++) {
      channels[c][i] *= smoothedGain;
    }
  }

  const result = new AudioBuffer({ length: numSamples, sampleRate, numberOfChannels: numChannels });
  for (let c = 0; c < numChannels; c++) {
    result.copyToChannel(channels[c] as Float32Array<ArrayBuffer>, c);
  }

  return result;
}

// ============================================================================
// Scheduling & helpers
// ============================================================================

/** A scheduled iteration's resolved audio source: the variant buffer + the trim it plays with. */
interface IterationPlayback {
  buffer?: AudioBuffer;
  trim?: TrimRange;
  /** Per-occurrence pitch / level offset — identical to live playback (build-score.ts). */
  variation?: ClipVariation;
}

/**
 * Resolve per-iteration AudioBuffers AND the matching per-variant trim using
 * iterationLinks to pick the correct variant for each scheduled iteration.
 * Falls back to the primary source buffer + primary trim when the variant's
 * buffer isn't loaded.
 */
function resolveIterationBuffers(
  sound: TimelineSound,
  sourceRegistry: Map<string, { buffer: AudioBuffer; position: Position }>,
  config: Pick<
    SoundscapeExportConfig,
    'iterationLinks' | 'variantEvents' | 'soundTrims' | 'iterationTrims' | 'iterationVariations' | 'soundVariationModes'
  >,
): IterationPlayback[] {
  const { iterationLinks, variantEvents, soundTrims, iterationTrims } = config;
  const variationAt = (origIdx: number): ClipVariation => clipVariation(
    sound.id, origIdx, sound.soundGroup, config.soundVariationModes?.[sound.id],
    config.iterationVariations?.[variationKey(sound.id, origIdx)],
  );
  const primaryEntry = sourceRegistry.get(sound.id);
  const fallbackBuffer = primaryEntry?.buffer;
  const iterations: IterationPlayback[] = [];

  const scheduled = sound.scheduledIterations || [];
  const originalIndices = sound.scheduledIterationOriginalIndices || scheduled.map((_, i) => i);

  for (let i = 0; i < scheduled.length; i++) {
    const origIdx = originalIndices[i] ?? i;
    const link = iterationLinks?.[`${sound.id}-${origIdx}`];
    if (link?.variantIndex !== undefined && link.variantIndex > 0) {
      const variantId = resolveVariantSoundIdByPrompt(
        sound.id,
        link.variantIndex,
        sound.promptIndex,
        variantEvents ?? [],
      );
      const variantEntry = sourceRegistry.get(variantId);
      // Trim is per-variant: apply this clip's trim (clip override, else the
      // variant's card trim) when its buffer is used, otherwise the primary card
      // trim matching the primary buffer fallback.
      iterations.push({
        buffer: variantEntry?.buffer || fallbackBuffer,
        trim: variantEntry
          ? resolveIterationTrim(sound.id, origIdx, variantId, iterationTrims, soundTrims)
          : soundTrims?.[sound.id],
        variation: variationAt(origIdx),
      });
    } else {
      iterations.push({
        buffer: fallbackBuffer,
        trim: resolveIterationTrim(sound.id, origIdx, sound.id, iterationTrims, soundTrims),
        variation: variationAt(origIdx),
      });
    }
  }
  return iterations;
}

function scheduleIterations(
  offlineCtx: OfflineAudioContext,
  iterations: IterationPlayback[],
  timestampsMs: number[],
  destination: AudioNode,
  maxDurationSecs: number,
  fade?: FadeOptions,
): void {
  const count = Math.min(iterations.length, timestampsMs.length);

  for (let i = 0; i < count; i++) {
    const tsMs = timestampsMs[i];
    const startSec = tsMs / 1000;
    if (startSec >= maxDurationSecs) continue;

    const { buffer, trim, variation } = iterations[i];
    if (!buffer) continue;

    const bufferDuration = buffer.duration;
    const offset = trim ? trim.start * bufferDuration : 0;
    const duration = trim ? (trim.end - trim.start) * bufferDuration : undefined;

    const src = offlineCtx.createBufferSource();
    src.buffer = buffer;
    // applyFadeInOut also applies the occurrence's pitch / level (and connects
    // straight through when there is neither a fade nor a variation).
    applyFadeInOut(src, destination, {
      ...fade,
      detuneCents: variation?.detuneCents,
      gainDb: variation?.gainDb,
      durationSec: duration,
      startTimeSec: startSec,
    });
    if (duration !== undefined && duration > 0) {
      src.start(startSec, offset, duration);
    } else {
      src.start(startSec, offset);
    }
  }
}

function durationSecs(ctx: OfflineAudioContext): number {
  return ctx.length / ctx.sampleRate;
}

function getModeLabel(mode: AudioMode): string {
  switch (mode) {
    case AudioMode.ANECHOIC:        return 'anechoic';
    case AudioMode.AMBISONIC_IR:    return 'ir';
    case AudioMode.NO_IR_RESONANCE: return 'resonance';
    default:                        return 'mix';
  }
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
