'use client';

/** Scene prompt box with editable option chips, image attachments and send, used to create or edit a Simple-mode scene. */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AreaDrawingBanner } from '@/components/ui/AreaDrawingBanner';
import { EditableCycleChip } from '@/components/ui/EditableCycleChip';
import { EditableTextChip } from '@/components/ui/EditableTextChip';
import { HoverTip } from '@/components/ui/HoverTip';
import { NestedMenu } from '@/components/ui/NestedMenu';
import { ObjectPickerBar } from '@/components/ui/ObjectPickerBar';
import { TtsLanguageStatus } from '@/components/ui/TtsLanguageStatus';
import { StabilityNotice } from '@/components/ui/StabilityNotice';
import { GenerationCredits } from '@/components/plan/GenerationCredits';
import { useTtsLanguageResolver } from '@/hooks/useTtsLanguageResolver';
import { usePlan } from '@/hooks/usePlan';
import { useElevenLabsAvailable } from '@/hooks/useElevenLabsAvailable';
import { modelForPlan, sceneStartBlock, sceneStartBlockText } from '@/lib/plan/planAccess';
import {
  defaultSceneOptions,
  useAnalysisStore,
  useAudioControlsStore,
  useHasOpenModel,
  useReceiversStore,
  useSoundscapeStore,
} from '@/store';
import { applyDraftOptions, draftOf, saveGuestDraft, takeGuestDraft } from '@/lib/auth/guestDraft';
import { requireAccount } from '@/lib/auth/requireAccount';
import { useGuestStore } from '@/store/guestStore';
import type { SceneScope, SceneWorkflowOptions } from '@/types/sceneWorkflow';
import { AUDIO_MODEL_SA3, SCENARIO_TIMELINE, SCENE_LIVELINESS_OPTIONS, SIMPLE_MODE } from '@/utils/constants';
import { isModEnter } from '@/lib/shortcuts/keyboard-utils';
import {
  analyzedSpaceTitle,
  composerReanalysis,
  formatSceneDuration,
  latestAnalyzedContextIndex,
  MS_PER_SECOND,
} from '@/utils/sceneWorkflow';
import { buildComposerMenuItems } from './composer/composerMenuItems';
import { ImageContextChip } from './composer/ImageContextChip';
import { TypologyChip } from './composer/TypologyChip';
import { useComposerImage } from './composer/useComposerImage';
import { useComposerScope } from './composer/useComposerScope';
import { WhereChip } from './composer/WhereChip';

const DURATION_OPTIONS_S = SIMPLE_MODE.DURATION_OPTIONS_MS.map((ms) => ms / MS_PER_SECOND);
const formatDuration = (s: number) => formatSceneDuration(s * MS_PER_SECOND);

export interface ScenePromptComposerProps {
  onSubmit: (prompt: string, options: SceneWorkflowOptions) => void;
  onClose: () => void;
  /** Audio files dropped on the composer (they become sound sources); without it audio drops are ignored. */
  onAudioFiles?: (files: File[]) => void;
}

/**
 * ScenePromptComposer Component
 *
 * Minimal AI-prompt box for a new sound scene: free-text description, the three
 * everyday options as chips (speech, speech language, duration — click cycles,
 * double-click types an exact value), and a "+" that opens a multi-level menu for
 * the rest (text-to-audio model, LLM, scenario "Surprise me", foley sound detail,
 * reference image). The number of people is not asked: the scenarist infers it
 * from the prompt ("2 people and 3 children", "no voices"…). A reference image can
 * also be dropped or pasted on the composer; it grounds the scenario, and its chip links it to the listener it was
 * taken from. With a model open, a "Where" chip limits the scene to picked objects or a drawn area. A second row
 * of context chips (space typology, image) shows an × on hover: the typology chip shows the analyzed space title,
 * writing another one (double-click) or removing it re-runs the model analysis for this scene. Enter sends,
 * Shift+Enter adds a new line, Escape closes. The prompt may be left empty with a model loaded or an image
 * attached — the scenario is then imagined from the model analysis / the image.
 *
 * Usage:
 * ```tsx
 * <ScenePromptComposer onSubmit={startScene} onClose={close} />
 * ```
 */
