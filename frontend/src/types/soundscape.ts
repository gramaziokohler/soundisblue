/**
 * Soundscape Data Persistence Types
 *
 * TypeScript interfaces matching the backend Pydantic schemas for
 * saving/loading soundscape state to/from Speckle + local storage.
 */

import type { HybridRunInfo } from '@/types/acoustics';
import type { DrawnArea } from './area-drawing';
import type { GridPlacementMode } from './receiver';
import type { IRAcousticParameters, IRBandMetrics, SpeechTransfer, ClipVariationMode, ClipVariationOverride, SoundLevelProfile } from './audio';
import type { FoleySoundDetail, SceneLiveliness } from './analysis';
import type { PffdtdVoxelProblem } from './pffdtd';
import type { CustomMaterialRecord } from './materials';
import type { DirectivityRecord, SoundDirectivity } from './directivity';
import type { ShareConfig } from './share';

/** Global generation settings for a soundscape session */
export interface SoundscapeGlobalSettings {
  duration: number;
  steps: number;
  negative_prompt: string;
  audio_model: string;
  tts_model?: string;
  orchestrate_sounds_enabled?: boolean;
  /** Scene listening gain on the master bus (dB). Absent = 0 dB (scenes saved before it). */
  listening_gain_db?: number;
}

/** Serializable sound configuration (one card) */
export interface SoundscapeSoundConfig {
  index: number;
  /** Stable card identity — generated-state is matched by this, never by index. */
  config_id?: string;
  prompt: string;
  type?: string; // CardType: "text-to-audio", "upload", "catalog"
  duration: number;
  display_name?: string;
  /** Level in dB(A) at 1 m (version 1.1). Absent in older saves: read `dbfs` + 98. */
  level_dba?: number;
  /** Legacy level (dBFS) = level_dba − 98, still written so an older build plays the scene. */
  dbfs?: number;
  interval_seconds?: number;
  /** @deprecated read from older saves only; no longer written. Use entity_indices. */
  entity_index?: number;
  /** @deprecated read from older saves only; no longer written. Use entity_node_ids. */
  entity_node_id?: string;
  /** Each linked entity's index in the card (what sound events' entity_index points at), aligned with entity_node_ids. */
  entity_indices?: number[];
  /** The linked objects' ids: the model's object ids (manifest id = viewer node id). */
  entity_node_ids?: string[];
  /** Per-entity display metadata (name, layer path), shown with the link. */
  entity_meta?: { name?: string; layer?: string }[];
  seed_copies: number;
  steps: number;
  /** Parent analysis card index (links this sound config back to its context/usage card) */
  parent_usage_original_index?: number;
  /** Orchestration metadata (parametric trigger links between sounds) — persisted so the
   *  parametric schedule can be reconstructed, re-baked and edited after load. */
  orchestrate_meta?: SoundscapeOrchestrateMeta;
  /** Sound category from foley/scenario analysis (e.g. "background", "sound_event", "speech"). */
  category?: string;
  /** Background card plays as a global (non-spatial) bed. Unset = default (on). */
  global_playback?: boolean;
  one_shot?: boolean;
  /** Scenario pipeline reference for "incomplete" (pre-orchestrate) cards. */
  scenario_source?: Record<string, unknown>;
  /** Manual [x, y, z] override for a pending (not-yet-generated) non-entity
   *  sphere. Persisted so a pending sphere keeps its authored position after a
   *  refresh/save-load instead of falling back to camera-front spiral placement. */
  position?: number[];
  /** Source directivity + orientation (absent = omnidirectional). */
  directivity?: SoundDirectivity;
  /** TTS voice of a speech card (Gemini prebuilt voice, e.g. "Kore"). */
  voice_name?: string;
  /** TTS delivery style of a speech card ("whispering"). */
  voice_style?: string;
  /** Sound group of its scene (absent = the Shared group). */
  scene_group_id?: string;
}

