/**
 * Scene Workflow Types
 *
 * Types for the Simple (bubble) UI mode and its one-shot sound-scene pipeline:
 * Analyze model → Scenario → Foley + Speech → Generate all sounds.
 */

import type { DrawnArea } from './area-drawing';
import type { AnalysisZone, FoleySoundDetail, SceneLiveliness } from './analysis';

/** Top-level UI presentation. `simple` = floating bubbles, `expert` = sidebars + cards. */
export type UIMode = 'simple' | 'expert';

/**
 * Pipeline steps, in execution order. `zones` waits for the user's choice when the analysis found 2+ zones and the
 * scene covers the whole model (utils/sceneWorkflow.ts `shouldAskZones`); otherwise it is skipped.
 */
export type SceneWorkflowStep = 'analyze' | 'zones' | 'scenario' | 'foley' | 'generate';

/** A reference image attached in the composer (fed to model analysis as a screenshot). */
interface SceneReferenceImage {
  name: string;
  /** base64 data URI — the format model analysis accepts for screenshots. */
  dataUrl: string;
  /** Listener the picture was taken from (its position and view become the picture's point of view); null = none. */
  viewpointListenerId: string | null;
}

/**
 * Where in the model a scene happens. Empty = the whole model. Picked objects guide the scenario (activity
 * around them); a drawn area is a boundary. Picking objects clears the area and drawing an area clears the objects.
 */
export interface SceneScope {
  objectIds: string[];
  area: DrawnArea | null;
}

/** Options chosen in the prompt composer for one scene. */
export interface SceneWorkflowOptions {
  includeSpeech: boolean;
  /** Length of the generated scene timeline (ms). */
  durationMs: number;
  /** Text-to-audio model used for the generate step (AUDIO_MODEL_* constant). */
  audioModel: string;
  /** LLM for the model analysis + scenario / foley / speech agents (LLM_MODEL_* constant). */
  llmModel: string;
  /** Scenario agent: likeliness of the scenario (1 = unusual … 10 = typical); shown in the UI inverted as "Surprise me". */
  likeliness: number;
  /** Foley agent: how finely the scenario's actions are split into sound events. */
  soundDetail: FoleySoundDetail;
  /** Scene atmosphere: calm / normal / lively (activity rates, dialogue density, crowd bed). */
  liveliness: SceneLiveliness;
  /** Language of the generated speech, free text (e.g. "Swiss German"). Empty keeps
   *  the app-wide TTS language; otherwise it becomes the app-wide TTS language. */
  speechLanguage: string;
  /** Optional reference image for the model analysis. */
  image: SceneReferenceImage | null;
  /** Part of the model the scene is about (empty = whole model). */
  scope: SceneScope;
  /** Run a fresh model analysis for this scene: set when `spaceTypology` differs from the analyzed title, or when the user removed the typology. */
  reanalyze: boolean;
  /** Space typology the user wrote for the re-analysis (it becomes the analysis title); '' keeps the analyzed one, or lets the LLM infer it on a re-analysis. */
  spaceTypology: string;
}

/** `awaiting` = paused on the zones step until `confirmZones` (an active run, like `running`). */
type SceneRunStatus = 'running' | 'awaiting' | 'error' | 'stopped';

/**
 * Runtime state of one scene workflow, keyed by its scenario card index.
 * Scenes run concurrently and independently (no queue).
 */
export interface SceneRun {
  /** Stable id of this run (the usage index shifts when an earlier card is removed). */
  runId: string;
  /** Start time (ms epoch) — the most recently started running scene is the focus. */
  startedAt: number;
  usageIndex: number;
  contextIndex: number;
  options: SceneWorkflowOptions;
  status: SceneRunStatus;
  /** Step currently executing (or the one that failed / was stopped). */
  step: SceneWorkflowStep | null;
  /** Steps skipped because their result already existed (e.g. reused model analysis). */
  reusedSteps: SceneWorkflowStep[];
  error: string | null;
  /** Zones the analysis proposed, set while the run is `awaiting` the zones decision. */
  zoneProposals?: AnalysisZone[];
}

/** Derived per-scene display state for a bubble. */
type SceneBubbleStatus = 'running' | 'awaiting' | 'error' | 'incomplete' | 'done';

export interface SceneProgress {
  status: SceneBubbleStatus;
  step: SceneWorkflowStep | null;
  /** Global advancement across all steps, 0..1. */
  fraction: number;
  statusText: string;
  /** Advancement of the running step, 0..100 (0 when idle). */
  stepPercent: number;
  /** Live thinking text of the running step's agent ('' when none). */
  thinking: string;
  /** The generate step is running this scene's timeline orchestration. */
  orchestrating: boolean;
}

/** What the composer creates: an AI-generated scene, or recordings placed as sound sources. */
export type ComposerMode = 'scene' | 'source';

/** An anechoic recording offered as a sound source (`GET /api/anechoic-sounds`). */
export interface AnechoicSound {
  id: string;
  label: string;
  duration_s: number;
  licence: string;
  credit: string;
}

/** A sound picked in the composer's single source mode: a built-in recording or the user's own file. */
export type SourceSoundChoice =
  | { kind: 'sample'; id: string; sample: AnechoicSound }
  | { kind: 'file'; id: string; file: File };

/** One sound scene (a usage card with its sound children) shown as a bubble. */
export interface SoundScene {
  usageIndex: number;
  /** Stable id (`AnalysisBaseConfig.scene_id`); empty until assigned. */
  sceneId: string;
  contextIndex: number | null;
  title: string;
  /** Untrimmed title (the full prompt when the scene was created from one). */
  fullTitle: string;
  isScenario: boolean;
  soundCount: number;
  generatedCount: number;
}
