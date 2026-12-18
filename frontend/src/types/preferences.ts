/**
 * Per-user preferences (Advanced Settings panel).
 *
 * Mirrored on the backend by `UserPreferences` in `models/schemas.py`. The API
 * speaks snake_case; this domain type is camelCase and `services/api.ts` maps
 * between the two. Every field is optional so a patch may be partial.
 */

interface ListenerOrientation {
  x: number;
  y: number;
  z: number;
}

export interface UserPreferences {
  // Display
  colorTheme?: string;
  showAxesHelper?: boolean;
  showLabelSprites?: boolean;
  showHoveringHighlight?: boolean;
  showSoundSpheres?: boolean;
  showPlayingHighlight?: boolean;
  showSceneListeners?: boolean;
  showGroundGrid?: boolean;
  showGroundGridLabels?: boolean;
  groundGridSpacing?: number;
  groundGridColor?: string;
  // Acoustic
  globalSoundSpeed?: number;
  // Models
  llmModel?: string;
  ttsModel?: string;
  ttsLanguage?: string;
  audioModel?: string;
  /** Model keys ('audioModel' | 'llmModel' | 'ttsModel') the user picked by hand.
   *  Models not listed follow the frontend constants.ts defaults. */
  customModels?: string[];
  diffusionSteps?: number;
  negativePrompt?: string;
  applyDenoising?: boolean;
  trimSilence?: boolean;
  applyNoiseReduction?: boolean;
  // Audio rendering
  listenerOrientation?: ListenerOrientation;
  outputDeviceId?: string;
  globalBaseDbfs?: number;
  showSpectrograms?: boolean;
  // History
  enableAutoSave?: boolean;
  // One-time UI hints already shown to this user (hooks/useOneTimeHint.ts)
  seenHints?: string[];
}