/** Serializable orchestration metadata (parametric trigger links). */
interface SoundscapeOrchestrateMeta {
  orchestrateId: string;
  entryId: string;
  trigger: { type: string; expression: string[]; delay: number[] };
  variants: number[];
  allObjectIds: string[];
  speechLines?: string[];
  isSpeech?: boolean;
  voiceName?: string;
  timestamps?: string[];
}

/** Serializable per-iteration link (variant + entity), keyed by `${soundId}-${iterationIndex}`. */
export interface SoundscapeIterationLink {
  variantIndex?: number;
  entityNodeId?: string;
  entityPosition?: [number, number, number];
  entityIndex?: number;
}

/** Serializable sound event (generated/uploaded sound placed in 3D) */
export interface SoundscapeSoundEvent {
  id: string;
  audio_filename: string; // filename only, not full URL
  position: number[]; // [x, y, z]
  /** Simulated spot of a linked sound = position + this offset (set by the geometry check). Absent = none. */
  simulation_offset?: number[]; // [x, y, z]
  display_name?: string;
  prompt?: string;
  prompt_index?: number;
  /** Stable identity of the owning config. */
  config_id?: string;
  /** Level in dB(A) at 1 m (version 1.1). Absent in older saves: read `volume_dbfs` + 98. */
  level_dba?: number;
  /** The user's fader level, dB(A) at 1 m. Absent in older saves: read `current_volume_dbfs` + 98. */
  current_level_dba?: number;
  /** Legacy levels (dBFS) = the dB(A) levels − 98, still written so an older build plays the scene. */
  volume_dbfs?: number;
  current_volume_dbfs?: number;
  /** Measured level profile of the audio file (absent until measured). */
  level_profile?: SoundLevelProfile;
  interval_seconds?: number;
  current_interval_seconds?: number;
  is_uploaded: boolean;
  /** @deprecated use entity_indices instead */
  entity_index?: number;
  entity_node_id?: string; // Full Speckle object hash ID for entity matching
  entity_indices?: number[];  // All linked entity indices
  /** Per-track timeline scheduling mode (defaults to "timestamps" on load when absent). */
  scheduling_mode?: 'interval' | 'timestamps';
  /** Explicit per-track start times in seconds (used when scheduling_mode is "timestamps"). */
  timestamps?: number[];
  /** Sound category from foley/scenario analysis (e.g. "background", "sound_event", "speech"). */
  category?: string;
  /** 0-based copy index for multi-variant sounds (distinguishes variants of the same prompt). */
  copy_index?: number;
  /** Foley FX chain (ordered instances). */
  fx?: import('@/lib/audio/fx/fx-types').FxChain;
  /** Filename of the bounced FX WAV (sibling of audio_filename). */
  fx_audio_filename?: string;
  /** When true, clients should play the bounced FX file. */
  fx_enabled?: boolean;
  /** Generation inputs of this variant (JSON signature), shown when the variant is selected. */
  generated_signature?: string;
  /** Source directivity + orientation (absent = omnidirectional). */
  directivity?: SoundDirectivity;
}

/** Serializable receiver position */
export interface SoundscapeReceiver {
  id: string;
  name: string;
  position: number[]; // [x, y, z]
  type?: string;
  yaw?: number;
  pitch?: number;
  roll?: number;
  orientation_saved?: boolean;
  /** Saved first-person zoom (camera focal length, mm). */
  focal_length?: number;
  /** Excluded from acoustic simulations ("Hide for simulation"). */
  hidden_for_simulation?: boolean;
}

/** Serializable grid listener configuration */
export interface SoundscapeGridListener {
  id: string;
  name: string;
  xSpacing: number;
  ySpacing: number;
  zOffset: number;
  showListeners: boolean;
  hiddenForSimulation: boolean;
  selectedObjectIds: string[];
  boundingBox: { min: number[]; max: number[] } | null;
  points: number[][];
  placementMode?: GridPlacementMode;
  drawnArea?: DrawnArea | null;
  /** Saved first-person view per point index (GridListenerData.pointOrientations). */
  pointOrientations?: Record<string, { yaw: number; pitch: number; roll: number; focalLength?: number }>;
}

