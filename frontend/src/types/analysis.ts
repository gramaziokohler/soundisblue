/**
 * Analysis Types
 *
 * Types for the Analysis section that manages three types of context analysis:
 * - 3D Model context (geometry_service.py)
 * - Audio context (sed_service.py)
 * - Text context (llm_service.py)
 */

import type { SEDAudioInfo, SEDAnalysisOptions } from './sed';
import type { DrawnArea } from './area-drawing';
import type { CardBaseConfig, CardType, SavedObjectVisibility } from './card';

// ============================================================================
// Analysis Config Types
// ============================================================================

/**
 * Base analysis config (extends CardBaseConfig)
 */
export interface AnalysisBaseConfig extends CardBaseConfig {
  type: CardType;
  /** Original index of the context card that generated this usage card (for parent-child filtering) */
  parentContextOriginalIndex?: number;
  /** Per-card config-validation error message, rendered as an inline Notice bar (not a toast) */
  error?: string | null;
  /** LLM override for this card's agent calls (Simple-mode composer). Undefined = app default. */
  llmModel?: string;
  /** Stable scene identity (scene cards only; assigned by `utils/scene-id.ts`). */
  scene_id?: string;
  /** Zone and custom sound groups of a scene card (the Shared group is implicit and always first). */
  sceneGroups?: import('./sceneGroup').SceneGroup[];
  /** Object Explorer hide / isolate state saved on this scene; restored when it is powered on. */
  savedObjectVisibility?: SavedObjectVisibility;
  /** Optional note shown at the bottom of the scene's Simple-mode panel. */
  footnote?: string;
  /** Public share view: a non-shared scene redacted to a stub by the backend. Never shown. */
  share_hidden?: boolean;
}

/**
 * Audio Analysis Config
 */
export interface AudioAnalysisConfig extends AnalysisBaseConfig {
  type: 'audio';
  audioFile: File | null;
  audioInfo: SEDAudioInfo | null;
  audioBuffer: AudioBuffer | null;
  analysisOptions: SEDAnalysisOptions;
  /** Whether to apply noise reduction when extracting SED audio segments */
  applyNoiseReduction?: boolean;
  /** Basename of the source audio persisted under data/soundscapes/<session>/audio/ so the
   *  SED waveform + detected-sounds results can be reconstructed after a page refresh. */
  persistedAudioFilename?: string;
}

/**
 * Text Analysis Config
 */
export interface TextAnalysisConfig extends AnalysisBaseConfig {
  type: 'text';
  textInput: string;
  /** Use the parent 3D model analysis as context (links prompts to analysis groups). */
  useAnalysisResult: boolean;
  /** Polygon area drawn in the viewer; sounds are placed inside it when present. */
  drawnArea?: DrawnArea | null;
}

/**
 * Architectural object identified by model analysis
 */
export interface ArchitecturalObject {
  name: string;
  description: string;
  material: string;
  quantity: number;
  /** Dict keyed by Speckle hex ID → optional bounds from backend.
   *  Use Object.keys(object_ids) to obtain the flat ID list. */
  object_ids: Record<string, { min_bounds?: number[]; max_bounds?: number[] }>;
}

/**
 * Result data from model analysis
 */
/**
 * A functional zone of the analyzed space (`zones` of the model-analysis result, only when there are 2-6). The outline
 * is built in code from the zone's objects (backend `utils/scene_zones.py`), never by the LLM.
 */
export interface AnalysisZone {
  id: string;
  title: string;
  typology: string;
  object_ids: string[];
  /** Share (0-1) of the whole space's people in this zone. */
  people_share: number;
  outline: import('./sceneGroup').ZoneOutline;
}

export interface ModelAnalysisResultData {
  analysisId: string;
  architecturalObjects: ArchitecturalObject[];
  spaceTitle?: string;
  spaceDescription?: string;
  /** Zones of the space (2+); absent when the analysis found one space. */
  zones?: AnalysisZone[];
}

/**
 * Analyze 3D Model Config — streaming architectural object identification
 */
export interface AnalyzeModelConfig extends AnalysisBaseConfig {
  type: 'model-analysis';
  liveScreenshots: string[];
  userContext: string;
  modelEntities: any[];
  /** The card analyses the model that was open when it was added. */
  usesOpenModel?: boolean;
  analysisResult?: ModelAnalysisResultData;
}

/**
 * Union type for all analysis configs
 */
