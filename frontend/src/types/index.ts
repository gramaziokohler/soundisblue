// Import card types
import type { CardType, CardBaseConfig, ProgressLane } from './card';
export type { CardType, CardBaseConfig, ProgressLane };
export { CARD_TYPE_LABELS } from './card';

// Import and re-export Speckle Scene types
import type { RenderStyle, ModelLoadPhase, ModelLoadProgress } from './speckle-scene';
export type { RenderStyle, ModelLoadPhase, ModelLoadProgress };

// Import and re-export SED types
import type { SEDAudioInfo, DetectedSound, SEDAnalysisOptions } from './sed';
import type { SoundLevelProfile } from './audio';
export type { SEDAudioInfo, DetectedSound, SEDAnalysisOptions };

// Import and re-export Receiver types
import type { ReceiverData, GridListenerData } from './receiver';
export type { ReceiverData, GridListenerData };

// Import and re-export source directivity types
import type {
  SoundDirectivity,
} from './directivity';
export type { SoundDirectivity };

// Import and re-export Analysis types
import type {
  AnalysisConfig,
  AnalysisResult,
} from './analysis';
export type {
  AnalysisConfig,
  AnalysisResult,
};

// Import and re-export Acoustics types
import type {
  SimulationConfig
} from './acoustics';
export type {
  SimulationConfig
};

// Type Definitions
export interface MeshGeometry {
  vertices: number[][];
  faces: number[][];
  face_entity_map?: number[];  // Maps face index to entity index
}

export interface SoundEvent {
  id: string;
  url: string;
  position: [number, number, number];
  /** Linked sound whose geometry check pushed it off its surface: the simulation runs at position + offset (the sphere stays on the surface). */
  simulation_offset?: [number, number, number];
  geometry: MeshGeometry;
  display_name?: string;
  prompt?: string;
  prompt_index?: number;
  /** Stable identity of the owning config — generated-state matching key. */
  config_id?: string;
  total_copies?: number;
  /** Level in dB(A) at 1 m from the source (a global room tone: dB(A) in the room). */
  level_dba?: number;
  /** The user's fader level (dB(A) at 1 m); the live value is audioControlsStore.soundVolumes. */
  current_level_dba?: number;
  /** Measured level profile of the audio file (A-weighted correction, octave spectrum). */
  level_profile?: SoundLevelProfile;
  /**
   * In memory only, never saved: the levels were converted from a legacy dBFS save (+98) and
   * still lack the A correction; `applyLevelProfile` adds it once the profile is measured.
   */
  level_from_dbfs?: true;
  interval_seconds?: number; // Playback interval in seconds
  current_interval_seconds?: number; // Current interval override (user-adjustable)
  isUploaded?: boolean; // Flag indicating this sound was uploaded (not generated)
  entity_index?: number; // Primary entity index (entities[0].index) — kept for sphere-manager backward compat
  entity_indices?: number[]; // All linked entity indices (multi-entity support)
  /** Explicit playback timestamps in "MM:SS" format (from foley/scenario JSON). */
  timestamps?: string[];
  /** Default scheduling mode hint carried from source data. */
  scheduling_mode?: 'interval' | 'timestamps';
  /** True for pre-generation placeholder spheres (no audio, lighter color). */
  isPending?: boolean;
  /** Sound category from foley/scenario analysis (e.g. "background", "sound_event", "speech") */
  category?: string;
  /** Foley FX chain authored in the sound editor. */
  fx?: import('@/lib/audio/fx/fx-types').FxChain;
  /** Bounced WAV produced by the last Save in the sound editor. */
  fx_url?: string;
  /** When true, playback / waveforms / export use `fx_url` instead of `url`. */
  fx_enabled?: boolean;
  /**
   * Generation inputs this variant was made from (see
   * `utils/generationSignature.captureVariantSignature`). Loaded into the card's
   * settings editor when the variant is selected.
   */
  generated_signature?: string;
  /**
   * Radiation pattern + orientation of this source (undefined = omnidirectional).
   * Shared by the variants of one prompt like `position`; part of the simulation
   * source key (utils/positionKey.ts).
   */
  directivity?: SoundDirectivity;
}

/** Shape of a linked 3D entity (Speckle object or Three.js entity) */
export interface SoundEntity {
  index?: number;
  type?: string;
  name?: string;
  position?: number[];
  bounds?: {
    min?: number[];
    max?: number[];
    center?: number[];
  };
  nodeId?: string;
  /** The linked object's id (manifest id = viewer node id); `nodeId` holds the same id. */
  id?: string;
  /** Layer path of the entity, shown with the link. */
  layer?: string;
  speckle_type?: string;
  geometry?: any;
  /** Foley fallback position used when viewer can't resolve bounds */
  foleyPosition?: [number, number, number];
  [key: string]: any;
}