/** Serializable impulse response metadata for persistence */
export interface SoundscapeIRMetadata {
  id: string;
  url: string;
  filename: string; // Filename only, used for persistent copy
  name: string;
  format: string; // "mono", "binaural", "foa", "soa", "toa"
  channels: number;
  original_channels: number;
  sample_rate: number;
  duration: number;
  file_size: number;
  normalization_convention?: string;
  channel_ordering?: string;
  peak_amplitude?: number;
  acoustic_parameters?: IRAcousticParameters;
  acoustic_parameters_bands?: IRBandMetrics;
  speech_transfer?: SpeechTransfer;
}

/**
 * Serializable simulation settings. Pyroomacoustics fields are absent on
 * wave-based (PFFDTD) cards, which carry the grid / field fields instead
 * (the backend schema defaults whatever is missing).
 */
export interface SoundscapeSimulationSettings {
  max_order?: number;
  ray_tracing?: boolean;
  air_absorption: boolean;
  n_rays?: number;
  parallel?: boolean;
  simulation_mode: string;
  enable_grid?: boolean;
  // compas_acoustics engine only (GeometricEngineSettings in types/acoustics.ts)
  engine?: string;
  diffraction?: string;
  ambisonic_order?: number;
  tail?: string;
  n_slopes?: number;
  ray_energy_threshold_db?: number;
  seed?: number;
  scattering_split?: boolean;
  air_temperature?: number | null;
  air_humidity?: number;
  excluded_edges?: number[][];
  paths_diffraction?: boolean;
  paths_max_order?: number;
  // Hybrid (wave + geometric) only; ppw / duration below are shared with PFFDTD
  crossover_mode?: 'schroeder' | 'manual';
  crossover_hz?: number;
  crossover_factor?: number;
  /** Legacy (removed setting): the wave band is always the crossover x HYBRID.WAVE_FMAX_MARGIN. */
  wave_fmax_cap?: number;
  level_match?: boolean;
  /** Hybrid: parts the run simulates (the hybrid card); absent = both. */
  parts?: 'both' | 'wave' | 'rays';
  // PFFDTD (wave-based) only
  fmax?: number;
  ppw?: number;
  duration?: number;
  free_mode?: string; // 'off' | 'listener' | 'source'
  free_grid_spacing?: number;
  /** PFFDTD / hybrid wave part ('single' | 'double'); older saves: double. */
  precision?: string;
}

/**
 * Acoustic-region selection snapshot captured when a simulation config's
 * materials/region were last set. Used to detect that the live region was
 * re-assigned after the card was generated, and to restore it.
 */
export interface SoundscapeAcousticSelection {
  node_ids: string[];
  node_names: string[];
  geometry_ids: string[];
  is_whole_model: boolean;
  auto_detected: boolean;
}

/** Object Explorer hide / isolate / exclude view saved on a scene or simulation card. */
export interface SoundscapeObjectVisibility {
  hidden_ids: string[];
  isolated_ids: string[];
  excluded_ids: string[];
}