export type AnalysisConfig = AudioAnalysisConfig | TextAnalysisConfig | AnalyzeModelConfig | ScenarioConfig | FreeformConfig;

// ============================================================================
// Freeform Config
// ============================================================================

/**
 * Freeform (placeholder) config — no analysis, just a named card that lets
 * the user proceed directly through the workflow without running any analysis.
 * Used for "Skip context" (context section) and "Skip usage" (usage section).
 */
export interface FreeformConfig extends AnalysisBaseConfig {
  type: 'freeform';
}

// ============================================================================
// Scenario Types
// ============================================================================

interface ScenarioEventItem {
  timestamp: string;
  description: string;
}

export interface ScenarioItem {
  title: string;
  duration: string;
  /** Total people — the requested count, or the one the scenarist inferred from the prompt. */
  peopleCount: number;
  /** Who they are, e.g. "2 adults, 3 children" (absent on older scenarios). */
  peopleDescription?: string;
  /** False when the prompt asked for no voices or nobody talks — the speech agent is skipped. */
  hasSpeech?: boolean;
  /** [width, depth, height] (m) the scenarist read from the prompt / image; [] when none. */
  roomDimensions?: number[];
  likeliness: number;
  events: ScenarioEventItem[];
}

export interface ScenarioResult {
  scenarios: ScenarioItem[];
  scenarioId: string;
}

/**
 * Rhythm of an ongoing foley activity (page turns, typing, sips…). The backend
 * spreads its occurrences (`timestamps`) and the orchestrator chains them as
 * `after(<self>#k)` with these gaps, so a re-orchestration keeps the rhythm.
 */
export interface FoleyRecurrence {
  perMinute: number;
  regularity: 'steady' | 'irregular' | string;
  /** "MM:SS", or the sound that starts it: "after(<id>#<k>)" / "overlap(<id>#<k>)". */
  start: string;
  end: string;
  /** End-to-start gap (s) before occurrences 2..n. */
  gaps: number[];
  /** Irregular activities: the first occurrence lags its start / cause by this (s). */
  firstDelay?: number;
}

export interface FoleySoundEvent {
  id: string;
  soundName: string;
  description: string;
  duration: string;
  timestamps: string[];
  category: string;
  objectsInvolved: string[];
  position: number[];
  /** Level in dB(A) at 1 m from the source, from the foley agent's reference ladder (absent in older results). */
  levelDbA?: number;
  /** Legacy level text of a result saved before `levelDbA` (e.g. a shared bed's "-42 dBFS"). */
  spl?: string;
  /** Background bed coming from a place / direction (window, wall, vent…): plays positioned, not global. */
  spatial?: boolean;
  /** Short discrete one-shot (impact, knock): generated at auto length, not the estimated `duration`. */
  oneShot?: boolean;
  /** Distinct audio variants to generate for this sound type (1-5). */
  copyCount?: number;
  /** Set for an ongoing activity: its occurrences are spread and chained by code. */
  recurrence?: FoleyRecurrence | null;
}

/** Foley agent's crowd voices: a Text-to-Audio prompt (always generated). */
interface FoleyCrowdChoice {
  prompt: string;
}

export interface FoleyScenario {
  scenario_title: string;
  sound_events: FoleySoundEvent[];
}

export interface FoleyResult {
  scenarios: FoleyScenario[];
  foleyId: string;
  /** Crowd voices for the people present who are not talking (utils/crowdBed.ts). */
  crowd?: FoleyCrowdChoice | null;
}

interface SpeechEntry {
  id: string;
  timestamps: string[];
  character: string;
  script: string;
  position: number[];
  /** Delivery style of the whole block ("whispering"); "" / absent = neutral. */
  style?: string;
}

export interface SpeechResult {
  speeches: SpeechEntry[];
  speechId: string;
}

interface OrchestrateTrigger {
  type: string;
  expression: string[];
  delay: number[];
}

interface OrchestrateEntry {
  id: string;
  soundName: string;
  description: string;
  category: string;
  /** Background bed with a location (passed through from the foley entry). */
  spatial?: boolean;
  /** Short one-shot (passed through from the foley entry). */
  oneShot?: boolean;
  duration: string;
  trigger: OrchestrateTrigger;
  /** Original foley/speech timestamps (MM:SS), one per trigger expression slot. */
  timestamps: string[];
  /** TTS voice label for speech entries (e.g. "Clara"); empty for foley. */
  character: string;
  /** Speech delivery style (SpeechEntry.style); empty for foley. */
  style?: string;
  objectsInvolved: string[];
  position: number[];
  variants: number[];
  /** Level filled by the backend: "62 dB(A)" (dB(A) at 1 m); an older result holds "-18 dBFS". */
  spl: string;
  /** Speech only: vocal effort of its style ("normal", "raised", "whisper"…), read by the Lombard raise. */
  effort?: string;
  /** Ongoing activity: the trigger is a code-built chain from this rhythm. */
  recurrence?: FoleyRecurrence | null;
}