export interface SoundGenerationConfig {
  prompt: string;
  /** Stable identity for this card — survives index reshuffles and model switches.
   *  Generated events carry the same `config_id`; never rely on array position. */
  config_id?: string;
  duration: number;
  /** Classifier-free guidance. TangoFlux/AudioLDM2: 0-10; Stable Audio 3: 0-1 (default 0.9). */
  guidance_scale?: number;
  /** ElevenLabs `prompt_influence` (0–1). Ignored by TangoFlux (uses guidance_scale). */
  prompt_influence?: number;
  /** ElevenLabs seamless looping. Defaults to true at generation time for background beds. */
  loop?: boolean;
  /**
   * Background cards only: play as a global (non-spatial) room tone with no origin —
   * no direction or distance attenuation, at its level in the room, still convolved by
   * the room — with its sphere hidden. Unset = GLOBAL_SOURCE.DEFAULT_ENABLED (off: a
   * positioned source). Playback-only: not a generation input.
   */
  global_playback?: boolean;
  /**
   * Short discrete one-shot (LLM label: impact, knock, page turn). ElevenLabs gets
   * no duration (auto length); SA3/TangoFlux trim the silence around the sound.
   */
  one_shot?: boolean;
  negative_prompt: string;
  seed_copies: number;
  steps: number;
  /** @deprecated use entities[] instead */
  entity?: any;
  entities?: SoundEntity[];
  display_name?: string;
  /** Level in dB(A) at 1 m (LLM estimate, card default or the user's fader). */
  level_dba?: number;
  interval_seconds?: number; // Playback interval from LLM estimation
  type?: CardType; // Card type from CardType (single source of truth)
  error?: string | null; // Per-card error message
  /** Explicit playback timestamps in "MM:SS" format (from foley/scenario JSON). */
  timestamps?: string[];
  /** Manual position override for pre-generation sphere placement. */
  position?: [number, number, number];
  /** Source directivity + orientation, copied onto the events this card generates. */
  directivity?: SoundDirectivity;
  // Uploaded audio fields (when bypassing generation)
  uploadedAudioBuffer?: AudioBuffer; // Audio buffer for playback
  uploadedAudioInfo?: SEDAudioInfo; // Audio metadata for display
  uploadedAudioUrl?: string; // Object URL for fetching audio data
  // Catalog (Google Sound Library) fields
  selectedCatalogSound?: CatalogSoundSelection; // Selected sound from catalog
  catalogSelectedCategory?: { id: string; name: string }; // Persisted category selection for undo
  /** Original index of the usage card that generated this sound config (for parent-child filtering) */
  parentUsageOriginalIndex?: number;
  /** Sound group of its scene (`SceneGroup.id`); unset or unknown = the Shared group. */
  sceneGroupId?: string;
  /** Sound category from foley/scenario analysis (e.g. "background", "sound_event", "speech") */
  category?: string;
  /** TTS voice name (Gemini prebuilt voices: Kore, Fenrir, Puck, etc.) */
  voice_name?: string;
  /**
   * TTS delivery style of every line ("whispering", "excited and fast"); empty /
   * unset = neutral. Sent as Gemini `speech_metadata.style`, never inside the text.
   */
  voice_style?: string;
  /** Orchestration metadata from the pipeline (foley+speech → orchestrate) */
  orchestrateMeta?: {
    orchestrateId: string;
    entryId: string;
    trigger: { type: string; expression: string[]; delay: number[] };
    variants: number[];
    allObjectIds: string[];
    speechLines?: string[];
    isSpeech?: boolean;
    voiceName?: string;
    /** Original foley/speech timestamps (MM:SS) — fallback when trigger resolution fails. */
    timestamps?: string[];
  };
  /** Scenario pipeline reference for an "incomplete" card (foley+speech only, pre-orchestrate). */
  scenarioSource?: import('./analysis').ScenarioSource;
  /** Generation-input snapshot captured when the card was generated (see `utils/generationSignature.ts`). Transient. */
  generatedSignature?: string;
}

/** Options of one sound-generation invocation (several may run concurrently). */
export interface GenerateSoundsOptions {
  /** Regenerate already-generated targets too (their events are replaced). */
  force?: boolean;
  /** Text-to-audio model for this invocation only (defaults to the app-wide setting). */
  audioModel?: string;
  /** Skip the post-generation orchestration (the caller re-orchestrates the scene itself). */
  skipOrchestrate?: boolean;
}

/** Result of one sound-generation invocation. */
export interface GenerateSoundsOutcome {
  /** Why the invocation failed or stopped, or null. */
  error: string | null;
}

