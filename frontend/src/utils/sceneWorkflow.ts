/**
 * Scene workflow helpers — stateless, shared by sceneWorkflowStore, the
 * Simple-mode hooks, and the bubble components.
 */

import type { AnalysisConfig, SoundGenerationConfig, SoundEvent } from '@/types';
import type { AnalysisZone, ScenarioConfig } from '@/types/analysis';
import type { ReceiverData } from '@/types/receiver';
import type { SceneCardScope } from '@/types/sceneGroup';
import type { SceneRun, SceneWorkflowStep } from '@/types/sceneWorkflow';
import type { SettingsRow } from '@/components/ui/SettingsSummary';
import { CARD_TYPE_LABELS } from '@/types/card';
import {
  AUDIO_MODEL_NAMES,
  DEFAULT_LLM_MODEL,
  likelinessToSurprise,
  LLM_MODEL_NAMES,
  SCENARIO_SURPRISE,
  SCENE_ZONES,
  SIMPLE_MODE,
} from '@/utils/constants';
import { formatScenarioPeople, isScenarioSpeechSkipped } from '@/utils/scenarioSpeech';
import { cardScopeLabel } from '@/utils/sceneScope';
import { allZoneScenariosReady, isZonedScenario } from '@/utils/sceneZones';

export const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;

/** Speech-line TTS sounds encode their card index as `prompt_index = cardIndex * 10000 + line`. */
const SPEECH_LINE_INDEX_FACTOR = 10000;

/**
 * Whether the sound card at `index` has at least one generated event.
 * Identity is matched by `config_id`; `prompt_index` is the legacy fallback
 * (mirrors `isSoundGenerated` in SoundGenerationSection).
 */
export function isSoundConfigGenerated(
  soundConfigs: SoundGenerationConfig[],
  generatedSounds: SoundEvent[],
  index: number,
): boolean {
  const configId = soundConfigs[index]?.config_id;
  return generatedSounds.some((s) => {
    if (configId && s.config_id) return s.config_id === configId;
    const pi = s.prompt_index;
    if (pi === index) return true;
    return pi != null && pi >= SPEECH_LINE_INDEX_FACTOR && Math.floor(pi / SPEECH_LINE_INDEX_FACTOR) === index;
  });
}

/** Indices of the sound cards parented to a usage (scene) card. */
export function getSceneSoundIndices(soundConfigs: SoundGenerationConfig[], usageIndex: number): number[] {
  const out: number[] = [];
  soundConfigs.forEach((c, i) => {
    if (c.parentUsageOriginalIndex === usageIndex) out.push(i);
  });
  return out;
}

/**
 * Step a scene is visibly working on when this tab holds no run for it — its
 * pipeline runs in another tab or device, or before a refresh, and only its
 * cards' job state was reattached.
 * Returns null when none of the scene's cards is busy.
 */
export function deriveObservedSceneStep(args: {
  scenario: AnalysisConfig | undefined;
  soundIndices: number[];
  activeGenerationCardIndices: number[];
  orchestrating: boolean;
  scenarioAnalyzing: boolean;
  contextAnalyzing: boolean;
}): SceneWorkflowStep | null {
  const { scenario, soundIndices, activeGenerationCardIndices, orchestrating, scenarioAnalyzing, contextAnalyzing } = args;
  if (orchestrating || soundIndices.some((i) => activeGenerationCardIndices.includes(i))) return 'generate';
  if (scenarioAnalyzing) {
    if (scenario?.type !== 'scenario') return 'scenario';
    // A split scene writes its zone scenarios in parallel: the foley step starts once every zone has one.
    const scenarioReady = isZonedScenario(scenario) ? allZoneScenariosReady(scenario) : !!scenario.scenarioId;
    return scenarioReady ? 'foley' : 'scenario';
  }
  if (contextAnalyzing) return 'analyze';
  return null;
}

/**
 * Whether the zones step pauses the scene for the user's choice: only for a member, when the analysis found 2+ zones,
 * the scene covers the whole model (an explicit area or picked objects win), nothing was decided yet, and the scene
 * has no scenario and no sound card yet (one made before zones existed, or by hand, is never split afterwards).
 */