interface OrchestrateResult {
  playlist: OrchestrateEntry[];
  orchestrateId: string;
}

/**
 * Reference a sound card carries back to the scenario pipeline (scenario + foley +
 * speech) that produced it, so orchestration can be re-run at generation time from
 * the user's edited cards. Carries the raw foley/speech entry fields needed to
 * rebuild the orchestrate agent input (deleted cards, removed speech lines, changed
 * copy counts are all reflected here at generation time).
 */
export interface ScenarioSource {
  scenarioId: string;
  foleyId: string | null;
  speechId: string | null;
  /** Foley `sound.id` or speech `speech.id` — links orchestrate output back to this card. */
  entryId: string;
  isSpeech: boolean;
  /** User-controlled number of audio copies to generate. */
  copyCount: number;
  // ── raw entry fields used to rebuild the orchestrate input ──
  soundName: string;
  description: string;
  category: string;
  duration: string;
  timestamps: string[];
  objectsInvolved: string[];
  position: number[];
  character: string;
  script: string;
  speechLines: string[];
  /** Resolved TTS voice value (Gemini prebuilt voice) for speech cards. */
  voiceName?: string;
  /** Speech delivery style chosen by the speech agent (the card's `voice_style` seed). */
  voiceStyle?: string;
  /** Ongoing activity rhythm — sent back so a re-orchestration keeps the chain. */
  recurrence?: FoleyRecurrence;
}

/** Foley "sound detail" level — how finely scenario actions are split into sound events. */
export type FoleySoundDetail = 'essential' | 'balanced' | 'detailed' | 'exhaustive';

/** Scene "Atmosphere": how busy the generated scene is (all scenario agents + crowd bed). */
export type SceneLiveliness = 'calm' | 'normal' | 'lively';

/**
 * Scenario Config — streams a scenario from scenarist agent, then calls foley artist
 */
export interface ScenarioConfig extends AnalysisBaseConfig {
  type: 'scenario';
  userContext: string;
  /** People in the scenario; null = the scenarist infers them from the prompt / image. */
  peopleCount: number | null;
  likeliness: number;
  /** Length (ms) of the single generated sound scene this scenario produces —
   *  drives this scenario's DAW timeline section when its sounds are active. */
  timelineDurationMs: number;
  /** If true, pass the most recent model-analysis result as furniture context */
  useAnalysisResult: boolean;
  /** Raw streamed text (typewriter) */
  scenarioRawText: string;
  /** Structured scenario result after streaming completes */
  scenarioResult: ScenarioResult | null;
  /** UUID of the saved scenario file */
  scenarioId: string | null;
  /** Foley result after calling foley artist */
  foleyResult: FoleyResult | null;
  /** Keys of foley sounds currently selected for sound generation */
  selectedFoleyKeys: string[];
  /** Speech result after calling speech agent */
  speechResult: SpeechResult | null;
  /** UUID of the saved speech file */
  speechId: string | null;
  /** Orchestrate result after calling orchestrate agent */
  orchestrateResult: OrchestrateResult | null;
  /** UUID of the saved orchestrate file */
  orchestrateId: string | null;
  /** When `false`, the speech agent is skipped (foley only). Undefined = include speech. */
  includeSpeech?: boolean;
  /** How finely the foley agent splits actions into sound events. Undefined = DEFAULT_FOLEY_SOUND_DETAIL. */
  soundDetail?: FoleySoundDetail;
  /** Scene atmosphere for every agent and the crowd bed. Undefined = DEFAULT_SCENE_LIVELINESS. */
  liveliness?: SceneLiveliness;
  /** Reference images (data URIs) sent to the scenarist. Transient — not saved or kept in undo history. */
  referenceImages?: string[];
  /** File name of the composer's reference image (Scene settings preview). Saved with the project. */
  referenceImageName?: string;
  /** Server filename of the reference image once saved with the project (model media dir). */
  referenceImageFilename?: string;
  /** Scene edit chat thread (saved with the scene, never an undo step — see analysisStore.setSceneChat). */
  editChat?: import('./sceneEdit').SceneChatMessage[];
  /** Runtime URL of the saved reference image (audio base URL + filename), set on load. Not saved. */
  referenceImageUrl?: string;
  /** Part of the model the scene is about (composer "Where"); unset = the whole model. Saved with the project. */
  sceneScope?: import('./sceneGroup').SceneCardScope;
  /** Listener the reference image was taken from (its position and view are sent to the scenarist). Saved. */
  viewpointListenerId?: string | null;
  /**
   * A scene split into zones: one pipeline slot per zone group (scenarist → foley + speech), run in parallel. Absent =
   * the single-scene path (the top-level result fields). Saved.
   */
  zoneRuns?: SceneZoneRun[];
  /** The zones step's answer: 'single' = one scene for the whole space, 'zones' = split. Absent = not asked. Saved. */
  zonesDecision?: 'single' | 'zones';
  /**
   * Global beds of a split scene (its Shared group), from `/api/shared-beds` plus the crowd bed. `done` = the
   * shared-beds agent answered (the crowd bed alone leaves it false, so a resume asks the agent again). Saved.
   */
  sharedBeds?: { beds: SharedBed[]; done: boolean } | null;
}

