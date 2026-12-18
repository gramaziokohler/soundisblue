/**
 * Audio System Types
 *
 * Unified type definitions for the audio system.
 * Consolidated from multiple sources for consistency.
 */

import * as THREE from "three";

/* ========================================
 * POSITION & ORIENTATION TYPES
 * ======================================== */

// Standard position type - use THREE.Vector3 everywhere
export type Position = THREE.Vector3;

/**
 * Sound Metadata
 * Lightweight metadata structure for sound tracking (replaces THREE.PositionalAudio)
 * All actual audio processing is handled by AudioOrchestrator
 */
export interface SoundMetadata {
  soundId: string;
  buffer: AudioBuffer;
  position: Position3D;
  soundEvent: {
    id: string;
    display_name: string;
    color?: string;
    prompt_index?: number;
    [key: string]: any; // Allow additional metadata
  };
}

/**
 * Iteration Link
 * Per-iteration override: which variant and/or which Speckle entity drives this block.
 * Key in the store is `${soundId}-${iterationIndex}`.
 */
export interface IterationLink {
  /** Zero-based index of the variant override for this iteration. */
  variantIndex?: number;
  /** Speckle object/node ID linked to this iteration. */
  entityNodeId?: string;
  /** Resolved position of the linked entity (for per-iteration spatial playback). */
  entityPosition?: [number, number, number];
  /** Zero-based index in the sound config's entities array (for consistent numbering). */
  entityIndex?: number;
}

/**
 * Level profile of a sound file, measured by the backend on the calibrated file.
 * `a_correction_db`: A-weighted level of the active part minus its gated loudness
 * (removed from the playback gain). `octave_db`: octave band levels 125 Hz–8 kHz minus
 * the file's LAeq (null where not measured).
 */
export interface SoundLevelProfile {
  a_correction_db: number;
  octave_db: (number | null)[];
}

/** How much repeated occurrences of one sound vary in pitch and level. */
export type ClipVariationMode = 'off' | 'subtle' | 'strong';

/**
 * Hand-set variation of one occurrence (key `${soundId}-${iterationIndex}`).
 * Explicit values win over the automatic ones; `seed` re-rolls the automatic ones.
 */
export interface ClipVariationOverride {
  detuneCents?: number;
  gainDb?: number;
  seed?: number;
}

/** Resolved pitch / level offset applied to one played occurrence. */
export interface ClipVariation {
  detuneCents: number;
  gainDb: number;
}

/** Kept window of a source buffer, as fractions (0–1) of its full length. */
export interface TrimRange {
  start: number;
  end: number;
}

/**
 * Timeline Types
 */

export interface TimelineSound {
  id: string;
  displayName: string;
  color: string;
  soundDurationMs: number;
  scheduledIterations: number[]; // Array of timestamps (ms) when sound will play
  audioUrl?: string; // Optional audio URL for WaveSurfer waveform visualization
  trimStartFraction?: number; // Fraction (0-1) where trim starts
  trimEndFraction?: number;   // Fraction (0-1) where trim ends
  /** Prompt index — the sound's original prompt_index from the backend.
   *  For speech-line TTS sounds this may be encoded (cardIndex * 10000 + lineIdx);
   *  use cardIndex for config-array lookups. */
  promptIndex?: number;
  /** Card index — always the 0-based config array position, even for speech-line sounds. */
  cardIndex?: number;
  /** Sound group for DAW track grouping. */
  soundGroup?: 'background' | 'sound_event' | 'speech';
  /**
   * Parallel array to scheduledIterations — stores the original 0-based iteration index for
   * each entry in scheduledIterations.  When some logical iterations are filtered out (e.g.
   * unresolved parametric timestamps or out-of-timeline entries), the rendered array is
   * shorter than the full iteration count but the original index is needed to look up the
   * correct iterationLink badge (variantIndex / entityIndex).
   */
  scheduledIterationOriginalIndices?: number[];
  /**
   * Per-iteration audio duration in milliseconds (parallel to scheduledIterations).
   * Each value reflects the actual buffer length of the variant assigned to that iteration,
   * so that DAW blocks for different variants show the correct visual width.
   * Falls back to soundDurationMs when absent.
   */
  iterationDurationsMs?: number[];
  /**
   * Per-iteration audio URLs (parallel to scheduledIterations).
   * Each entry points at the variant copy assigned to that iteration so WaveSurfer
   * renders the correct waveform inside each block.
   */
  iterationAudioUrls?: string[];
  /**
   * Per-iteration trim fractions (0–1 of the source buffer, parallel to scheduledIterations).
   * `undefined` entries mean untrimmed. The DAW uses them to draw only the kept
   * portion of the (untrimmed) source waveform.
   */
  iterationTrims?: (TrimRange | undefined)[];
  /**
   * Per-iteration UNTRIMMED source buffer length in ms (parallel to scheduledIterations).
   * `undefined` while the variant's buffer is not decoded — the DAW disables
   * edge-trimming for that clip until it is known.
   */
  iterationSourceDurationsMs?: (number | undefined)[];
  /**
   * Original iteration indices the orchestrate solver EXCLUDED for this sound
   * (its timing link could not be satisfied strictly). Not scheduled or played.
   */
  excludedIterations?: number[];
  /**
   * Display-only ghost clips for excluded iterations, positioned at their
   * authored time so the DAW can highlight them. Never scheduled/played.
   */
  excludedClips?: {
    originalIndex: number;
    startMs: number;
    durationMs: number;
    reason?: string;
  }[];
}