/** Serializable simulation configuration */
export interface SoundscapeSimulationConfig {
  id: string;
  display_name: string;
  type: string; // "pyroomacoustics", "pffdtd", "resonance", "import-irs"
  state: string;
  simulation_instance_id?: string;
  settings?: SoundscapeSimulationSettings;
  speckle_material_assignments?: Record<string, string>;
  speckle_layer_name?: string;
  speckle_geometry_object_ids?: string[];
  speckle_scattering_assignments?: Record<string, number>;
  /** Acoustic region this card was simulated with (see SoundscapeAcousticSelection). */
  speckle_acoustic_selection?: SoundscapeAcousticSelection;
  /** Saved Object Explorer view, restored when the card is powered on. */
  saved_object_visibility?: SoundscapeObjectVisibility;
  /** Model revision the completed result was simulated on. */
  simulated_revision?: number;
  simulation_results?: string;
  current_simulation_id?: string;
  /** Backend job id of an in-flight simulation, persisted so recovery can reattach after a reload. */
  current_simulation_run_id?: string;
  /** PFFDTD: grid problems the run reported after voxelising. */
  run_problems?: PffdtdVoxelProblem[];
  /** Hybrid: crossover of the finished run (results JSON `hybrid` block). */
  hybrid_info?: HybridRunInfo | null;
  imported_ir_ids?: string[];
  source_receiver_ir_mapping?: Record<string, Record<string, SoundscapeIRMetadata>>;
  receiver_positions?: Record<string, number[]>; // receiverId -> [x, y, z]
  simulation_positions?: {
    sources: Record<string, number[]>; // posKey -> [x, y, z]
    receivers: Record<string, number[]>; // receiverId -> [x, y, z]
    sound_to_pos_key?: Record<string, string>; // soundId -> posKey
    source_directivities?: Record<string, SoundDirectivity>; // posKey -> directivity (directional sources only)
    grid_listeners?: Array<{
      id: string;
      name: string;
      xSpacing: number;
      ySpacing: number;
      zOffset: number;
      selectedObjectIds: string[];
      boundingBox: { min: number[]; max: number[] } | null;
      points: number[][];
    }>; // grid configs at simulation time (for drift detection + reset)
  };
  ir_gain?: number;
  /** @deprecated IR peak normalization was removed: read from older saves only (ignored), no longer written. */
  ir_normalize_enabled?: boolean;
  material_assignments_enabled?: boolean;
  ir_import_mode?: 'single' | 'per-pair';
  /** Per-card ShoeBox room (bounds + face materials). */
  resonance_room?: SoundscapeResonanceRoom;
}

/** Per-card Resonance (ShoeBox) room persisted with a simulation card. */
interface SoundscapeResonanceRoom {
  bounds: { min: number[]; max: number[] } | null;
  materials: { left: string; right: string; front: string; back: string; down: string; up: string };
}

/** ShoeBox Acoustics room configuration (global, legacy — read on load, no longer written) */
interface SoundscapeResonanceAudioConfig {
  enabled: boolean;
  ambisonic_order?: number;
  room_dimensions: { width: number; height: number; depth: number };
  room_materials: { left: string; right: string; front: string; back: string; down: string; up: string };
}