export function shouldAskZones(args: {
  zones: AnalysisZone[] | undefined;
  scope: SceneCardScope | undefined;
  zonesDecision: ScenarioConfig['zonesDecision'];
  hasZoneGroups: boolean;
  /** The card has a (possibly partial) single-scene scenario. */
  hasScenario: boolean;
  /** The scene has sound cards. */
  hasSounds: boolean;
  isMember: boolean;
}): boolean {
  const { zones, scope, zonesDecision, hasZoneGroups, hasScenario, hasSounds, isMember } = args;
  if (!isMember || zonesDecision !== undefined || hasZoneGroups || hasScenario || hasSounds) return false;
  if ((zones?.length ?? 0) < SCENE_ZONES.MIN_ZONES) return false;
  return !scope || (scope.objectIds.length === 0 && scope.area === null);
}

/** A run that still owns its scene: working, or paused on the zones decision. */
export function isSceneRunActive(run: Pick<SceneRun, 'status'> | undefined): boolean {
  return run?.status === 'running' || run?.status === 'awaiting';
}

/** Label of a pipeline step (the zones step's lives with the zone constants). */
export function sceneStepLabel(step: SceneWorkflowStep): string {
  return step === 'zones' ? SCENE_ZONES.STEP_LABEL : SIMPLE_MODE.STEP_LABELS[step];
}

/** Weight of a pipeline step in the progress ring. */
export function sceneStepWeight(step: SceneWorkflowStep): number {
  return step === 'zones' ? SCENE_ZONES.STEP_WEIGHT : SIMPLE_MODE.STEP_WEIGHTS[step];
}

/** True when a model-analysis context card holds a finished analysis the scenario agents can reuse. */
export function hasModelAnalysisResult(config: AnalysisConfig | undefined): boolean {
  return config?.type === 'model-analysis' && !!config.analysisResult?.analysisId;
}

/** Index of the newest model-analysis card with a finished analysis (the space new scenes reuse), or -1. */
export function latestAnalyzedContextIndex(configs: AnalysisConfig[]): number {
  for (let i = configs.length - 1; i >= 0; i--) {
    if (hasModelAnalysisResult(configs[i])) return i;
  }
  return -1;
}

/** Space title found by a model analysis (the space typology), '' when none. */
export function analyzedSpaceTitle(config: AnalysisConfig | undefined): string {
  return config?.type === 'model-analysis' ? (config.analysisResult?.spaceTitle ?? '').trim() : '';
}

/** Model-analysis context for a re-analysis: the typology the user wrote, then the scene prompt. */
export function reanalysisContext(prompt: string, spaceTypology: string): string {
  const typology = spaceTypology.trim();
  const parts = [typology ? `${SIMPLE_MODE.SPACE_TYPOLOGY_CONTEXT_PREFIX}${typology}.` : '', prompt.trim()];
  return parts.filter(Boolean).join(' ');
}

/**
 * What the composer sends for the space typology: a typology the user wrote (different from the analyzed title) or
 * a forced re-analysis ("Re-analyze on send", typology removed). A forced one sends no typology, so the LLM infers it.
 */
export function composerReanalysis(args: {
  canReanalyze: boolean;
  typed: string;
  analyzedTitle: string;
  forceReanalyze: boolean;
}): { reanalyze: boolean; spaceTypology: string } {
  const typed = args.typed.trim();
  const typologyChanged = args.canReanalyze && typed !== '' && typed !== args.analyzedTitle;
  return {
    reanalyze: typologyChanged || (args.canReanalyze && args.forceReanalyze),
    spaceTypology: typologyChanged ? typed : '',
  };
}

/** Short provisional scene title from the user's prompt (the scenarist later renames the card). */
export function deriveSceneTitle(prompt: string): string {
  const clean = prompt.trim().replace(/\s+/g, ' ');
  if (clean.length <= SIMPLE_MODE.TITLE_MAX_CHARS) return clean;
  return `${clean.slice(0, SIMPLE_MODE.TITLE_MAX_CHARS - 1).trimEnd()}…`;
}

/**
 * Display title of a scene (usage) card: the user's name, then (scenario cards) what the scene has: a split scene's
 * analysed space title then its first zone scenario's title, a single scene's scenario title then the space title,
 * then the prompt's first words; the generic card-type label only when none exists.
 * `spaceTitle` is the analysed space title of the scene's context card ('' when unknown).
 */
export function getSceneTitle(config: AnalysisConfig | undefined, fallback: string, spaceTitle = ''): string {
  if (!config) return fallback;
  if (config.display_name) return config.display_name;
  if (config.type === 'scenario') {
    const own = config.scenarioResult?.scenarios?.[0]?.title;
    const firstZone = config.zoneRuns?.find((r) => r.scenarioResult?.scenarios?.[0]?.title)?.scenarioResult?.scenarios?.[0]?.title;
    const space = spaceTitle.trim();
    const prompt = deriveSceneTitle(config.userContext ?? '');
    const candidates = isZonedScenario(config) ? [space, firstZone, own, prompt] : [own, space, prompt];
    const title = candidates.find((t) => !!t);
    if (title) return title;
  }
  return CARD_TYPE_LABELS[config.type] || fallback;
}