export function ScenePromptComposer({ onSubmit, onClose, onAudioFiles }: ScenePromptComposerProps) {
  const hasModel = useHasOpenModel();
  // Empty speechLanguage = keep the app-wide TTS language (English by default).
  const appSpeechLanguage = useAudioControlsStore((s) => s.ttsLanguage);
  // Checks a committed speech language against the voice library / custom voices.
  const languageResolver = useTtsLanguageResolver();
  // Models are the Advanced Settings ones, read live: the Home composer can mount
  // before the user preferences load, so a snapshot at mount would go stale.
  // Picking one here changes (and persists) the Advanced Settings model.
  // A free account uses the default models whatever is chosen; it sees which, locked.
  const access = usePlan();
  const audioModel = modelForPlan(access, 'audioModel', useSoundscapeStore((s) => s.audioModel));
  const llmModel = modelForPlan(access, 'llmModel', useSoundscapeStore((s) => s.llmModel));
  const elevenLabsAvailable = useElevenLabsAvailable();
  // A free account with no generation left, or one running, cannot start another.
  const startBlock = sceneStartBlock(access);
  const startBlockText = sceneStartBlockText(startBlock);
  // Writing another space typology re-runs the model analysis, a members' feature (model analysis).
  const canReanalyze = hasModel && access.canImport;
  // Space typology = title of the analysis new scenes reuse (the newest one).
  const analyzedTitle = useAnalysisStore((s) => analyzedSpaceTitle(s.analysisConfigs[latestAnalyzedContextIndex(s.analysisConfigs)]));

  // After sign-up the prompt typed as a guest is still here; only the send needs the account.
  const isGuest = useGuestStore((s) => s.isGuest);
  const [prompt, setPrompt] = useState('');
  const [options, setOptions] = useState<SceneWorkflowOptions>(() => defaultSceneOptions());
  // The typology chip's × : the analysis is redone on send, without a typology (the LLM infers it).
  const [forceReanalyze, setForceReanalyze] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  // What the visitor typed before signing up comes back once per page load: the first composer to mount takes it (in
  // an effect, so strict mode's second pass and a second composer of the same commit find it gone). Declared before the
  // save below, which would otherwise overwrite it with the empty box.
  useEffect(() => {
    const draft = takeGuestDraft();
    if (!draft) return;
    setPrompt(draft.prompt);
    setOptions((current) => applyDraftOptions(current, draft));
  }, []);
  // A guest's text survives the trip through sign-up.
  useEffect(() => {
    if (isGuest) saveGuestDraft(window.sessionStorage, draftOf(prompt, options));
  }, [isGuest, prompt, options]);

  const patch = (p: Partial<SceneWorkflowOptions>) => setOptions((o) => ({ ...o, ...p }));
  const setScope = useCallback((scope: SceneScope) => setOptions((o) => ({ ...o, scope })), []);
  const scopeControls = useComposerScope(options.scope, setScope);
  const clearScope = scopeControls.clear;
  // A scope needs a model: closing it leaves the whole (empty) scene.
  useEffect(() => {
    if (!hasModel) clearScope();
  }, [hasModel, clearScope]);

  const image = useComposerImage({
    onImage: (img) => patch({ image: img }),
    onAudioFiles,
    onAttached: () => inputRef.current?.focus(),
  });

  // With a model loaded or an image attached, the scenario can be built without text.
  const canSend = (prompt.trim().length > 0 || hasModel || !!options.image) && startBlock === null;
  // Speech on = allowed; the scenarist still decides whether anyone talks.
  const speechOn = options.includeSpeech;
  // Atmosphere chip: click cycles calm → normal → lively.
  const livelinessIdx = Math.max(0, SCENE_LIVELINESS_OPTIONS.findIndex((o) => o.value === options.liveliness));
  const livelinessOption = SCENE_LIVELINESS_OPTIONS[livelinessIdx];
  const nextLivelinessOption = SCENE_LIVELINESS_OPTIONS[(livelinessIdx + 1) % SCENE_LIVELINESS_OPTIONS.length];
  const nextLiveliness = nextLivelinessOption.value;
  const nextLivelinessLabel = nextLivelinessOption.label;
  const speechLanguage = options.speechLanguage || appSpeechLanguage;
  // Typology chip: what the user wrote, else the analyzed title (nothing to show before a first analysis).
  const typologyShown = options.spaceTypology || analyzedTitle;
  // The chip shows the typology in effect; removed (or none yet), only the "+" menu row is left to write one.
  const showTypology = canReanalyze && !forceReanalyze && typologyShown !== '';
  const setTypology = (typology: string) => {
    patch({ spaceTypology: typology === analyzedTitle ? '' : typology });
    setForceReanalyze(false);
  };
  const removeTypology = () => {
    patch({ spaceTypology: '' });
    setForceReanalyze(true);
  };

  const submit = () => {
    if (!canSend) return;
    // The prompt stays in the box: a signed-out visitor is asked to sign up, and nothing is sent or cleared.
    if (!requireAccount()) return;
    const { reanalyze, spaceTypology } = composerReanalysis({
      canReanalyze,
      typed: options.spaceTypology,
      analyzedTitle,
      forceReanalyze,
    });
    // A listener deleted since the picture was linked to it counts as none.
    const listeners = useReceiversStore.getState().receivers;
    const viewpointListenerId = listeners.some((r) => r.id === options.image?.viewpointListenerId)
      ? options.image?.viewpointListenerId ?? null
      : null;
    onSubmit(prompt.trim(), {
      ...options,
      audioModel,
      llmModel,
      includeSpeech: speechOn,
      speechLanguage: options.speechLanguage.trim(),
      image: options.image ? { ...options.image, viewpointListenerId } : null,
      reanalyze,
      spaceTypology,
    });
    setPrompt('');
    // The new analysis takes the typology as its title: the field shows it from there.
    patch({ spaceTypology: '' });
    setForceReanalyze(false);
    // The scope belongs to the scene just sent: its area leaves the 3D view.
    scopeControls.clear();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Ctrl/Cmd+Enter submits even while an options menu is open (app-wide prompt shortcut).
    if (isModEnter(e)) {
      e.preventDefault();
      submit();
      return;
    }
    if (menu) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      scopeControls.clear();
      onClose();
    }
  };

  const setSpeechLanguage = (v: string) => {
    patch({ speechLanguage: v });
    void languageResolver.resolve(v || appSpeechLanguage);
  };

  const menuItems = buildComposerMenuItems({
    options,
    patch,
    access,
    audioModel,
    llmModel,
    elevenLabsAvailable,
    onAddImage: image.openFilePicker,
    typology: canReanalyze
      ? {
          value: forceReanalyze ? '' : typologyShown,
          reanalyzeOnSend: forceReanalyze,
          onCommit: (v) => (v.trim() ? setTypology(v.trim()) : removeTypology()),
        }
      : null,
  });

  return (
    <div
      className={`flex flex-col gap-2 ${image.dragOver ? 'bubble-composer--drop' : ''}`}
      {...image.dropProps}
    >
      <textarea
        ref={inputRef}
        className="bubble-composer__input"
        rows={3}
        maxLength={SIMPLE_MODE.COMPOSER_MAX_PROMPT}
        placeholder={hasModel
          ? 'A busy restaurant at 10 a.m., staff setting tables… or leave empty to imagine one from the model. Drop a picture to guide it.'
          : 'A quiet library on a rainy afternoon… or drop a picture of a place'}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={handleKeyDown}
        onPaste={image.handlePaste}
        aria-label="Describe the sound scene"
      />
      <input ref={image.fileRef} type="file" accept={SIMPLE_MODE.IMAGE_ACCEPT} className="hidden" onChange={image.handleFileInput} />
      <div className="flex items-center gap-1.5 flex-wrap">
        <HoverTip
          label={speechOn
            ? 'Voices and conversations when people in the scene would talk (write "no voices" to skip them)'
            : 'No voices in the scene'}
        >
          <button
            type="button"
            className={`bubble-chip ${speechOn ? 'bubble-chip--on' : ''}`}
            onClick={() => patch({ includeSpeech: !options.includeSpeech })}
            aria-pressed={speechOn}
          >
            {speechOn ? '+ Speech' : 'No speech'}
          </button>
        </HoverTip>
        <EditableTextChip
          value={speechLanguage}
          placeholder={SIMPLE_MODE.SPEECH_LANGUAGE_PLACEHOLDER}
          title="Language of the voices (any language or dialect)"
          disabled={!speechOn}
          onChange={setSpeechLanguage}
        />
        <EditableCycleChip
          value={options.durationMs / MS_PER_SECOND}
          options={DURATION_OPTIONS_S}
          min={SCENARIO_TIMELINE.MIN_SECONDS}
          max={SCENARIO_TIMELINE.MAX_SECONDS}
          format={formatDuration}
          unit="s"
          title="Length of the generated scene"
          onChange={(s) => patch({ durationMs: s * MS_PER_SECOND })}
        />
        <HoverTip label={`Atmosphere: ${livelinessOption.title}. Click for ${nextLivelinessLabel}.`}>
          <button
            type="button"
            className="bubble-chip"
            onClick={() => patch({ liveliness: nextLiveliness })}
          >
            {livelinessOption.label}
          </button>
        </HoverTip>
        {hasModel && <WhereChip scope={options.scope} controls={scopeControls} />}
        {/* Context of the scene: each of these chips has an × on hover. */}
        {showTypology && (
          <TypologyChip
            value={typologyShown}
            onRename={setTypology}
            onRemove={removeTypology}
          />
        )}
        {options.image && (
          <ImageContextChip
            image={options.image}
            onViewpointChange={(listenerId) =>
              setOptions((o) => (o.image ? { ...o, image: { ...o.image, viewpointListenerId: listenerId } } : o))}
            onReplace={image.openFilePicker}
            onRemove={() => patch({ image: null })}
          />
        )}
        <HoverTip label="More options">
          <button
            type="button"
            className={`bubble-chip bubble-chip--icon ${menu ? 'bubble-chip--on' : ''}`}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setMenu((m) => (m ? null : { x: rect.left, y: rect.bottom + 4 }));
            }}
            aria-label="More options"
            data-nested-menu=""
            aria-haspopup="menu"
            aria-expanded={menu !== null}
          >
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 2v12M2 8h12" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" />
            </svg>
          </button>
        </HoverTip>
        <HoverTip
          label={startBlockText ?? (prompt.trim()
            ? 'Generate scene (Enter)'
            : options.image
              ? 'Generate a scene from the image (Enter)'
              : 'Generate a scene from the model (Enter)')}
        >
          <button
            type="button"
            className="bubble-send ml-auto"
            onClick={submit}
            disabled={!canSend}
            aria-label={startBlockText ? `Generate scene. ${startBlockText}` : 'Generate scene'}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </HoverTip>
      </div>
      <ObjectPickerBar
        isSelecting={scopeControls.picking}
        selectedCount={scopeControls.pickedCount}
        message="Select the objects the scene is about on the model (Shift+click for several), then validate."
        confirmLabel="Validate"
        cancelLabel="Cancel"
        onConfirm={scopeControls.confirmPick}
        onCancel={scopeControls.cancelPick}
      />
      {scopeControls.drawing && <AreaDrawingBanner onConfirm={scopeControls.confirmDraw} onCancel={scopeControls.cancelDraw} />}
      {speechOn && <TtsLanguageStatus resolver={languageResolver} />}
      <GenerationCredits />
      {audioModel === AUDIO_MODEL_SA3 && <StabilityNotice />}
      {menu && <NestedMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />}
    </div>
  );
}
