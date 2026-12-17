/**
 * Per-user preferences sync (Advanced Settings).
 *
 * The existing stores remain the runtime source of truth for their fields;
 * this module is a durable, per-user sync layer on top of them:
 *
 *   load:    GET /api/me/preferences  → applyPreferences() fans values into
 *            uiStore / audioControlsStore / soundscapeStore.
 *   change:  subscribing to those stores → debounced PUT of the aggregate.
 *
 * Hydration is gated: the subscription is installed before the first apply, but
 * `_hydrated` stays false until the initial GET has been applied, so hydrating
 * never triggers a save (see global.mdc § Debugging Discipline #5).
 *
 * API tokens are intentionally NOT part of this layer.
 */

import type { UserPreferences } from '@/types';
import type { ColorThemePreference } from '@/utils/color-theme';
import { apiService } from '@/services/api';
import { isGuestActive } from '@/store/guestStore';
import { useUIStore, useAudioControlsStore, useSoundscapeStore, runAsLoad } from '@/store';
import {
  DEFAULT_ACCENT_COLOR_HEX,
  LEGACY_GROUND_GRID_COLOR_HEX,
  DEFAULT_AUDIO_MODEL,
  DEFAULT_LLM_MODEL,
  DEFAULT_TTS_MODEL,
  USER_PREFERENCES_SAVE_DEBOUNCE_MS,
} from '@/utils/constants';

/** Model preferences that follow the constants.ts defaults until the user picks one. */
export type ModelPreferenceKey = 'audioModel' | 'llmModel' | 'ttsModel';
const MODEL_PREFERENCE_KEYS: readonly ModelPreferenceKey[] = ['audioModel', 'llmModel', 'ttsModel'];
const MODEL_DEFAULTS: Record<ModelPreferenceKey, string> = {
  audioModel: DEFAULT_AUDIO_MODEL,
  llmModel: DEFAULT_LLM_MODEL,
  ttsModel: DEFAULT_TTS_MODEL,
};
const isModelPreferenceKey = (k: string): k is ModelPreferenceKey =>
  (MODEL_PREFERENCE_KEYS as readonly string[]).includes(k);

let _saveTimer: ReturnType<typeof setTimeout> | null = null;
let _subscribed = false;
let _hydrated = false;
/** True while applying server values — suppresses the resulting store events. */
let _applying = false;
let _lastSignature = '';
/** Last preferences received from the server, kept so we can re-apply them
 *  after a soundscape load overwrites the generation settings (user prefs win). */
let _lastLoaded: UserPreferences = {};
/** Models the user picked by hand (Advanced Settings or the scene composer).
 *  Only these are persisted; every other model follows its constants.ts default,
 *  so a first connection — or a model never touched — gets the current default. */
const _customModels = new Set<ModelPreferenceKey>();

/** Set a model the user picked by hand (Advanced Settings, scene composer) and
 *  mark it as chosen so it is persisted instead of following the default. */
export function chooseModel(key: ModelPreferenceKey, value: string): void {
  _customModels.add(key);
  const sc = useSoundscapeStore.getState();
  if (key === 'audioModel') sc.setAudioModel(value);
  else if (key === 'llmModel') sc.setLlmModel(value);
  else sc.setTtsModel(value);
}

/** Forget the hand-picked models (Reset to defaults): they follow constants.ts again. */
export function clearChosenModels(): void {
  _customModels.clear();
}