/**
 * Untrimmed scene title: the full prompt while the card still carries the
 * provisional title derived from it, otherwise the regular display title.
 */
export function getSceneFullTitle(config: AnalysisConfig | undefined, fallback: string, spaceTitle = ''): string {
  const title = getSceneTitle(config, fallback, spaceTitle);
  if (config?.type !== 'scenario' || !config.userContext) return title;
  const prompt = config.userContext.trim().replace(/\s+/g, ' ');
  return config.display_name === deriveSceneTitle(prompt) ? prompt : title;
}

/** Scene length for chips and summaries ("30s", "2 min"). */
export function formatSceneDuration(ms: number): string {
  const sec = Math.round(ms / MS_PER_SECOND);
  return sec < SECONDS_PER_MINUTE ? `${sec}s` : `${Math.round(sec / SECONDS_PER_MINUTE)} min`;
}

/**
 * Read-only "Scene settings" rows for a scenario scene. Card fields always
 * apply; composer-only options (audio model, image, re-analysis) are
 * shown when the scene's run is known. `appSpeechLanguage` is the app-wide TTS
 * language used when the composer left the language empty.
 */
export function getSceneSettingsRows(
  sc: ScenarioConfig,
  run: SceneRun | undefined,
  appSpeechLanguage: string,
  receivers: ReceiverData[],
): SettingsRow[] {
  const rows: SettingsRow[] = [];
  const prompt = sc.userContext?.trim();
  const fromImage = !!run?.options.image || !!sc.referenceImages?.length || !!sc.referenceImageFilename;
  rows.push(prompt
    ? { label: 'Prompt', value: prompt, expandable: true }
    : { label: 'Prompt', value: fromImage ? 'None — from the image' : 'None — from the model analysis' });
  // "Where": omitted for the whole model.
  const where = cardScopeLabel(sc.sceneScope);
  if (where) rows.push({ label: 'Where', value: where });
  if (sc.timelineDurationMs) rows.push({ label: 'Duration', value: formatSceneDuration(sc.timelineDurationMs) });
  const speech = !isScenarioSpeechSkipped(sc);
  rows.push({ label: 'Speech', value: speech ? 'Yes' : 'No' });
  if (speech) {
    const language = run?.options.speechLanguage || appSpeechLanguage;
    if (language) rows.push({ label: 'Speech language', value: language });
  }
  rows.push({ label: 'People', value: formatScenarioPeople(sc) });
  rows.push({ label: SCENARIO_SURPRISE.LABEL, value: `${likelinessToSurprise(sc.likeliness)}/${SIMPLE_MODE.SCENARIO_LIKELINESS_MAX}` });
  const llm = sc.llmModel ?? DEFAULT_LLM_MODEL;
  rows.push({ label: 'LLM', value: LLM_MODEL_NAMES[llm] ?? llm });
  if (run) {
    const { audioModel, reanalyze, spaceTypology } = run.options;
    rows.push({ label: 'Text-to-audio', value: AUDIO_MODEL_NAMES[audioModel] ?? audioModel });
    if (reanalyze) rows.push({ label: SIMPLE_MODE.SPACE_TYPOLOGY_LABEL, value: spaceTypology || 'Re-analysed' });
  }
  // The image stays on the card once the run is over, so the preview outlives the run.
  const imageSrc = run?.options.image?.dataUrl ?? sc.referenceImages?.[0] ?? sc.referenceImageUrl;
  if (imageSrc) {
    const name = run?.options.image?.name ?? sc.referenceImageName ?? 'Reference image';
    rows.push({ label: 'Reference image', value: name, imageSrc });
  }
  const viewpoint = sc.viewpointListenerId ? receivers.find((r) => r.id === sc.viewpointListenerId) : undefined;
  if (viewpoint) rows.push({ label: 'Point of view', value: viewpoint.name });
  return rows;
}

/** Expert-sidebar wizard step that shows a given pipeline step's card. */
export function workflowStepToWizardStep(step: SceneWorkflowStep | null): 0 | 1 | 2 {
  if (step === 'analyze') return 0;
  if (step === 'generate') return 2;
  return 1;
}

export const SCENE_WORKFLOW_STEPS: SceneWorkflowStep[] = ['analyze', 'zones', 'scenario', 'foley', 'generate'];