/** Full soundscape data package */
export interface SoundscapeData {
  version: string;
  /** Project id and name; the server sets both when it saves. */
  project_id: string;
  model_name: string;
  /** Model revision that was open at the save; absent for a project without a model. */
  model_revision?: number;
  created_at: string; // ISO datetime
  global_settings: SoundscapeGlobalSettings;
  sound_configs: SoundscapeSoundConfig[];
  sound_events: SoundscapeSoundEvent[];
  // Simulation persistence (all optional, backward-compatible)
  receivers?: SoundscapeReceiver[];
  grid_listeners?: SoundscapeGridListener[];
  selected_receiver_id?: string;
  simulation_configs?: SoundscapeSimulationConfig[];
  active_simulation_index?: number;
  /** Live acoustic region of the model (Object Explorer selection) — survives refresh. */
  acoustic_region?: SoundscapeAcousticSelection;
  /** Snapshot of the custom materials assigned on any card (resolves for share-link visitors and imported project files). */
  custom_materials?: CustomMaterialRecord[];
  /** Read-only snapshot of the library directivities assigned in this soundscape. */
  directivities?: DirectivityRecord[];
  // Analysis state persistence
  analysis_state?: AnalysisState;
  // Resonance audio persistence
  resonance_audio_config?: SoundscapeResonanceAudioConfig;
  // Per-iteration variant/entity links (keyed by `${soundId}-${iterationIndex}`)
  iteration_links?: Record<string, SoundscapeIterationLink>;
  /** Per-clip trim overrides (0–1 of the source buffer), keyed `${soundId}-${iterationIndex}`. */
  iteration_trims?: Record<string, { start: number; end: number }>;
  /** Hand-set per-occurrence pitch / level, keyed `${soundId}-${iterationIndex}`. */
  iteration_variations?: Record<string, ClipVariationOverride>;
  /** Per-sound variation range (off / subtle / strong). */
  sound_variation_modes?: Record<string, ClipVariationMode>;
  /** Sound IDs currently muted in the DAW timeline. */
  muted_sounds?: string[];
  /** Sound ID currently soloed in the DAW timeline (null = none). */
  soloed_sound?: string | null;
  /** Variant sound IDs of every soloed DAW track (supersedes soloed_sound). */
  soloed_sounds?: string[];
  /** Muted scene groups, keyed `sceneGroupKey(sceneId, groupId)`. */
  muted_scene_groups?: string[];
  /** Soloed scene groups, same keys. */
  soloed_scene_groups?: string[];
  /** Group fader offsets (dB) on top of track volumes, same keys. */
  scene_group_volumes_db?: Record<string, number>;
  /** Solver-excluded iteration indices per sound ID (from audioControls). */
  excluded_iterations?: Record<string, number[]>;
  /** Reason per excluded iteration, keyed `${soundId}-${iterationIndex}`. */
  exclusion_reasons?: Record<string, string>;
  /** Public share selection (types/share.ts); filtered server-side for viewers. */
  share_config?: ShareConfig;
}

/** Body of PUT /api/projects/{project_id}/scene, without the revision it is based on. */
export interface ScenePayload {
  soundscape_data: SoundscapeData;
  audio_urls: string[];
  ir_urls: string[];
  analysis_ids?: string[];
  scenario_ids?: string[];
  /** Library directivities assigned to sounds — their balloons are copied next to the soundscape. */
  directivity_ids?: string[];
}

/** Response from PUT /api/projects/{project_id}/scene */
export interface SceneSaveResponse {
  save_revision: number;
  audio_files_copied: number;
  ir_files_copied: number;
  /** The space is full: the scene is saved, but its new sounds were not kept in the project (gone after 24 h). */
  media_skipped: boolean;
}

/** Response from GET /api/projects/{project_id}/scene */
export interface SceneLoadResponse {
  /** Null when nothing has been saved yet. */
  soundscape_data: SoundscapeData | null;
  save_revision: number;
  audio_base_url: string;
  ir_base_url: string;
  /** Referenced audio files that are gone on the server (no URL is built for them). */
  missing_audio_filenames: string[];
}

/** Response from GET /api/projects/{project_id}/stats: the saved scene and its files, not the model. */
export interface ProjectStats {
  found: boolean;
  sound_configs: number;
  sound_events: number;
  receivers: number;
  simulation_configs: number;
  analysis_cards: number;
  audio_files: number;
  audio_size_bytes: number;
  ir_files: number;
  ir_size_bytes: number;
  analysis_files: number;
  simulation_result_files: number;
  total_size_bytes: number;
  created_at: string | null;
  last_modified: string | null;
}

// ============================================================================
// Analysis State Persistence Types
// ============================================================================