/** Read the current preference-relevant values from every owning store. */
function collectPreferences(): UserPreferences {
  const ui = useUIStore.getState();
  const audio = useAudioControlsStore.getState();
  const sc = useSoundscapeStore.getState();
  return {
    colorTheme: ui.colorTheme,
    showAxesHelper: ui.showAxesHelper,
    showLabelSprites: ui.showLabelSprites,
    showHoveringHighlight: ui.showHoveringHighlight,
    showSoundSpheres: ui.showSoundSpheres,
    showPlayingHighlight: ui.showPlayingHighlight,
    showSceneListeners: ui.showSceneListeners,
    showGroundGrid: ui.showGroundGrid,
    showGroundGridLabels: ui.showGroundGridLabels,
    groundGridSpacing: ui.groundGridSpacing,
    groundGridColor: ui.groundGridColor,
    globalSoundSpeed: ui.globalSoundSpeed,
    listenerOrientation: { ...ui.listenerOrientation },
    showSpectrograms: ui.showSpectrograms,
    enableAutoSave: ui.enableAutoSave,
    seenHints: [...ui.seenHints],
    normalizeImpulseResponses: audio.normalizeImpulseResponses,
    outputDeviceId: audio.outputDeviceId,
    globalBaseDbfs: audio.globalBaseDbfs,
    ttsLanguage: audio.ttsLanguage,
    diffusionSteps: sc.globalSteps,
    negativePrompt: sc.globalNegativePrompt,
    applyDenoising: sc.applyDenoising,
    trimSilence: sc.trimSilence,
    applyNoiseReduction: sc.applyNoiseReduction,
    ...(_customModels.has('audioModel') && { audioModel: sc.audioModel }),
    ...(_customModels.has('llmModel') && { llmModel: sc.llmModel }),
    ...(_customModels.has('ttsModel') && { ttsModel: sc.ttsModel }),
    customModels: [..._customModels],
  };
}

/** Fan a (possibly partial) preferences object into the owning stores. */
function applyPreferences(prefs: UserPreferences): void {
  const ui = useUIStore.getState();
  const audio = useAudioControlsStore.getState();
  const sc = useSoundscapeStore.getState();

  if (prefs.colorTheme !== undefined) ui.setColorTheme(prefs.colorTheme as ColorThemePreference);
  if (prefs.showAxesHelper !== undefined) ui.setShowAxesHelper(prefs.showAxesHelper);
  if (prefs.showLabelSprites !== undefined) ui.setShowLabelSprites(prefs.showLabelSprites);
  if (prefs.showHoveringHighlight !== undefined) ui.setShowHoveringHighlight(prefs.showHoveringHighlight);
  if (prefs.showSoundSpheres !== undefined) ui.setShowSoundSpheres(prefs.showSoundSpheres);
  if (prefs.showPlayingHighlight !== undefined) ui.setShowPlayingHighlight(prefs.showPlayingHighlight);
  if (prefs.showSceneListeners !== undefined) ui.setShowSceneListeners(prefs.showSceneListeners);
  if (prefs.showGroundGrid !== undefined) ui.setShowGroundGrid(prefs.showGroundGrid);
  if (prefs.showGroundGridLabels !== undefined) ui.setShowGroundGridLabels(prefs.showGroundGridLabels);
  if (prefs.groundGridSpacing !== undefined) ui.setGroundGridSpacing(prefs.groundGridSpacing);
  if (prefs.groundGridColor !== undefined) {
    // Legacy defaults must not resurrect the grey grid for profiles whose
    // durable preference predates the primary-blue default (`#888888` was the
    // original default; `''` followed `--color-primary`). Normalize both.
    const color = prefs.groundGridColor;
    ui.setGroundGridColor(color === '' || color === LEGACY_GROUND_GRID_COLOR_HEX ? DEFAULT_ACCENT_COLOR_HEX : color);
  }
  if (prefs.globalSoundSpeed !== undefined) ui.setGlobalSoundSpeed(prefs.globalSoundSpeed);
  if (prefs.listenerOrientation !== undefined) ui.setListenerOrientation(prefs.listenerOrientation);
  if (prefs.showSpectrograms !== undefined) ui.setShowSpectrograms(prefs.showSpectrograms);
  if (prefs.enableAutoSave !== undefined) ui.setEnableAutoSave(prefs.enableAutoSave);
  if (prefs.seenHints !== undefined) ui.setSeenHints(prefs.seenHints);

  if (prefs.normalizeImpulseResponses !== undefined) {
    audio.setNormalizeImpulseResponses(prefs.normalizeImpulseResponses);
  }
  if (prefs.outputDeviceId !== undefined) audio.setOutputDeviceId(prefs.outputDeviceId);
  if (prefs.globalBaseDbfs !== undefined) audio.setGlobalBaseDbfs(prefs.globalBaseDbfs);
  if (prefs.ttsLanguage !== undefined) audio.setTtsLanguage(prefs.ttsLanguage);

  if (prefs.diffusionSteps !== undefined) sc.handleGlobalStepsChange(prefs.diffusionSteps);
  if (prefs.negativePrompt !== undefined) sc.setGlobalNegativePrompt(prefs.negativePrompt);
  if (prefs.applyDenoising !== undefined) sc.setApplyDenoising(prefs.applyDenoising);
  if (prefs.trimSilence !== undefined) sc.setTrimSilence(prefs.trimSilence);
  if (prefs.applyNoiseReduction !== undefined) sc.setApplyNoiseReduction(prefs.applyNoiseReduction);
  // Models: a hand-picked one is restored, any other takes its constants.ts default
  // (a stored value without the customModels marker predates it and is ignored).
  _customModels.clear();
  for (const key of prefs.customModels ?? []) {
    if (isModelPreferenceKey(key) && prefs[key] !== undefined) _customModels.add(key);
  }
  const model = (key: ModelPreferenceKey) =>
    (_customModels.has(key) ? prefs[key] : undefined) ?? MODEL_DEFAULTS[key];
  sc.setAudioModel(model('audioModel'));
  sc.setLlmModel(model('llmModel'));
  sc.setTtsModel(model('ttsModel'));
}