export interface TimelinePlaybackState {
  isPlaying: boolean;
  currentTime: number; // Current playback time in milliseconds
  duration: number; // Total timeline duration in milliseconds
}

/**
 * Multi-Channel Auralization Types
 */

// IR Format types
type IRFormat = "mono" | "binaural" | "foa" | "soa" | "toa";

// Ambisonic order types
export type AmbisonicOrder = 1 | 2 | 3; // First-order, Second-order, or Third-order

// Single-number acoustic parameters of an IR, measured by the backend (utils/acoustic_measurement.measure_ir)
// on the untrimmed response: the ISO 3382-1 values (mean of the 500 Hz and 1 kHz bands of
// `IRBandMetrics`). Null = not measurable. A noise-free `sti` the backend may still send is not read:
// the STI is live at the listeners (lib/acoustics/speech-metrics.ts, from `SpeechTransfer`).
export interface IRAcousticParameters {
  t30?: number | null;
  edt?: number | null;
  c50?: number | null;
  /** T30 / EDT decay long and straight enough at both 500 Hz and 1 kHz. */
  t30_reliable?: boolean;
  edt_reliable?: boolean;
  /** T30 is this IR's T20: the T30 decay range was too short. */
  t30_from_t20?: boolean;
  /** Image-source-only run (no diffuse tail): the decay times are an estimate. */
  t30_is_estimate?: boolean;
}

/** Per-octave-band metrics of one IR (same analysis as `IRAcousticParameters`); null where a band
 *  cannot be measured or lies above a band-limited (PFFDTD) IR's limit. */
export interface IRBandMetrics {
  frequency_bands?: number[];
  T30?: Array<number | null>;
  EDT?: Array<number | null>;
  C50?: Array<number | null>;
  reliability?: { freqs?: number[]; T30_reliable?: boolean[]; EDT_reliable?: boolean[]; range_db?: Array<number | null> };
}

/**
 * What the live STI and level at a listener need, per octave band 125 Hz - 8 kHz (backend
 * `utils/acoustic_measurement.measure_ir`, `speech_transfer`): the noise-free MTF (7 bands x 14
 * modulation frequencies, IEC 60268-16:2020, 3 decimals) and the band gains re the free field at
 * 1 m (dB). A band outside a band-limited (PFFDTD) IR is null; an uploaded IR, whose scale is
 * unknown, has no gains.
 */
export interface SpeechTransfer {
  bands: number[];
  mtf: Array<number[] | null>;
  gain_db?: Array<number | null>;
}

/** The metric blocks the backend stores per IR / per source-listener pair. */
export interface IRMetricBlocks {
  acoustic_parameters?: IRAcousticParameters | null;
  acoustic_parameters_bands?: IRBandMetrics | null;
  speech_transfer?: SpeechTransfer | null;
}

// Impulse Response Metadata
export interface ImpulseResponseMetadata {
  id: string;
  url: string;
  name: string;
  format: IRFormat;
  channels: number; // 1, 2, 4, or 16
  originalChannels: number; // May be higher if file was truncated
  sampleRate: number;
  duration: number; // Duration in seconds
  fileSize: number; // Size in bytes
  peakAmplitude?: number; // Peak absolute amplitude in the float-normalised [-1, 1] domain
  peak_amplitude?: number; // snake_case variant returned by the backend
  band_limit_hz?: number | null; // upper band limit of a band-limited IR (a wave-based run stops at its fmax)
  acousticParameters?: IRAcousticParameters; // Metrics measured at upload time (camel alias)
  acoustic_parameters?: IRAcousticParameters; // snake_case variant returned by the backend
  acoustic_parameters_bands?: IRBandMetrics; // the same analysis per octave band
  speech_transfer?: SpeechTransfer; // noise-free MTF and band gains re 1 m (none for an uploaded file)
  normalizationConvention?: 'N3D' | 'SN3D'; // Ambisonic normalization scheme (simulation metadata)
  channelOrdering?: 'AmbiX' | 'FuMa' | 'ACN'; // Ambisonic channel ordering (AmbiX=W,Y,Z,X, FuMa=W,X,Y,Z)
}