/** Serializable subset of an AnalysisConfig for save/restore within soundscape.json */
export interface SerializedAnalysisConfig {
  type: string;
  display_name?: string;
  /** Stable scene identity (scene cards only) — referenced by `share_config`. */
  scene_id?: string;
  /** Saved Object Explorer view, restored when the scene is powered on. */
  saved_object_visibility?: SoundscapeObjectVisibility;
  /** Optional note shown at the bottom of the scene's Simple-mode panel. */
  footnote?: string;
  /** Set by the public share endpoint on redacted, non-shared scenes. */
  share_hidden?: boolean;
  parentContextOriginalIndex?: number;
  numSounds?: number;
  textInput?: string;
  userContext?: string;
  useAnalysisResult?: boolean;
  /** Text card: polygon area drawn in the viewer (serializable). */
  drawnArea?: DrawnArea | null;
  peopleCount?: number | null;
  likeliness?: number;
  /** Scenario cards: saved reference image (filename in the model media dir) and its display name. */
  referenceImageFilename?: string;
  referenceImageName?: string;
  /** Scenario cards: foley sound detail level. */
  soundDetail?: FoleySoundDetail;
  /** Scenario cards: scene atmosphere (calm / normal / lively). */
  liveliness?: SceneLiveliness;
  /** Per-scenario DAW sound-scene length in ms (scenario cards only). */
  timelineDurationMs?: number;
  /** Scenario cards: scene edit chat thread. */
  editChat?: import('./sceneEdit').SceneChatMessage[];
  /** Scenario cards: picked objects and drawn area (world outline) the scene is about. */
  sceneScope?: import('./sceneGroup').SceneCardScope;
  /** Scenario cards: listener the reference image was taken from. */
  viewpointListenerId?: string;
  /** Scene cards: zone and custom sound groups (absent = only the Shared group). */
  sceneGroups?: import('./sceneGroup').SceneGroup[];
  analysisOptions?: Record<string, boolean>;
  applyNoiseReduction?: boolean;
  /** Audio context card: basename of the source audio persisted under the session's
   *  data/soundscapes/<session>/audio/ dir — used to rebuild the File/buffer on load so
   *  the SED waveform and detected-sounds results survive a page refresh. */
  audio_filename?: string;
  // 3D model analysis result (strip raw from entities)
  analysisResult?: {
    analysisId: string;
    architecturalObjects: Array<{
      name: string;
      description: string;
      material: string;
      confidence: number;
      quantity: number;
      object_ids: Record<string, { min_bounds?: number[]; max_bounds?: number[] }>;
    }>;
    /** Short 1-3 word LLM-generated title for the analyzed space. */
    spaceTitle?: string;
    /** Natural-language description of the space from the analysis. */
    spaceDescription?: string;
    /** Zones of the space (2+), each with its outline. */
    zones?: import('./analysis').AnalysisZone[];
  };
  // Scenario/foley state
  scenarioResult?: any;
  scenarioId?: string | null;
  foleyResult?: any;
  selectedFoleyKeys?: string[];
  /** Scenario cards split into zones: one pipeline slot per zone group. */
  zoneRuns?: import('./analysis').SceneZoneRun[];
  /** Scenario cards: the zones step's answer ('single' | 'zones'). */
  zonesDecision?: 'single' | 'zones';
  /** Scenario cards split into zones: the Shared group's beds (`done` absent in early saves = not done). */
  sharedBeds?: { beds: import('./analysis').SharedBed[]; done?: boolean };
  // Hierarchical: generated prompts for this analysis card
  prompts?: Array<{
    id: string;
    text: string;
    displayName?: string;
    selected: boolean;
    entities?: any[];
    position?: [number, number, number];
    metadata?: Record<string, unknown>;
  }>;
  // Direct sound configs created from this analysis card's prompts
  // (indices into the top-level soundscape.sound_configs array)
  sound_config_indices?: number[];
}

/** Analysis state stored inside soundscape.json */
export interface AnalysisState {
  active_tab: number;
  configs: SerializedAnalysisConfig[];
  /** Breadcrumb navigation state: which context/usage cards have children */
  card_flow?: {
    contextAdvanced: number[];
    usageAdvanced: number[];
    contextToUsageMap: Record<number, number[]>;
    usageToSoundMap: Record<number, number[]>;
  };
}