/** A sound selected from the Google Sound Library catalog */
export interface CatalogSoundSelection {
  name: string;
  url: string;
  category: string;
}

// ─── Job persistence types ────────────────────────────────────────────────────

export type JobType = 'sound' | 'tts' | 'sed' | 'pyroom' | 'pffdtd' | 'llm' | 'loop';

export interface JobRecord {
  jobId: string;
  jobType: JobType;
  timestamp: number;
  meta?: {
    configIndex?: number;
    kind?: string;
    scenarioId?: string;
    /** llm: the zone slot (`SceneZoneRun.groupId`) of a split scene the job writes to; unset = the card itself. */
    zoneGroupId?: string;
    /** pyroom: the simulation config id the job belongs to (stable across reorder/reload).
     *  scene_edit: the scene's `scene_id`. */
    configId?: string;
    /** pyroom: which simulation instance card the job belongs to. */
    instanceId?: string;
    /** pyroom / pffdtd: model revision submitted for simulation (tagged on the recovered result). */
    modelRevision?: number;
    /** loop: which sound the loop region applies to. */
    soundId?: string;
    /** sound/tts: the backend-echoed `prompt_index` (batch index for sound, card
     *  index for tts) → owning card's `config_id`, so recovery re-keys results
     *  onto the same config-keyed ids the live path assigns. */
    configIdByPromptIndex?: Record<number, string>;
    /** Project the job was submitted for — lets another tab or device (and other
     *  projects of the same user) ignore jobs that belong elsewhere. Read it with `jobProjectId`. */
    projectId?: string;
    /** The same, as entries and job hashes written before the rename name it. Read only by `jobProjectId`. */
    modelId?: string;
  };
}

/** A finished acoustics simulation job kept past its Redis TTL (GET /api/finished-simulations). */
export interface FinishedSimulation {
  jobId: string;
  jobType: Extract<JobType, 'pyroom' | 'pffdtd'>;
  /** Completion time in ms. */
  completedMs: number;
  meta?: JobRecord['meta'];
  result: any;
}

export type SoundState = 'playing' | 'paused' | 'stopped';

// Per-user preferences (Advanced Settings)
import type { UserPreferences } from './preferences';
export type { UserPreferences };

// Import SidebarTabValue from constants for single source of truth

export type LoadTab = 'sample' | 'upload';

// Simulation geometry preflight types

// In-app bug reports
export type {
  BugReportCategory,
  BugReportLogLevel,
  BugReportLogEntry,
  BugReportFailedRequest,
  BugReportContext,
  BugReportPayload,
  BugReportCreated,
} from './bugReport';

// Send sound scenes to another model
export * from './share';
export * from './sceneEdit';
export * from './sceneGroup';
export * from './help';
export * from './docs';

// Import and re-export diagnostics types
import type {
  AudioMemoryStats, SoundLightStats, RendererStats, AudioContextHealth,
  PerformanceSample, PerformanceMetricId, MeterLevel, ClientDiagnosticEvent,
} from './diagnostics';
export type {
  AudioMemoryStats, SoundLightStats, RendererStats, AudioContextHealth,
  PerformanceSample, PerformanceMetricId, MeterLevel, ClientDiagnosticEvent,
};

// Local model manifest (own geometry store)
export type {
  ModelDiff,
  ModelLayer,
  ModelManifest,
  ModelMaterial,
  ModelObject,
  ModelSource,
  ModelSourceKind,
  ModelStats,
  ModelWarning,
} from '@/lib/model/model-types';

// Projects, uploads, versions and storage of local models
export type {
  ImportCommitted,
  ModelImportCommitted,
  ModelImportJob,
  ModelImportNeedsSpace,
  ModelImportResult,
  ProjectBusyReason,
  ProjectExportResult,
  ProjectExportStart,
  ProjectInfo,
  ProjectJob,
  ProjectRevisionInfo,
  ProjectUpdateRequest,
  StorageFreeRequest,
  StorageFreeResponse,
  StorageProjectUsage,
  StorageUsageResponse,
  StorageVersionUsage,
  UploadCompleteResponse,
  UploadStartRequest,
  UploadStartResponse,
  UploadStatusResponse,
  ModelReimportRequest,
  ModelReimportResponse,
} from './project';
export type {
  ModelRevisionImpactReport,
  ModelRevisionImpactRequest,
  ModelRevisionObjectImpact,
  ModelVersionObjectStatus,
  ModelVersionPlacementPoint,
  ModelVersionRegion,
  ModelVersionTolerance,
} from './modelRevisionImpact';
export type {
  AdminOverview,
  AdminReport,
  AdminUser,
  AdminUserChange,
  AdminUsersPage,
  AuthConfig,
  AuthMode,
  GenerationAllowance,
  Me,
  ShareReportReason,
} from './account';