/** One zone's pipeline results on a split scene card (the same fields as the single-scene path). */
export interface SceneZoneRun {
  /** The zone's sound group on the scene card (`sceneGroups`). */
  groupId: string;
  /** The analysis zone it came from (`AnalysisZone.id`). */
  zoneId: string;
  scenarioResult: ScenarioResult | null;
  scenarioId: string | null;
  foleyResult: FoleyResult | null;
  selectedFoleyKeys: string[];
  speechResult: SpeechResult | null;
  speechId: string | null;
}

/** A Shared-group bed of a split scene: a foley background entry with its level (`levelDbA`). */
export type SharedBed = FoleySoundEvent;

// ============================================================================
// Analysis Result Types
// ============================================================================

/**
 * Generated text prompt result (after generation)
 */
export interface TextPromptResult {
  id: string;
  text: string;
  /** Optional display name override (e.g. soundName from foley, separate from prompt text) */
  displayName?: string;
  selected: boolean;
  /** @deprecated use entities[] instead */
  entity?: any;
  entities?: any[]; // All linked entities (multi-entity support)
  /** Pre-computed position from area drawing (overrides random placement) */
  position?: [number, number, number];
  metadata?: {
    /** Level in dB(A) at 1 m. */
    level_dba?: number;
    interval_seconds?: number;
    duration_seconds?: number;
    confidence?: number;
    detection_segments?: Array<{ start_sec: number; end_sec: number }>;
    /** Explicit playback timestamps in "MM:SS" format (from foley/scenario JSON). */
    timestamps?: string[];
    /** Sound category from foley analysis (e.g. "background", "sound_event", "speech") */
    category?: string;
    /** Background bed with a location (window, wall, vent…), from the foley agent. */
    spatial?: boolean;
    /** Short one-shot (LLM label): the card gets `one_shot`. */
    one_shot?: boolean;
    /** Orchestration metadata from the full pipeline (foley+speech → orchestrate) */
    orchestrateMeta?: {
      orchestrateId: string;
      entryId: string;
      trigger: { type: string; expression: string[]; delay: number[] };
      variants: number[];
      allObjectIds: string[];
      isSpeech: boolean;
      voiceName?: string;
      /** Speech delivery style from the orchestrate entry. */
      voiceStyle?: string;
      speechLines?: string[];
      /** Original foley/speech timestamps (MM:SS) — fallback when trigger resolution fails. */
      timestamps?: string[];
    };
    /** Scenario pipeline reference for an "incomplete" card (foley+speech only, pre-orchestrate). */
    scenarioSource?: ScenarioSource;
    /** Sound group of the card made from this prompt (a zone of a split scene); unset = the Shared group. */
    sceneGroupId?: string;
  };
}

/**
 * Analysis result (after generation)
 */
export interface AnalysisResult {
  configIndex: number;
  prompts: TextPromptResult[];
  generatedAt?: Date;
}

/** Live progress of one card's running analysis (cards analyze concurrently). */
export interface CardAnalysisStatus {
  status: string;
  /** Full thinking text of the running LLM agent. */
  thinking: string;
  /** 0..100 */
  progress: number;
}

// ============================================================================
// Section Props
// ============================================================================