/** Apply prefs without emitting save events, then resync the signature. */
function applyWithoutSaving(prefs: UserPreferences): void {
  _applying = true;
  try {
    // Loading preferences is not an edit: no undo step, and history is
    // re-based so undo never reverts the user's loaded settings.
    runAsLoad(() => applyPreferences(prefs));
  } finally {
    _applying = false;
    _lastSignature = JSON.stringify(collectPreferences());
  }
}

function scheduleSave(): void {
  if (!_hydrated || _applying) return;
  const snapshot = collectPreferences();
  // Track the latest desired values so a later soundscape load re-applies the
  // user's current edits (not just the first server load).
  _lastLoaded = snapshot;
  const signature = JSON.stringify(snapshot);
  if (signature === _lastSignature) return;
  if (_saveTimer) clearTimeout(_saveTimer);
  _saveTimer = setTimeout(() => {
    _saveTimer = null;
    const toSave = collectPreferences();
    _lastSignature = JSON.stringify(toSave);
    _lastLoaded = toSave;
    apiService.updateUserPreferences(toSave).catch((err) => {
      console.warn('[prefs] save failed:', err);
    });
  }, USER_PREFERENCES_SAVE_DEBOUNCE_MS);
}

function ensureSubscribed(): void {
  if (_subscribed) return;
  _subscribed = true;
  useUIStore.subscribe(scheduleSave);
  useAudioControlsStore.subscribe(scheduleSave);
  useSoundscapeStore.subscribe(scheduleSave);
}

/** Re-apply the last server-loaded preferences (after a soundscape load wins
 *  over the same generation fields). No-op before the first load. */
export function reapplyUserPreferences(): void {
  if (!_hydrated) return;
  applyWithoutSaving(_lastLoaded);
}

/** Fetch and apply the current user's preferences. Idempotent per session. */
export async function loadUserPreferences(): Promise<void> {
  // A signed-out visitor has no preferences, and nothing of theirs is saved: no read, no subscription, no PUT.
  if (isGuestActive()) return;
  ensureSubscribed();
  try {
    const prefs = await apiService.getUserPreferences();
    _lastLoaded = prefs;
    applyWithoutSaving(prefs);
  } catch (err) {
    console.warn('[prefs] load failed:', err);
  } finally {
    _lastSignature = JSON.stringify(collectPreferences());
    _hydrated = true;
  }
}