// 3D Position
export interface Position3D {
  x: number;
  y: number;
  z: number;
}

// Spherical Coordinates
export interface SphericalPosition {
  azimuth: number; // Radians, 0 = front, π/2 = left, π = back, -π/2 = right
  elevation: number; // Radians, π/2 = up, -π/2 = down, 0 = horizontal
  distance: number; // Meters
}

// Camera/Listener Orientation
export interface Orientation {
  yaw: number;   // Radians, rotation around Y-axis (left-right look)
  pitch: number; // Radians, rotation around X-axis (up-down look)
  roll: number;  // Radians, rotation around Z-axis (head tilt)
}

/**
 * A mode's pre-decoder ambisonic bus, exposed for the multichannel send.
 * By contract the signal is ACN/SN3D (AmbiX) with (order+1)² channels.
 */
export interface AmbisonicSendTap {
  node: AudioNode;
  order: AmbisonicOrder;
  /** True when the mode already rotated the field into the listener frame (Resonance). */
  preRotated: boolean;
}

/** State of the multichannel ambisonic send, reported back to the UI. */
/** How the send leaves the browser. */
export type AmbisonicSendTransport = 'device' | 'bridge';

/**
 * Where the send goes: an audio output device the browser opens itself, or the
 * local ASIO bridge (scripts/ambisonic_bridge) over a localhost WebSocket.
 */
export type AmbisonicSendTarget =
  | { kind: 'device'; deviceId: string }
  | { kind: 'bridge'; url: string };

export interface AmbisonicSendStatus {
  enabled: boolean;
  transport: AmbisonicSendTransport;
  /** Send order; the device receives (order+1)² channels. */
  order: AmbisonicOrder;
  /**
   * Order of the content actually feeding the send (the active mode's bus).
   * Lower than `order` when e.g. a first-order IR is active: upper channels are silent.
   */
  sourceOrder?: AmbisonicOrder;
  /** Channels of the output device (browser device, or the bridge's ASIO device), once known. */
  deviceChannels: number | null;
  /** False when the browser cannot route a context to a chosen device (Safari). */
  sinkSelectable: boolean;
  /** Bridge transport only: socket up and the bridge opened its ASIO device. */
  bridgeConnected?: boolean;
  /** Bridge transport only: name of the ASIO device the bridge plays to. */
  bridgeDevice?: string;
  error?: string;
}

/**
 * ShoeBox Acoustics Types (Google Resonance Audio)
 */

// Room materials for ShoeBox Acoustics
export interface ResonanceRoomMaterial {
  left: string;
  right: string;
  front: string;
  back: string;
  down: string;
  up: string;
}

// Room dimensions for ShoeBox Acoustics (meters)
export interface ResonanceRoomDimensions {
  width: number;   // X dimension
  height: number;  // Y dimension
  depth: number;   // Z dimension
}

// ShoeBox Acoustics configuration
export interface ResonanceAudioConfig {
  enabled: boolean;
  ambisonicOrder?: number;          // 1, 2, or 3 (default: 3)
  roomDimensions: ResonanceRoomDimensions;
  roomMaterials: ResonanceRoomMaterial;
}

/**
 * One powered Resonance room fed to the audio engine.
 * `id` is the simulation card id.
 */
export interface ResonanceRoomSpec {
  id: string;
  bounds: { min: [number, number, number]; max: [number, number, number] };
  materials: ResonanceRoomMaterial;
}

/** Snapshot of a live Resonance room for offline WAV export. */
export interface ResonanceExportRoom {
  id: string;
  bounds: { min: [number, number, number]; max: [number, number, number] };
  dimensions: ResonanceRoomDimensions;
  materials: ResonanceRoomMaterial;
  centerOffset: { x: number; y: number; z: number };
}

/* ========================================
 * AUDIO MODE & ORCHESTRATION TYPES
 * ======================================== */

/**
 * Audio rendering modes
 * Defines how audio sources are processed and spatialized
 */
export enum AudioMode {
  // No IR modes (6 DOF)
  NO_IR_RESONANCE = 'no_ir_resonance',  // ShoeBox Acoustics (synthetic room)
  ANECHOIC = 'anechoic',                // No Acoustics - Dry source → ambisonic encoder → binaural decoder

  // IR mode (3 DOF rotation, static position)
  // Handles all IR types: Mono (1ch), Stereo (2ch), FOA (4ch), SOA (9ch), TOA (16ch)
  AMBISONIC_IR = 'ambisonic_ir'         // All IR convolution → rotator → binaural decoder
}

/**
 * Source-Receiver IR Mapping
 * Maps source IDs to receiver IDs to their corresponding IR metadata
 * Used for simulation-based acoustics (PyroomAcoustics, PFFDTD)
 */
export interface SourceReceiverIRMapping {
  [sourceId: string]: {
    [receiverId: string]: ImpulseResponseMetadata;
  };
}

/**
 * Acoustic simulation mode types
 * Indicates which simulation engine generated the IRs
 */
export type AcousticSimulationMode = 'none' | 'pyroomacoustics' | 'pffdtd';

/**
 * Audio mode configuration
 */
export interface AudioModeConfig {
  mode: AudioMode;
  irMetadata?: ImpulseResponseMetadata;  // Required for IR modes (manual IR upload)
  ambisonicOrder: 1 | 2 | 3;             // FOA, SOA, or TOA
  simulationMode?: AcousticSimulationMode; // Indicates simulation-based IR mode
  sourceReceiverIRMapping?: SourceReceiverIRMapping; // Source-receiver IR mapping for simulations
  activeReceiverId?: string; // Currently active receiver ID
}

/**
 * Orchestrator status for UI display
 */
export interface OrchestratorStatus {
  currentMode: AudioMode;
  isReceiverModeActive: boolean;
  isIRActive: boolean;
  ambisonicOrder: 1 | 2 | 3;
  dofDescription: string;
  uiNotice: string | null;
}

/**
 * Auralization Configuration (Legacy Compatibility)
 * Used for UI components that still expect this format
 */
export interface AuralizationConfig {
  enabled: boolean;
  impulseResponseUrl: string | null;
  impulseResponseBuffer: AudioBuffer | null;
  impulseResponseFilename: string | null;
}


// ============================================================================
// Low-output diagnostics (AudioOrchestrator.getOutputDiagnostics → hint popover)
// ============================================================================

/** How a source's convolver is currently configured in AMBISONIC_IR mode. */
export interface SourceIRStatus {
  /** 'dry' = identity/no IR, 'convolved' = real IR, 'silenced' = zero-IR (no IR for this position). */
  state: 'dry' | 'convolved' | 'silenced';
  /** Broadband IR gain in dB (W-channel L2 × normalization × IR gain); -Infinity when silenced. */
  gainDb: number;
}

/** Per-source snapshot of everything between the fader and the master bus. */
export interface OutputSourceDiagnostics {
  id: string;
  position: Position3D;
  /** Post-fader, pre-mute level (SourceLevelMeter 0..1 scale). */
  level: number;
  /** Effective engine mute (track mute or solo of another sound). */
  muted: boolean;
  /** Listener→source distance in metres; null when the active mode ignores distance. */
  distance: number | null;
  /** IR status in AMBISONIC_IR mode; null in other modes. */
  ir: SourceIRStatus | null;
}

/** Snapshot of the final output and the reasons it could be quiet. */
export interface OutputDiagnostics {
  contextState: AudioContextState;
  /** Averaged post-limiter output level, RMS dBFS. */
  outputDbfs: number;
  /**
   * Current gain reduction of the master safety limiter, dB (0 = untouched, positive =
   * reducing). Sustained values mean the summed mix is too hot and sliders stop scaling.
   */
  limiterReductionDb: number;
  masterVolume: number;
  mode: AudioMode;
  /** Only sources with in-flight voices. */
  sources: OutputSourceDiagnostics[];
}

export type LowOutputHintId =
  | 'context-suspended'
  | 'master-low'
  | 'all-muted'
  | 'tracks-quiet'
  | 'out-of-simulation'
  | 'low-ir'
  | 'too-far'
  | 'generic';

type LowOutputHintAction =
  | 'resume-audio'
  | 'raise-master'
  | 'unmute-all'
  | 'open-timeline'
  | 'move-closer';

/** One helper hint shown next to the play button when the output is too quiet. */
export interface LowOutputHint {
  id: LowOutputHintId;
  message: string;
  action: { kind: LowOutputHintAction; label: string } | null;
  /** Target for 'move-closer' (nearest playing sound). */
  target?: Position3D;
}

/**
 * Progress of a simulation / listener IR swap (AudioOrchestrator.onIRSwapState).
 * While `preparing`, the previous IRs keep playing; `loaded`/`total` count the
 * per-source IRs fetched and decoded so far.
 */
export interface IRSwapState {
  phase: 'idle' | 'preparing';
  loaded: number;
  total: number;
}

/** The fields of an IR-producing simulation card (engine run or imported IRs) the audio engine reads. */
export interface ActiveIRSimulation {
  id: string;
  type: string;
  sourceReceiverIRMapping?: SourceReceiverIRMapping;
  simulationPositions?: {
    sources?: Record<string, [number, number, number]>;
    soundToPosKey?: Record<string, string>;
  };
}
