'use client';

/** Sidebar section of sound cards with configuration, generation, variants and mute or solo controls. */

import { useCanEdit } from '@/hooks/useCanEdit';
import { usePlan } from '@/hooks/usePlan';
import { requireAccount } from '@/lib/auth/requireAccount';
import { planLockText } from '@/lib/plan/planAccess';
import { scenarioIdOfSound } from '@/utils/generationScenario';
import { sceneReorchestrateIds } from '@/utils/sceneZones';
import { useMuteSolo } from '@/hooks/useMuteSolo';
import { useMemo, useCallback, useEffect, useState, useRef } from "react";
import type { SoundGenerationSectionProps } from "@/types/components";
import type { SoundGenerationConfig, SoundEvent, CardType, CardBaseConfig, AnalysisConfig } from "@/types";
import { CARD_TYPE_LABELS } from "@/types";
import type { CardTypeOption } from "@/components/ui/CardSection";
import type { CustomMenuItem } from "@/types/card";
import { CardSection } from "@/components/ui/CardSection";
import { Card } from "@/components/ui/Card";
import { GenerateButton } from "@/components/ui/GenerateButton";
import { ObjectPickerBar } from "@/components/ui/ObjectPickerBar";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SoundPreContent, SoundResultContent } from "./sound";
import { Badge } from "@/components/ui/Badge";
import { HoverTip, OptionalHoverTip } from "@/components/ui/HoverTip";
import { ToggleField } from "@/components/ui/ToggleField";
import type { VariantsBarProps } from "@/components/ui/VariantsBar";
import { createTtsSpeechLines } from "@/hooks/useTtsSpeechLines";
import { apiService } from "@/services/api";
import { useAnalysisStore, useAudioControlsStore, useSoundscapeStore, usePositionClipboardStore, useSpeckleStore, configValidationError, orchestrateInputsSignature, notifyError, useHasOpenModel } from "@/store";
import { buildSoundFilename, downloadSoundFile } from "@/utils/downloadSound";
import { useUIStore } from "@/store/uiStore";
import { useServiceVersions } from "@/hooks/useServiceVersions";
import { useSoundCardShortcutTargets, getPreGenPreviewKey } from "@/components/layout/sidebar/sound/useSoundCardShortcutTargets";
import { useSoundCardFocus } from "@/components/layout/sidebar/sound/useSoundCardFocus";
import { moveToGroupMenuItem, useSoundSectionGroups } from "@/components/layout/sidebar/sound/useSoundSectionGroups";
import { setPreferredPlaybackTarget } from "@/lib/shortcuts/shortcut-targets";
import {
  AUDIO_MODEL_AUDIOLDM2,
  AUDIO_MODEL_ELEVENLABS,
  AUDIO_MODEL_SA3,
  DEFAULT_AUDIO_MODEL,
  ELEVENLABS_SERVICE_VERSION,
  GOOGLE_SOUND_LIBRARY_SERVICE_VERSION,
  SOUND_CATEGORIES,
  normalizeSoundCategory,
  soundCategoryColor,
  soundCategoryTooltip,
  type SoundCategoryKey,
} from "@/utils/constants";
import { getGenerationSignature, getModifiedGenerationFields, isGenerationDirty } from '@/utils/generationSignature';
import { soundMatchesCard } from '@/utils/sound-card-match';
import { repeatedTitleSuffixes } from '@/utils/cardTitleSuffixes';
import { sceneSummaryLine } from '@/utils/sceneSummary';
import { analyzedSpaceTitle } from '@/utils/sceneWorkflow';
import { foldSimulationOffsetIntoPosition } from '@/utils/foldSimulationOffset';
import { isConfigGlobal } from '@/lib/audio/utils/global-source';
import { orderVariants, parseSoundCopyIndex } from '@/lib/audio/utils/variant-sound-id';

/**
 * SoundGenerationSection Component
 *
 * Manages multiple sound generation cards (text-to-audio, upload, catalog, sample-audio).
 * Each card can be configured and generates audio files.
 *
 * **Architecture:**
 * - Uses CardSection for expand/collapse and add button logic
 * - Uses Card component for each sound item
 * - Content components passed as beforeContent/afterContent props
 */

// ============================================================================
// Helpers
// ============================================================================


/** Get the source name from a generated sound event or config fallback */
function getSoundSourceName(sound: SoundEvent | undefined, config: SoundGenerationConfig): string {
  // Prefer the resolved display_name from the SoundEvent (set by backend or event-factory)
  if (sound?.display_name) return sound.display_name;
  // Fallback: derive from config
  if (sound?.prompt) return sound.prompt;
  return config.prompt || config.uploadedAudioInfo?.filename || '';
}

/** Card types that can act as a sound-section parent (usage card). */
const USAGE_TARGET_TYPES: CardType[] = ['scenario', 'text', 'freeform'];

/** Human label for a usage card used as a transfer destination. */
function getUsageTargetLabel(config: AnalysisConfig, fallback: string): string {
  if (config.display_name) return config.display_name;
  if (config.type === 'scenario') {
    const title = config.scenarioResult?.scenarios?.[0]?.title;
    if (title) return title;
  }
  return CARD_TYPE_LABELS[config.type] || fallback;
}

/** Human label for a context card (prefix of a destination row). */
function getContextLabel(config: AnalysisConfig | undefined, fallback: string): string {
  if (!config) return fallback;
  if (config.display_name) return config.display_name;
  if (config.type === 'model-analysis') {
    const title = config.analysisResult?.spaceTitle;
    if (title) return title;
  }
  if (config.type === 'audio' && config.audioFile?.name) return config.audioFile.name;
  return CARD_TYPE_LABELS[config.type] || fallback;
}

// Extend CardBaseConfig for sound configs
interface SoundCardConfig extends CardBaseConfig {
  type: CardType;
  originalConfig: SoundGenerationConfig;
  /** Original index of this config in the full soundConfigs array (used for correct store access when filtering) */
  originalIndex: number;
}

export function SoundGenerationSection({
  soundConfigs,
  isSoundGenerating,
  onAddConfig,
  onRemoveConfig,
  onUpdateConfig,
  onTypeChange,
  onGenerateSingle,
  onGenerateFiltered,
  onStopGeneration,
  generatedSounds,
  onUploadAudio,
  onClearUploadedAudio,
  onCatalogSoundSelect,
  onStartLinkingEntity,
  onCancelLinkingEntity,
  onFinishLinkingEntity,
  onSelectLinkedEntity,
  onClearLinkedEntities,
  isLinkingEntity = false,
  linkingConfigIndex = null,
  onDuplicateConfig,
  onRegenerateSingle,
  onDeleteVariant,
  audioModel = DEFAULT_AUDIO_MODEL,
  visibleParentUsageIndex,
  renderListHeader,
}: SoundGenerationSectionProps) {
  const serviceVersions = useServiceVersions();

  // ── UI store for sidebar→scene communication ──
  // null = Home/sandbox (no Speckle model) — used to skip scene auto-selection.
  const hasModel                     = useHasOpenModel();
  const setExpandedSoundCardIndex = useUIStore(s => s.setExpandedSoundCardIndex);
  const triggerZoomToSoundCard    = useUIStore(s => s.triggerZoomToSoundCard);
  const showSpectrograms          = useUIStore(s => s.showSpectrograms);
  const setShowSpectrograms       = useUIStore(s => s.setShowSpectrograms);
  // Pending multi-selection accumulated by the viewer SelectionExtension while linking.
  const linkingSelectedIds = useSpeckleStore((s) => s.selectedObjectIds);

  // Clear entity highlight in 3D scene when Sounds section unmounts (user navigates away)
  useEffect(() => {
    return () => {
      setExpandedSoundCardIndex(null);
    };
  }, [setExpandedSoundCardIndex]);

  // ── Sound generation progress from store ──
  const soundGenProgress          = useSoundscapeStore((s) => s.soundGenProgress);
  const soundGenProgressValue     = useSoundscapeStore((s) => s.soundGenProgressValue);
  const soundGenTargetIndices     = useSoundscapeStore((s) => s.soundGenTargetIndices);
  const soundGenCardProgress      = useSoundscapeStore((s) => s.soundGenCardProgress);
  const activeGenerationCardIndices = useSoundscapeStore((s) => s.activeGenerationCardIndices);
  const soundGenCardStatus        = useSoundscapeStore((s) => s.soundGenCardStatus);
  const handleReorderSoundConfigs   = useSoundscapeStore((s) => s.handleReorderSoundConfigs);
  const duplicateConfigAt           = useSoundscapeStore((s) => s.duplicateConfigAt);
  const updateSoundPosition         = useSoundscapeStore((s) => s.updateSoundPosition);
  const handleDetachSoundFromEntity = useSoundscapeStore((s) => s.handleDetachSoundFromEntity);
  const regeneratingIndices         = useSoundscapeStore((s) => s.regeneratingIndices);
  const regeneratingVariantIndices  = useSoundscapeStore((s) => s.regeneratingVariantIndices);
  const regenerateVariantInPlace    = useSoundscapeStore((s) => s.regenerateVariantInPlace);
  const handleRegenerateConfig      = useSoundscapeStore((s) => s.handleRegenerateConfig);
  const revertGenerationSettings    = useSoundscapeStore((s) => s.revertGenerationSettings);
  const applyVariantGenerationSettings = useSoundscapeStore((s) => s.applyVariantGenerationSettings);
  // Share view: no linking, loop analysis or other edits on sound cards.
  const canEdit = useCanEdit();
  const orchestrateSoundsEnabled    = useSoundscapeStore((s) => s.orchestrateSoundsEnabled);
  const setOrchestrateSoundsEnabled = useSoundscapeStore((s) => s.setOrchestrateSoundsEnabled);
  const reorchestrateTimeline       = useSoundscapeStore((s) => s.reorchestrateTimeline);
  const orchestrateBaselineSignature = useSoundscapeStore((s) => s.orchestrateBaselineSignature);
  const isReorchestrating           = useSoundscapeStore((s) => s.isReorchestrating);
  const reassignSoundParent         = useSoundscapeStore((s) => s.reassignSoundParent);
  const setSoundCategory            = useSoundscapeStore((s) => s.setSoundCategory);

  // Full analysis configs — used to build the right-click "Send to sound section"
  // destination list (all usage/scenario cards across all contexts).
  const analysisConfigs = useAnalysisStore((s) => s.analysisConfigs);
  // A free account generates sounds only inside a scene: AI cards outside one are shown locked.
  const { canUseMemberTools } = usePlan();
  const isOutsideSceneLocked = useCallback(
    (config: Pick<SoundGenerationConfig, 'type' | 'parentUsageOriginalIndex' | 'scenarioSource'>) =>
      !canUseMemberTools &&
      (config.type === 'text-to-audio' || config.type === 'text-to-speech' || !config.type) &&
      scenarioIdOfSound(config, analysisConfigs) === null,
    [canUseMemberTools, analysisConfigs],
  );

  // Copied position for the right-click "Paste position" menu item (shared across
  // sound + listener cards). Null when nothing has been copied yet.
  const copiedPosition = usePositionClipboardStore((s) => s.position);

  // Helper to check if a sound is generated (defined early for use in other callbacks).
  // Identity is matched by `config_id` — never by array position, which is
  // reshuffled by removals/duplicates and reused across model scenes.
  const isSoundGenerated = useCallback((index: number): boolean => {
    const configId = soundConfigs[index]?.config_id;
    return generatedSounds.some(s => {
      if (configId && s.config_id) return s.config_id === configId;
      // Legacy fallback (events written before config_id existed)
      const pi = s.prompt_index;
      if (pi === index) return true;
      // Speech-line TTS sounds encode card index as prompt_index / 10000
      if (pi != null && pi >= 10000) {
        return Math.floor(pi / 10000) === index;
      }
      return false;
    });
  }, [generatedSounds, soundConfigs]);

  // Generation lanes now run concurrently, so several cards can be genuinely in
  // flight at once. Per-card progress comes from `soundGenCardProgress` (each
  // card's completed/expected samples) and the in-flight set from
  // `activeGenerationCardIndices`; there is no single "current card" anymore.

  // The final orchestrator sync + parametric bake runs inside
  // `soundscapeStore.handleGenerateInternal`, at the very end of the pipeline
  // (after the parallel orchestrate agent joins and all sounds are merged), so
  // it always sees fresh store state and real buffer durations. See
  // `handleGenerateInternal` → "Final orchestrator finalize".

  // The store emits a single unified "N/total <stage>" progress string across
  // all sound kinds (TTA + TTS + others), so no denominator rewriting is needed.
  const displayProgress = soundGenProgress || 'Generating Sounds...';

  // ── Audio controls from store ──
  const onVolumeChange       = useAudioControlsStore((s) => s.handleVolumeChange);
  const onMute               = useAudioControlsStore((s) => s.handleMute);
  const onSolo               = useAudioControlsStore((s) => s.handleSolo);
  const onVariantChange      = useAudioControlsStore((s) => s.handleVariantChange);
  const muteSolo             = useMuteSolo();
  const soundVolumes         = useAudioControlsStore((s) => s.soundVolumes);
  const selectedVariants     = useAudioControlsStore((s) => s.selectedVariants);
  const previewingSoundId    = useAudioControlsStore((s) => s.previewingSoundId);
  const onPreviewPlayPause   = useAudioControlsStore((s) => s.handlePreviewPlayPause);
  const onPreviewStop        = useAudioControlsStore((s) => s.handlePreviewStop);
  const iterationLinks       = useAudioControlsStore((s) => s.iterationLinks);
  const isBakingSchedule     = useAudioControlsStore((s) => s.isBakingSchedule);
  const soundLoopable         = useAudioControlsStore((s) => s.soundLoopable);
  const loopAnalysisInProgress = useAudioControlsStore((s) => s.loopAnalysisInProgress);
  const onToggleSoundLoopable = useAudioControlsStore((s) => s.toggleSoundLoopable);

  // Track active linked entity index per card via state (for reactive selector highlighting)
  const [activeLinkedEntityIdx, setActiveLinkedEntityIdx] = useState<Record<number, number>>({});

  // Card header link button on an already-linked card opens an unlink confirm
  // (same ui/ux as the grid-listener card). Index = which card is confirming.
  const [unlinkConfirmIndex, setUnlinkConfirmIndex] = useState<number | null>(null);

  // Track expanded index for controlled mode (CardSection)
  const [expandedIndex, setExpandedIndex] = useState<number | null>(
    soundConfigs.length > 0 ? 0 : null
  );

  const _soundMatchesCard = (sound: any, index: number): boolean =>
    soundMatchesCard(sound, soundConfigs, index);

  // Helper to get generated sound for a config index (returns selected variant)
  const getGeneratedSound = useCallback((index: number): SoundEvent | undefined => {
    const variants = orderVariants(generatedSounds.filter(s => _soundMatchesCard(s, index)));
    if (variants.length === 0) return undefined;
    const selectedIdx = selectedVariants[index] ?? 0;
    return variants[selectedIdx] || variants[0];
  }, [generatedSounds, selectedVariants]);

  // Helper to get all variants for a prompt index
  const getVariantsForPrompt = useCallback((index: number): SoundEvent[] => {
    return orderVariants(generatedSounds.filter(s => _soundMatchesCard(s, index)));
  }, [generatedSounds]);

  // Helper to get selected variant index for a prompt
  const getSelectedVariantIdx = useCallback((index: number): number => {
    return selectedVariants[index] ?? 0;
  }, [selectedVariants]);

  // Map: configIndex → primary generated sound ID (lowest copy_index)
  // Used by the Param badge to look up variant letters from iterationLinks.
  const configPrimarySoundIds = useMemo((): Map<number, string> => {
    const map = new Map<number, string>();
    const byConfig = new Map<number, any[]>();
    generatedSounds.forEach((s: any) => {
      const pi = s.prompt_index;
      if (pi == null) return;
      if (!byConfig.has(pi)) byConfig.set(pi, []);
      byConfig.get(pi)!.push(s);
    });
    byConfig.forEach((sounds, ci) => {
      const sorted = [...sounds].sort((a: any, b: any) => {
        return parseSoundCopyIndex(a.id ?? '', a.copy_index) - parseSoundCopyIndex(b.id ?? '', b.copy_index);
      });
      if (sorted[0]?.id) map.set(ci, sorted[0].id);
    });
    return map;
  }, [generatedSounds]);

  // Validate if a sound config has valid settings for generation
  const isConfigValid = useCallback((config: SoundGenerationConfig): boolean => {
    const cardType = config.type || 'text-to-audio';
    switch (cardType) {
      case 'text-to-audio':
      case 'text-to-speech':
        return config.prompt.trim().length > 0;
      case 'upload':
        return !!(config.uploadedAudioBuffer || config.uploadedAudioInfo);
      case 'catalog':
        return !!config.selectedCatalogSound;
      case 'sample-audio':
        return !!(config.uploadedAudioBuffer || config.uploadedAudioInfo);
      default:
        return config.prompt.trim().length > 0;
    }
  }, []);

  // Handle type selection from dropdown
  const handleTypeSelect = useCallback(async (type: CardType) => {
    // The bundled sample comes from the server: a signed-out visitor gets the sign-up prompt, and no card.
    if (type === 'sample-audio' && !requireAccount()) return;
    const newOriginalIndex = soundConfigs.length; // new config will be appended at this index
    onAddConfig(type);

    // Tag new sound with parent usage index if we have a filter active
    if (visibleParentUsageIndex !== null && visibleParentUsageIndex !== undefined) {
      onUpdateConfig(newOriginalIndex, 'parentUsageOriginalIndex', visibleParentUsageIndex);
    }

    // If sample-audio type, auto-load the sample file. Errors surface as the
    // card's inline error (set by the store's handleUploadAudio), not a toast.
    if (type === 'sample-audio') {
      try {
        const sampleFile = await apiService.loadSampleAudio();
        await onUploadAudio(newOriginalIndex, sampleFile);
      } catch (error) {
        console.error('[SoundGenerationSection] Failed to load sample audio:', error);
      }
    }
  }, [soundConfigs.length, onAddConfig, onUploadAudio, visibleParentUsageIndex, onUpdateConfig]);

  // Handle card type switching - uses the hook's handleTypeChange for proper state management
  const handleSwitchCardType = useCallback(async (index: number, newType: CardType) => {
    const currentConfig = soundConfigs[index];
    if (!currentConfig || currentConfig.type === newType) return;

    // Use the hook's type change handler which properly manages state transitions
    if (onTypeChange) {
      await onTypeChange(index, newType);
    }
  }, [soundConfigs, onTypeChange]);

  // Convert SoundGenerationConfig to SoundCardConfig for CardSection
  const cardItems: SoundCardConfig[] = useMemo(() => {
    return soundConfigs.map((config, i) => ({
      type: config.type || 'text-to-audio',
      display_name: config.display_name,
      originalConfig: config,
      originalIndex: i,
    }));
  }, [soundConfigs]);

  // Filter by active parent usage index when set
  const sceneCardItems: SoundCardConfig[] = useMemo(() => {
    if (visibleParentUsageIndex === null || visibleParentUsageIndex === undefined) return cardItems;
    return cardItems.filter(
      (item) => item.originalConfig.parentUsageOriginalIndex === visibleParentUsageIndex,
    );
  }, [cardItems, visibleParentUsageIndex]);

  // Sound groups of the scene: cards in group order under group headers (none for a Shared-only scene), the
  // same order, collapse and controls as the DAW. Every position below is a position in this ordered list.
  const sceneGroups = useSoundSectionGroups({
    visibleParentUsageIndex, soundConfigs, analysisConfigs, items: sceneCardItems, canEdit,
  });
  const filteredCardItems = sceneGroups.items;

  // Repeated card titles: the displayed title gets the linked object's or the group's name (never the stored name).
  const { groupNameAt } = sceneGroups;
  const titleSuffixes = useMemo(
    () => repeatedTitleSuffixes(filteredCardItems.map((item, i) => ({
      name: item.originalConfig.display_name ?? '',
      hint: item.originalConfig.entities?.find((e) => e.name?.trim())?.name ?? groupNameAt(i),
    }))),
    [filteredCardItems, groupNameAt],
  );

  // One summary line for the scene: space type, sound count and, for the scene on the timeline, its length.
  const isInSoundsStep = useUIStore((s) => s.isInSoundsStep);
  const activeSoundParentIndex = useUIStore((s) => s.activeSoundParentIndex);
  const timelineDurationMs = useAudioControlsStore((s) => s.timelineDurationMs);
  const sceneSummary = useMemo(() => {
    const hasScene = visibleParentUsageIndex !== null && visibleParentUsageIndex !== undefined && visibleParentUsageIndex >= 0;
    const contextIndex = hasScene ? analysisConfigs[visibleParentUsageIndex]?.parentContextOriginalIndex : undefined;
    const onTimeline = hasScene && isInSoundsStep && activeSoundParentIndex === visibleParentUsageIndex;
    return sceneSummaryLine({
      spaceType: contextIndex !== undefined ? analyzedSpaceTitle(analysisConfigs[contextIndex]) : '',
      soundCount: filteredCardItems.length,
      durationMs: onTimeline ? timelineDurationMs : null,
    });
  }, [visibleParentUsageIndex, analysisConfigs, isInSoundsStep, activeSoundParentIndex, timelineDurationMs, filteredCardItems.length]);
  // The same facts without the space type, for a caller that draws its own header line (`renderListHeader`).
  const sceneFacts = useMemo(() => {
    const onTimeline = visibleParentUsageIndex !== null && visibleParentUsageIndex !== undefined
      && isInSoundsStep && activeSoundParentIndex === visibleParentUsageIndex;
    return sceneSummaryLine({ spaceType: '', soundCount: filteredCardItems.length, durationMs: onTimeline ? timelineDurationMs : null });
  }, [visibleParentUsageIndex, isInSoundsStep, activeSoundParentIndex, timelineDurationMs, filteredCardItems.length]);

  // Check if all visible pending configs have valid settings
  const allPendingConfigsValid = useMemo(() => {
    const pendingConfigs = filteredCardItems
      .filter((item) => !isSoundGenerated(item.originalIndex))
      .map((item) => item.originalConfig);
    if (pendingConfigs.length === 0) return true;
    return pendingConfigs.every(isConfigValid);
  }, [filteredCardItems, isSoundGenerated, isConfigValid]);

  // Determine if generate button should be disabled
  const shouldDisableGenerateButton = isSoundGenerating || filteredCardItems.length === 0 || !allPendingConfigsValid;

  // Auto-expand newly added items (controlled mode) — track filteredCardItems length
  // Note: initialized as null so first render is treated as "baseline" (no auto-expand on mount)
  const prevConfigsLength = useRef<number | null>(null);
  useEffect(() => {
    if (prevConfigsLength.current === null) {
      // First render — record baseline, do not auto-expand existing items
      prevConfigsLength.current = filteredCardItems.length;
      return;
    }
    if (filteredCardItems.length > prevConfigsLength.current) {
      // New item was added that is visible in the current filter, expand it
      setExpandedIndex(filteredCardItems.length - 1);
      const originalIdx = filteredCardItems[filteredCardItems.length - 1]?.originalIndex;
      if (originalIdx !== undefined) setExpandedSoundCardIndex(originalIdx);
    }
    prevConfigsLength.current = filteredCardItems.length;
  }, [filteredCardItems.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // The sidebar auto-expands the first visible card locally, but the store value
  // is not persisted. Publish that first card once cards exist so the scene gizmo
  // targets the same card the user sees expanded (instead of nothing / a stale one).
  //
  // Only mirror this for a real Speckle model. On the Home/sandbox stage no model
  // is loaded (Home or a project without one), and publishing an index there
  // auto-attaches the drag gizmo to the seeded Sample sphere: it reads as
  // "already selected", and the gizmo's centre handle then swallows the click
  // that is supposed to expand the sidebar.
  const initialExpandPublishedRef = useRef(false);
  useEffect(() => {
    if (initialExpandPublishedRef.current || filteredCardItems.length === 0) return;
    if (!hasModel) return;
    initialExpandPublishedRef.current = true;
    // A shared sound focus (sphere / DAW track) wins over the default first card.
    const ui = useUIStore.getState();
    if (ui.expandedSoundCardIndex === null && ui.soundFocus === null) {
      setExpandedSoundCardIndex(filteredCardItems[0].originalIndex);
    }
  }, [filteredCardItems, hasModel]); // eslint-disable-line react-hooks/exhaustive-deps

  // Shared sound focus (3D sphere / DAW track ↔ card): a focus set elsewhere
  // expands its card and scrolls to its header; a card the user expands becomes the focus.
  const { scrollRequest: focusScrollRequest, publishCardExpansion } = useSoundCardFocus({
    filteredCardItems,
    setExpandedIndex,
  });

  // Auto-name cards when sounds are generated. Tracked by card identity
  // (config_id) so reordering cards never re-triggers naming at a stale index.
  const autoNamedCards = useRef<Set<string>>(new Set());
  useEffect(() => {
    soundConfigs.forEach((config, index) => {
      const cardKey = config.config_id ?? `index:${index}`;
      if (
        isSoundGenerated(index) &&
        !autoNamedCards.current.has(cardKey)
        // !config.display_name // Only auto-name if user hasn't set a custom name
      ) {
        // Keep an inherited custom name on TTS cards instead of overwriting it
        // with the spoken text when the sound is generated.
        if (config.type === 'text-to-speech' && config.display_name) {
          autoNamedCards.current.add(cardKey);
          return;
        }
        const generatedSound = getGeneratedSound(index);
        const sourceName = getSoundSourceName(generatedSound, config);
        if (sourceName) {
          // Remounts re-run this effect — only write when the name actually differs.
          if (sourceName !== config.display_name) {
            onUpdateConfig(index, 'display_name', sourceName);
          }
          autoNamedCards.current.add(cardKey);
        }
      }
    });
  }, [soundConfigs, isSoundGenerated, getGeneratedSound, onUpdateConfig]);

  const handleUpdateSoundPosition = useCallback((soundId: string, position: [number, number, number]) => {
    updateSoundPosition(soundId, position);
  }, [updateSoundPosition]);

  // Handle expansion change from CardSection (controlled mode callback): the
  // expanded card becomes the shared sound focus (sphere + DAW track follow);
  // collapsing it clears the focus so the sphere highlight reverts.
  const handleExpandedIndexChange = useCallback((newFilteredIndex: number | null) => {
    setExpandedIndex(newFilteredIndex);
    const originalIdx = newFilteredIndex !== null
      ? (filteredCardItems[newFilteredIndex]?.originalIndex ?? null)
      : null;
    publishCardExpansion(originalIdx);
  }, [filteredCardItems, publishCardExpansion]);

  // Keyboard shortcuts: Space previews the expanded card, Alt+↑/↓ / Esc / Delete / F
  useSoundCardShortcutTargets({
    expandedIndex,
    filteredCardItems,
    isSoundGenerated,
    getGeneratedSound,
    onExpandedIndexChange: handleExpandedIndexChange,
    onRemoveConfig,
    onZoomToCard: triggerZoomToSoundCard,
  });

  // Available card types for add button dropdown (sound types only)
  const aiCardsLocked = isOutsideSceneLocked({
    type: 'text-to-audio',
    parentUsageOriginalIndex: visibleParentUsageIndex ?? undefined,
  });
  const availableTypes: CardTypeOption[] = useMemo(() => [
    {
      type: 'text-to-audio',
      label: CARD_TYPE_LABELS['text-to-audio'],
      enabled: !aiCardsLocked,
      disabledTooltip: planLockText('singlePrompt'),
    },
    {
      type: 'text-to-speech',
      label: CARD_TYPE_LABELS['text-to-speech'],
      enabled: !aiCardsLocked,
      disabledTooltip: planLockText('singlePrompt'),
    },
    { type: 'upload', label: CARD_TYPE_LABELS['upload'], enabled: true },
    { type: 'catalog', label: CARD_TYPE_LABELS['catalog'], enabled: true },
    { type: 'sample-audio', label: CARD_TYPE_LABELS['sample-audio'], enabled: true },
  ], [aiCardsLocked]);

  // Calculate pending count
  const getPendingCount = useCallback((items: SoundCardConfig[]) => {
    return items.filter((item) => !isSoundGenerated(item.originalIndex)).length;
  }, [isSoundGenerated]);

  // Get collapsed info for a config
  const getCollapsedInfo = useCallback((_config: SoundGenerationConfig, index: number): string => {
    // A card with one sound shows no sub-line: the collapsed card is one compact line.
    if (isSoundGenerated(index)) {
      const variants = getVariantsForPrompt(index);
      if (variants.length > 1) return `(${variants.length} sounds)`;
    }
    return '';
  }, [isSoundGenerated, getVariantsForPrompt]);

  // Handle config update (bridge between Card's partial update and original update signature)
  // Note: `originalIndex` is passed explicitly; the `index` arg from Card is ignored.
  const handleUpdateConfig = useCallback((originalIndex: number, updates: Partial<SoundCardConfig>) => {
    if (updates.display_name !== undefined) {
      onUpdateConfig(originalIndex, 'display_name', updates.display_name);
    }
  }, [onUpdateConfig]);

  // ── "Send to sound section" destinations ────────────────────────────────
  // Every usage card (scenario / text / freeform-with-parent) across ALL contexts,
  // labelled with its context so same-named sections stay distinguishable.
  const usageTargets = useMemo((): Array<{ index: number; label: string }> => {
    const targets: Array<{ index: number; label: string }> = [];
    analysisConfigs.forEach((config, idx) => {
      const type = config.type;
      if (!USAGE_TARGET_TYPES.includes(type)) return;
      if (type === 'freeform' && config.parentContextOriginalIndex === undefined) return;
      const ctxIdx = config.parentContextOriginalIndex;
      const ctxCfg = typeof ctxIdx === 'number' && ctxIdx >= 0 && ctxIdx < analysisConfigs.length
        ? analysisConfigs[ctxIdx]
        : undefined;
      const sectionLabel = getUsageTargetLabel(config, `Section ${idx + 1}`);
      const ctxLabel = ctxCfg ? getContextLabel(ctxCfg, `Context ${(ctxIdx ?? 0) + 1}`) : undefined;
      targets.push({
        index: idx,
        label: ctxLabel ? `${ctxLabel} › ${sectionLabel}` : sectionLabel,
      });
    });
    return targets;
  }, [analysisConfigs]);

  // Render card function
  const renderCard = useCallback((
    item: SoundCardConfig,
    index: number,
    isExpanded: boolean,
    onToggleExpandFn: (index: number) => void
  ) => {
    // originalIndex = position in the full soundConfigs array (used for all store ops)
    // index        = position in filteredCardItems (used for expand/collapse display)
    const originalIndex = item.originalIndex;
    const config = item.originalConfig;
    const isGenerated = isSoundGenerated(originalIndex);
    const generatedSound = getGeneratedSound(originalIndex);
    const variants = getVariantsForPrompt(originalIndex);
    const selectedVariantIdx = getSelectedVariantIdx(originalIndex);
    // Track-level, scene-scoped (useMuteSolo): the card is dimmed exactly when
    // its sound is silent — muted, or soloed out by a track of THIS scene.
    const isMuted = generatedSound ? muteSolo.isMuted(generatedSound.id) : false;
    const isSoloed = generatedSound ? muteSolo.isSoloed(generatedSound.id) : false;
    const isEffectivelyMuted = generatedSound ? muteSolo.isSilenced(generatedSound.id) : false;

    // Build custom menu items
    const customButtons: CustomMenuItem[] = [];

    // Mute button (only if generated)
    if (isGenerated && onMute && generatedSound) {
      customButtons.push({
        key: 'mute',
        icon: (
          <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            {isMuted ? (
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" clipRule="evenodd" />
            ) : (
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
            )}
          </svg>
        ),
        label: isMuted ? 'Unmute' : 'Mute',
        isActive: isMuted,
        onClick: (e) => { e.stopPropagation(); onMute(generatedSound.id); },
      });
    }

    // Solo button (only if generated)
    if (isGenerated && onSolo && generatedSound) {
      customButtons.push({
        key: 'solo',
        icon: (
          <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill={isSoloed ? 'currentColor' : 'none'} viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z" />
          </svg>
        ),
        label: isSoloed ? 'Unsolo' : 'Solo',
        isActive: isSoloed,
        onClick: (e) => { e.stopPropagation(); onSolo(generatedSound.id); },
      });
    }

    // Make loopable (only if generated): analyses the audio and narrows
    // playback to a seamless loop region with a seam-smoothing fade.
    if (isGenerated && generatedSound && canEdit) {
      const isLoopable = generatedSound.id ? (soundLoopable[generatedSound.id] ?? false) : false;
      const isAnalyzingLoop = generatedSound.id ? (loopAnalysisInProgress[generatedSound.id] ?? false) : false;
      customButtons.push({
        key: 'loopable',
        icon: (
          <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
        ),
        label: isAnalyzingLoop ? 'Analyzing loop…' : (isLoopable ? 'Loopable ✓' : 'Make loopable'),
        isActive: isLoopable,
        disabled: isAnalyzingLoop,
        onClick: (e) => {
          e.stopPropagation();
          void onToggleSoundLoopable(generatedSound.id, generatedSound.url);
        },
      });
    }

    // Spectrogram toggle (only when this card shows a WaveSurfer viewer).
    // Generated cards always render one (SoundResultContent); pending upload /
    // sample-audio cards only after an audio file is loaded. Reuses the global
    // showSpectrograms setting from AdvancedSettings → Sound Rendering.
    const hasWavesurferViewer = isGenerated
      ? !!generatedSound
      : (config.type === 'upload' || config.type === 'sample-audio')
        && !!config.uploadedAudioUrl && !!config.uploadedAudioInfo;

    if (hasWavesurferViewer) {
      customButtons.push({
        key: 'spectrogram',
        icon: (
          <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 18V6m4 12V10m4 8V4m4 14v-6m4 6V8" />
          </svg>
        ),
        label: showSpectrograms ? 'Hide spectrogram' : 'Show spectrogram',
        isActive: showSpectrograms,
        onClick: (e) => { e.stopPropagation(); setShowSpectrograms(!showSpectrograms); },
      });
    }

    // Duplicate button (only if generated)
    if (isGenerated && onDuplicateConfig) {
      customButtons.push({
        key: 'duplicate',
        icon: (
          <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
          </svg>
        ),
        label: 'Duplicate sound',
        onClick: (e) => { e.stopPropagation(); onDuplicateConfig(originalIndex); },
      });
    }

    // Download the card's sound. `generatedSound` is already the card's selected
    // variant, so a multi-variant card downloads exactly the one shown/played.
    if (isGenerated && generatedSound?.url) {
      const hasMultipleVariants = variants.length > 1;
      const variantLabel = hasMultipleVariants ? String.fromCharCode(65 + selectedVariantIdx) : undefined;
      const soundUrl = generatedSound.url;
      const downloadName = buildSoundFilename(
        config.display_name || getSoundSourceName(generatedSound, config),
        soundUrl,
        variantLabel,
      );
      customButtons.push({
        key: 'download',
        icon: (
          <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5m0 0l5-5m-5 5V4" />
          </svg>
        ),
        label: variantLabel ? `Download sound (variant ${variantLabel})` : 'Download sound',
        onClick: (e) => {
          e.stopPropagation();
          downloadSoundFile(soundUrl, downloadName).catch((err) => {
            notifyError(err instanceof Error ? err.message : 'Failed to download sound');
          });
        },
      });
    }

    // Send to sound section (only if generated) — re-parent the card to another
    // usage/scenario card from any context. Generated variants/events move with it.
    if (isGenerated && usageTargets.length > 0) {
      customButtons.push({
        key: 'send-to-section',
        icon: (
          <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
          </svg>
        ),
        label: 'Send to sound section',
        subItems: usageTargets.map((target) => ({
          key: `section-${target.index}`,
          label: target.label,
          isActive: config.parentUsageOriginalIndex === target.index,
          onClick: (e) => {
            e.stopPropagation();
            reassignSoundParent(originalIndex, target.index);
          },
        })),
      });
    }

    // Move to group (right-click → Move to group ▸): the scene's sound groups, or a new one.
    if (canEdit) {
      const moveToGroup = moveToGroupMenuItem(originalIndex, soundConfigs, analysisConfigs);
      if (moveToGroup) customButtons.push(moveToGroup);
    }

    // Sound category (right-click → Sound category) — re-assign background /
    // sound event / speech. Syncs the config and every generated variant.
    if (canEdit) {
      const currentCategory = normalizeSoundCategory(config.category);
      customButtons.push({
        key: 'sound-category',
        icon: (
          <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5a1.99 1.99 0 011.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z" />
          </svg>
        ),
        label: 'Sound category',
        subItems: (Object.keys(SOUND_CATEGORIES) as SoundCategoryKey[]).map((key) => ({
          key: `category-${key}`,
          label: SOUND_CATEGORIES[key].label,
          isActive: currentCategory === key,
          onClick: (e) => {
            e.stopPropagation();
            setSoundCategory(originalIndex, key);
          },
        })),
      });
    }

    // ── Position copy / paste (right-click menu) ─────────────────────────────
    // Effective position of this card, used by "Copy position": generated events
    // always carry one; pending cards fall back to an explicit config.position or,
    // when entity-linked, the linked entity's bounds center / position.
    const copyablePosition = (() => {
      if (isGenerated && generatedSound?.position && generatedSound.position.length >= 3) {
        return [generatedSound.position[0], generatedSound.position[1], generatedSound.position[2]] as [number, number, number];
      }
      if (config.position) return config.position;
      if (config.entity) {
        const ec = config.entity as any;
        if (ec?.bounds?.center) return ec.bounds.center as [number, number, number];
        if (Array.isArray(ec?.position) && ec.position.length >= 3)
          return [ec.position[0], ec.position[1], ec.position[2]] as [number, number, number];
      }
      return undefined;
    })();

    // Pasting onto an entity-linked generated sound is disabled, matching the
    // inline position widget (position is controlled by the linked entity).
    const isPasteDisabled = isGenerated && generatedSound?.entity_index !== undefined;

    customButtons.push({
      key: 'copy-position',
      icon: (
        <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7v8a2 2 0 002 2h6M8 7V5a2 2 0 012-2h4.586a1 1 0 01.707.293l4.414 4.414a1 1 0 01.293.707V15a2 2 0 01-2 2h-2M8 7H6a2 2 0 00-2 2v10a2 2 0 002 2h8a2 2 0 002-2v-2" />
        </svg>
      ),
      label: 'Copy position',
      disabled: !copyablePosition,
      onClick: (e) => {
        e.stopPropagation();
        if (copyablePosition) usePositionClipboardStore.getState().copyPosition(copyablePosition);
      },
    });

    if (copiedPosition) {
      customButtons.push({
        key: 'paste-position',
        icon: (
          <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
          </svg>
        ),
        label: 'Paste position',
        disabled: isPasteDisabled,
        onClick: (e) => {
          e.stopPropagation();
          if (isGenerated && generatedSound) {
            updateSoundPosition(generatedSound.id, copiedPosition);
          } else {
            onUpdateConfig(originalIndex, 'position', copiedPosition);
          }
        },
      });
    }

    // Derive version string for this card's service
    const cardVersion = (() => {
      if (!serviceVersions) return undefined;
      const cardType = item.type;
      if (cardType === 'text-to-audio') {
        if (audioModel === AUDIO_MODEL_ELEVENLABS) return ELEVENLABS_SERVICE_VERSION;
        if (audioModel === AUDIO_MODEL_AUDIOLDM2) {
          const v = serviceVersions.audioldm2;
          return v.version && v.version !== 'unknown' ? `${v.name} ${v.version}` : v.name;
        }
        if (audioModel === AUDIO_MODEL_SA3) {
          const v = serviceVersions.stable_audio_3;
          return v && v.version && v.version !== 'unknown' ? `${v.name} ${v.version}` : v?.name;
        }
        const v = serviceVersions.tangoflux;
        return v.version && v.version !== 'unknown' ? `${v.name} ${v.version}` : v.name;
      }
      if (cardType === 'text-to-speech') {
        const v = serviceVersions['gemini-tts'];
        return v && v.version && v.version !== 'unknown' ? `${v.name} ${v.version}` : v?.name;
      }
      if (cardType === 'catalog') return GOOGLE_SOUND_LIBRARY_SERVICE_VERSION;
      return undefined;
    })();

    // Link button rendered in the card header prefix (pre-gen and post-gen)
    const isCurrentlyLinking = isLinkingEntity && linkingConfigIndex === originalIndex;
    // The Speckle viewer is the only viewer, so linking is always offered when editing.
    const showLinkButton = canEdit;

    const configEntityLabel = config.entities?.length
      ? config.entities.map((e: any) => e.name || (e.index !== undefined
          ? `Entity ${e.index}`
          : (e.id as string)?.slice(0, 8) || 'Object')).join(', ')
      : undefined;
    // Link state is card-level: the config entities are the source of truth, but
    // a generated variant carrying entity_index also counts (e.g. after restore
    // or when the event was mapped from the config). Checking only the SELECTED
    // variant's entity_index made the unlink affordance disappear for TTS/other
    // cards whose variant lacked it, so clicking "unlink" silently started linking.
    const anyVariantLinked = getVariantsForPrompt(originalIndex).some(
      (s: any) => s.entity_index !== undefined,
    );
    const linkedEntityLabel = isGenerated
      ? (configEntityLabel
          ?? (generatedSound?.entity_index !== undefined
              ? `Entity ${generatedSound.entity_index}`
              : undefined))
      : configEntityLabel;
    const isLinkedInHeader = !!config.entities?.length || anyVariantLinked;

    // Determine active entity index in config.entities array (for selector highlighting)
    const activeEntityArrayIdx = (() => {
      if (!config.entities?.length) return 0;
      // Local state takes priority (most recent user click)
      if (activeLinkedEntityIdx[originalIndex] !== undefined) {
        return activeLinkedEntityIdx[originalIndex];
      }
      // Fall back to store (generated sound entity_index)
      if (isGenerated && generatedSound?.entity_index !== undefined) {
        const idx = config.entities.findIndex((e: any) => e.index === generatedSound.entity_index);
        return idx >= 0 ? idx : 0;
      }
      return 0;
    })();

    const hasMultipleEntities = config.entities && config.entities.length > 1;
    const hasEntities = config.entities && config.entities.length > 0;

    // Check if timeline iteration links manage DIFFERENT entity assignments
    const timelineEntityId = isGenerated && generatedSound ? (
      (() => {
        const linkedEntityIds = new Set<string>();
        for (const [k, v] of Object.entries(iterationLinks)) {
          if (k.startsWith(`${generatedSound.id}-`) && v.entityNodeId) {
            linkedEntityIds.add(v.entityNodeId);
          }
        }
        if (linkedEntityIds.size === 0) return null;
        if (linkedEntityIds.size === 1) return [...linkedEntityIds][0];
        return '__multiple__';
      })()
    ) : null;
    const isTimelineManaged = timelineEntityId === '__multiple__';

    // When all iteration links point to the same entity, find its array index
    const timelineCommonEntityIdx = (timelineEntityId && timelineEntityId !== '__multiple__' && config.entities)
      ? config.entities.findIndex((e: any) => (e.nodeId || e.id) === timelineEntityId)
      : -1;

    // Effective active index: timeline common entity takes priority
    const effectiveActiveIdx = timelineCommonEntityIdx >= 0
      ? timelineCommonEntityIdx
      : activeEntityArrayIdx;

    // Linked entities display (shown inside card body when entities are linked)
    const linkedEntitiesDisplay = hasEntities ? (
      <div className="flex items-center gap-2">
        <span className={`text-[10px] whitespace-nowrap ${isGenerated ? '' : 'text-foreground'}`} style={isGenerated ? { color: 'var(--color-on-blue-muted)' } : undefined}>
          Linked entities:
        </span>
          {hasMultipleEntities ? (
          <OptionalHoverTip label={isTimelineManaged ? 'Managed by timeline' : undefined}>
          <div
            className="flex gap-1 overflow-x-auto flex-shrink-0"
            style={{
              scrollbarWidth: 'thin',
              scrollbarColor: timelineEntityId !== null
                ? 'var(--color-secondary-light) transparent'
                : `${isGenerated ? 'var(--color-on-blue)' : 'var(--color-primary)'} transparent`,
              opacity: isTimelineManaged ? 0.4 : 1,
            }}
          >
            {config.entities!.map((entity: any, idx: number) => (
              <HoverTip
                key={idx}
                label={
                  isTimelineManaged
                    ? 'Managed by timeline — different entities per iteration'
                    : timelineEntityId !== null
                      ? 'Assigned via timeline — select a different entity from the DAW'
                      : (entity.name || `Entity ${entity.index !== undefined ? entity.index : idx + 1}`)
                }
              >
              <button
                onClick={(e) => {
                  if (timelineEntityId !== null) return;
                  e.stopPropagation();
                  setActiveLinkedEntityIdx(prev => ({ ...prev, [originalIndex]: idx }));
                  onSelectLinkedEntity?.(originalIndex, idx);
                }}
                className={`w-5 h-5 text-[10px] rounded transition-colors flex-shrink-0 ${
                  timelineEntityId !== null ? 'cursor-not-allowed' : ''
                } ${idx === effectiveActiveIdx && timelineEntityId === null ? 'text-white' : ''}`}
                style={isTimelineManaged
                  ? { backgroundColor: 'var(--color-secondary-light)', color: 'var(--color-secondary-hover)', cursor: 'not-allowed' }
                  : idx === effectiveActiveIdx
                    ? {
                        backgroundColor: isGenerated ? 'var(--color-blue-chip-bg)' : 'var(--color-primary)',
                        color: isGenerated ? 'var(--color-on-blue)' : undefined,
                        cursor: timelineEntityId !== null ? 'not-allowed' : undefined,
                      }
                    : {
                        backgroundColor: isGenerated ? 'var(--color-blue-chip-bg)' : 'var(--foreground)',
                        color: isGenerated ? 'var(--color-on-blue-muted)' : 'var(--color-secondary-light)',
                        cursor: timelineEntityId !== null ? 'not-allowed' : undefined,
                      }}
              >
                {idx + 1}
              </button>
              </HoverTip>
            ))}
          </div>
          </OptionalHoverTip>
        ) : (
          <OptionalHoverTip label={isTimelineManaged ? 'Managed by timeline — different entities per iteration' : linkedEntityLabel}>
            <span className={`text-[10px] truncate ${isGenerated ? '' : 'text-secondary-hover'}`}
              style={{ opacity: isTimelineManaged ? 0.4 : 1, color: isGenerated ? 'var(--color-on-blue-muted)' : undefined }}
            >
              {linkedEntityLabel}
            </span>
          </OptionalHoverTip>
        )}
      </div>
    ) : null;

    const linkTipLabel = isCurrentlyLinking
      ? 'Multi-select active — click entities in the 3D view (click here to finish)'
      : linkedEntityLabel
        ? `Linked to: ${linkedEntityLabel} — click to unlink`
        : 'Link to entities';
    const linkHeaderPrefix = showLinkButton ? (
      <HoverTip label={linkTipLabel}>
      <button
        aria-label={linkTipLabel}
        onClick={(e) => {
          e.stopPropagation();
          if (isCurrentlyLinking) {
            onFinishLinkingEntity?.();
          } else if (isLinkedInHeader) {
            // Already linked → open the unlink confirm (grid-listener style).
            // This replaces the old "Clear" button.
            setUnlinkConfirmIndex(originalIndex);
          } else {
            onStartLinkingEntity?.(originalIndex);
          }
        }}
        className={`flex-shrink-0 w-5 h-5 flex items-center justify-center rounded-full transition-all opacity-80 ${
          isCurrentlyLinking ? 'animate-pulse' : ''
        } ${(isCurrentlyLinking || isLinkedInHeader)
          ? (isGenerated
              ? 'text-accent hover:bg-blue-chip-bg'
              : 'bg-primary text-on-blue dark:text-foreground')
          : (isGenerated
              ? 'text-on-blue-muted hover:bg-blue-chip-bg'
              : 'hover:bg-primary-lighter hover:text-blue-text dark:hover:bg-foreground dark:hover:text-primary')
        }`}
      >
        <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
        </svg>
      </button>
      </HoverTip>
    ) : undefined;

    // Linking mode — shared selection bar (same UX as grid-listener cards).
    // Cancel always active; Link lights up when there is at least one selection.
    const linkingBar = (
      <ObjectPickerBar
        isSelecting={isCurrentlyLinking}
        selectedCount={linkingSelectedIds.length}
        message="Select one or multiple surfaces on the model, then link."
        confirmLabel="Link"
        cancelLabel="Cancel"
        onConfirm={() => onFinishLinkingEntity?.()}
        onCancel={() => onCancelLinkingEntity?.()}
        onBlueBackground={isGenerated}
      />
    );

    // Unlink confirm — shown when clicking the already-linked link button.
    const unlinkConfirmDialog = unlinkConfirmIndex === originalIndex ? (
      <ConfirmDialog
        message="Unlink sound from this entity? Its position becomes manually editable."
        confirmLabel="Unlink"
        onConfirm={() => {
          setUnlinkConfirmIndex(null);
          onClearLinkedEntities?.(originalIndex);
        }}
        onCancel={() => setUnlinkConfirmIndex(null)}
        onBlueBackground={isGenerated}
      />
    ) : null;

    // Category badge (if available from foley analysis)
    const categoryKey = normalizeSoundCategory(config.category);
    const categoryBadge = config.category ? (
      <Badge
        variant="neutral"
        dotColor={categoryKey ? soundCategoryColor(categoryKey, isGenerated) : undefined}
        onBlueBackground={isGenerated}
        title={soundCategoryTooltip(categoryKey)}
      >
        {categoryKey ? SOUND_CATEGORIES[categoryKey].label : config.category.replace(/_/g, ' ')}
      </Badge>
    ) : null;

    // Trigger badge (if available from orchestrateMeta with param or mixed trigger)
    // Shows variant letters from active iterationLinks alongside each expression.
    const totalExpressions = config.orchestrateMeta?.trigger?.expression?.length ?? 0;
    const activeExpressions = (config.orchestrateMeta?.trigger?.expression ?? []).filter((e: string) => e?.trim());
    const primarySoundId = configPrimarySoundIds.get(originalIndex) ?? '';
    const expressionDetails = activeExpressions.map((expr: string, idx: number) => {
      const linkKey = `${primarySoundId}-${idx}`;
      const link = iterationLinks[linkKey];
      const variantLetter = link?.variantIndex !== undefined
        ? ` [${String.fromCharCode(65 + link.variantIndex)}]`
        : '';
      return `${expr}${variantLetter}`;
    });
    const triggerBadge = config.orchestrateMeta?.trigger?.type
      && config.orchestrateMeta.trigger.type !== 'absolute'
      && activeExpressions.length > 0 ? (
      <Badge
        variant="warning"
        size="xs"
        className="uppercase tracking-wider"
        title={`${activeExpressions.length}/${totalExpressions} active — ${expressionDetails.join(', ')}`}
        onBlueBackground={isGenerated}
      >
        {config.orchestrateMeta.trigger.type === 'param' ? 'Param' : 'Mixed'}
      </Badge>
    ) : null;

    // Category + trigger badges share a single wrapping row. As direct children
    // of the card body's flex-column `.card-stack`, each chip would stretch to
    // a full line; grouping keeps them side by side in one compact row.
    // Background cards: per-card "Room tone (no origin)" switch beside the badge. On = the
    // bed plays without direction/distance (still convolved) and its sphere hides.
    const globalToggle = categoryKey === 'background' ? (
      <HoverTip label="Room tone with no origin: plays at its level in the room for every listener, without direction, still convolved by the room. Its sound sphere is hidden. Leave off for a sound that comes from somewhere (grille, window, machine).">
        <div>
          <ToggleField
            checked={isConfigGlobal(config)}
            onChange={(v) => onUpdateConfig(originalIndex, 'global_playback', v)}
            label="Room tone (no origin)"
          />
        </div>
      </HoverTip>
    ) : null;

    const metaBadgeRow = (categoryBadge || triggerBadge) ? (
      <div className="flex flex-wrap items-center gap-1">
        {categoryBadge}
        {globalToggle}
        {triggerBadge}
      </div>
    ) : null;

    const headerPrefix = linkHeaderPrefix ? (
      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
        {linkHeaderPrefix}
      </div>
    ) : undefined;

    // ── Card-level variants bar (letter-square selector) ────────────────────
    // Pre-gen (TTS only): speech lines are the variants. Post-gen (TTS +
    // text-to-audio): generated audio variants. Rendered by Card based on
    // showVariantsPreGen / showVariantsPostGen.
    const isTextToAudioType = config.type === 'text-to-audio' || !config.type;
    const isTtsType = config.type === 'text-to-speech';
    // SED-extracted upload cards (injected from an audio analysis card) carry
    // one variant per extracted segment for a detected sound — events created
    // by injectExtractedSEDSounds are tagged with a `sed-` id.
    const isSedExtractedEvent = (e: any) => String(e?.id ?? '').startsWith('sed-');
    // A true SED-extracted card: every variant event comes from the extraction
    // router. Deleting a variant (removing the segment + its backend WAV) is
    // only allowed here — duplicated copies share the same backend WAV and must
    // not delete it out from under the original card.
    const isSedExtractedCard =
      variants.length > 0 && variants.every(isSedExtractedEvent);
    // Multi-variant upload cards (SED-extracted or duplicated) show the selector.
    const isUploadWithVariants = config.type === 'upload' && variants.length > 1;
    // After deleting down to a single segment the bar stays visible (one square,
    // no delete badge) so the card keeps reading as the segment-based card it is.
    const isSingleSedSegment = isSedExtractedCard && variants.length === 1;

    // True while THIS card's own generation is still in flight (either the
    // original generation or a regeneration). While busy, the "+" add-variant
    // button is disabled so a new variant's copy_index can never collide with
    // a variant the in-flight job is about to stream in.
    const cardGenerating = isSoundGenerating &&
      (soundGenTargetIndices === null || soundGenTargetIndices.includes(originalIndex));

    // In-place variant regeneration (refresh button / edited prompt) — same
    // sound id, so DAW / entity / sphere links stay rooted.
    const isRegeneratingVariant = regeneratingVariantIndices.includes(originalIndex);

    let cardVariants: VariantsBarProps | undefined;
    if (isTtsType && !isGenerated) {
      const tts = createTtsSpeechLines(config, originalIndex, onUpdateConfig);
      cardVariants = {
        items: tts.speechLines.map((line, i) => ({ key: `line-${i}`, title: line })),
        selectedIndex: tts.selectedIndex,
        onSelect: tts.onSelectLine,
        onDelete: tts.onDeleteLine,
        onAdd: tts.onAddLine,
      };
    } else if (isGenerated && (isTextToAudioType || isTtsType)) {
      cardVariants = {
        items: variants.map((v, i) => ({ key: v.id, title: String.fromCharCode(65 + i) })),
        selectedIndex: selectedVariantIdx,
        // Selecting a variant also loads its generation settings into
        // "Change sound settings".
        onSelect: onVariantChange
          ? (i) => {
              onVariantChange(originalIndex, i);
              const variant = variants[i];
              if (variant) applyVariantGenerationSettings(originalIndex, variant.id);
            }
          : undefined,
        onDelete: onDeleteVariant ? (i) => onDeleteVariant(originalIndex, i) : undefined,
        onAdd: (isTextToAudioType && onRegenerateSingle && !cardGenerating && !isOutsideSceneLocked(config))
          ? () => onRegenerateSingle(originalIndex)
          : undefined,
        onRegenerateVariant: () => regenerateVariantInPlace(originalIndex, selectedVariantIdx),
        isRegeneratingVariant: isRegeneratingVariant || cardGenerating,
        isRegenerating: regeneratingIndices.includes(originalIndex),
        pendingIndex: variants.length,
      };
    } else if (isGenerated && (isUploadWithVariants || isSingleSedSegment)) {
      // SED-extracted upload cards (injected from an audio analysis card) carry
      // one real audio variant per extracted segment. Letter squares select the
      // active segment; the hover delete badge (same UI as TTS/ML variants)
      // removes that segment's variant — both from the store and its backend WAV.
      // Delete is only wired for true `sed-` events (duplicated upload cards keep
      // the select-only bar so they cannot delete a WAV the original still uses).
      cardVariants = {
        items: variants.map((v, i) => ({ key: v.id, title: String.fromCharCode(65 + i) })),
        selectedIndex: selectedVariantIdx,
        onSelect: onVariantChange ? (i) => onVariantChange(originalIndex, i) : undefined,
        onDelete: (isSedExtractedCard && onDeleteVariant)
          ? (i) => onDeleteVariant(originalIndex, i)
          : undefined,
      };
    }
    const showVariantsPreGen = isTtsType && !isGenerated;
    const showVariantsPostGen = isGenerated && !!onVariantChange &&
      (isTextToAudioType || isTtsType || isUploadWithVariants || isSingleSedSegment);

    // Pre-gen (upload / sample-audio) preview shares the global previewingSoundId
    // field with generated-sound previews, so starting one always stops the other.
    const preGenPreviewKey = getPreGenPreviewKey(originalIndex);
    const isPreGenPreviewPlaying = previewingSoundId === preGenPreviewKey;
    const isThisCardPreviewPlaying = isGenerated ? previewingSoundId === generatedSound?.id : isPreGenPreviewPlaying;

    // This card is running if a generation lane currently has it in flight.
    // Single-card regeneration uses the global progress value instead.
    const isRegenerating = regeneratingIndices.includes(originalIndex);
    const isCardRunning =
      (isSoundGenerating && activeGenerationCardIndices.includes(originalIndex))
      || isRegenerating
      || isRegeneratingVariant;
    const cardProgress = (isRegenerating || isRegeneratingVariant)
      ? soundGenProgressValue
      : (soundGenCardProgress[originalIndex] ?? 0);
    // Per-card status: each concurrent card shows its own lane status instead of
    // the shared global string. Untargeted/queued cards show their init "Pending…".
    const cardStatus = (isRegenerating || isRegeneratingVariant)
      ? 'Regenerating...'
      : (soundGenCardStatus[originalIndex] ?? 'Pending…');

    // Generated cards expose their pending-state editors in the settings section
    // and offer "Regenerate" once edited — except uploaded / bundled audio,
    // which has nothing to regenerate (read-only recap instead).
    const isRegenerableType = getGenerationSignature(config) !== null;
    const renderSoundSettings = (settingsOnly: boolean) => (
      <SoundPreContent
        config={config}
        index={originalIndex}
        settingsOnly={settingsOnly}
        isSoundGenerating={isSoundGenerating}
        isLinkingEntity={isLinkingEntity}
        linkingConfigIndex={linkingConfigIndex}
        onUpdateConfig={onUpdateConfig}
        onUploadAudio={onUploadAudio}
        onClearUploadedAudio={onClearUploadedAudio}
        onCatalogSoundSelect={onCatalogSoundSelect}
        isPreviewPlaying={isPreGenPreviewPlaying}
        onPreviewPlayPause={() => onPreviewPlayPause(preGenPreviewKey)}
        onPreviewStop={() => onPreviewStop(preGenPreviewKey)}
      />
    );

    return (
      <div key={originalIndex} style={{ position: 'relative' }}>
      <Card
        config={item}
        index={index}
        isExpanded={isExpanded}
        hasResult={isGenerated}
        result={generatedSound}
        isRunning={isCardRunning}
        progress={isCardRunning ? cardProgress : 0}
        status={isCardRunning ? cardStatus : undefined}
        defaultName={undefined}
        titleSuffix={titleSuffixes[index]}
        collapsedInfo={getCollapsedInfo(config, originalIndex)}
        isPlayingCollapsedInfo={isThisCardPreviewPlaying}
        keepContentMountedWhenCollapsed={isThisCardPreviewPlaying}
        showIndex={true}
        canRemove={true}
        closeButtonTitle="Remove sound"
        closeButtonShortcut="DELETE_CARD"
        customButtons={customButtons.length > 0 ? customButtons : undefined}
        error={config.error || null}
        onDismissError={() => onUpdateConfig(originalIndex, 'error', '')}
        onToggleExpand={onToggleExpandFn}
        onDoubleClickCard={() => triggerZoomToSoundCard(originalIndex)}
        onUpdateConfig={(_i, updates) => handleUpdateConfig(originalIndex, updates)}
        onRemove={() => onRemoveConfig(originalIndex)}
        onRun={async () => onGenerateSingle(originalIndex)}
        onCancel={onStopGeneration}
        actionButtonLabel="Generate sound"
        actionIsAi={isTextToAudioType || isTtsType}
        actionButtonDisabled={!isConfigValid(config) || isOutsideSceneLocked(config)}
        actionButtonDisabledReason={isOutsideSceneLocked(config) ? planLockText('singlePrompt') : configValidationError(config)}
        color="primary"
        version={cardVersion}
        dimmed={isEffectivelyMuted}
        headerPrefix={headerPrefix}
        variants={cardVariants}
        showVariantsPreGen={showVariantsPreGen}
        showVariantsPostGen={showVariantsPostGen}
        settingsContent={isRegenerableType ? renderSoundSettings(true) : undefined}
        settingsDirty={isGenerated && isGenerationDirty(config)}
        onRegenerate={isRegenerableType && !isOutsideSceneLocked(config) ? () => handleRegenerateConfig(originalIndex) : undefined}
        onRevertSettings={isRegenerableType ? () => revertGenerationSettings(originalIndex) : undefined}
        modifiedSettings={isGenerated && isRegenerableType ? getModifiedGenerationFields(config) : undefined}
        beforeContent={isGenerated ? undefined : (
          <>
            {!isCurrentlyLinking && linkedEntitiesDisplay}
            {unlinkConfirmDialog}
            {metaBadgeRow}
            {linkingBar}
            {renderSoundSettings(false)}
          </>
        )}
        afterContent={!isGenerated || !generatedSound ? undefined : (
          <>
            {!isCurrentlyLinking && linkedEntitiesDisplay}
            {unlinkConfirmDialog}
            {metaBadgeRow}
            {linkingBar}
            <SoundResultContent
              generatedSound={generatedSound}
              index={originalIndex}
              variants={variants}
              selectedVariantIdx={selectedVariantIdx}
              isPreviewPlaying={previewingSoundId === generatedSound.id}
              isMuted={isMuted}
              soundVolumes={soundVolumes}
              isRoomTone={isConfigGlobal(config)}
              onPreviewPlayPause={onPreviewPlayPause}
              onPreviewStop={onPreviewStop}
              onVolumeChange={onVolumeChange}
              onMute={onMute}
              onUpdatePosition={handleUpdateSoundPosition}
              onUnlinkEntity={() => {
                foldSimulationOffsetIntoPosition(originalIndex);
                handleDetachSoundFromEntity(originalIndex);
              }}
              isRegenerating={regeneratingIndices.includes(originalIndex)}
              pendingVariantIdx={variants.length}
            />
          </>
        )}
      />
    </div>
  );
  }, [
    soundConfigs,
    analysisConfigs,
    isSoundGenerated,
    getGeneratedSound,
    getVariantsForPrompt,
    getSelectedVariantIdx,
    getCollapsedInfo,
    muteSolo,
    isLinkingEntity,
    linkingConfigIndex,
    isSoundGenerating,
    soundGenTargetIndices,
    soundVolumes,
    previewingSoundId,
    availableTypes,
    handleUpdateConfig,
    titleSuffixes,
    onRemoveConfig,
    handleSwitchCardType,
    onUpdateConfig,
    onUploadAudio,
    onClearUploadedAudio,
    onCatalogSoundSelect,
    onStartLinkingEntity,
    onCancelLinkingEntity,
    unlinkConfirmIndex,
    onFinishLinkingEntity,
    onSelectLinkedEntity,
    onClearLinkedEntities,
    activeLinkedEntityIdx,
    iterationLinks,
    onMute,
    onSolo,
    onDuplicateConfig,
    onPreviewPlayPause,
    onPreviewStop,
    onVolumeChange,
    onVariantChange,
    handleUpdateSoundPosition,
    handleDetachSoundFromEntity,
    serviceVersions,
    regeneratingIndices,
    regeneratingVariantIndices,
    regenerateVariantInPlace,
    handleRegenerateConfig,
    revertGenerationSettings,
    applyVariantGenerationSettings,
    onRegenerateSingle,
    onDeleteVariant,
    audioModel,
    triggerZoomToSoundCard,
    soundGenProgress,
    soundGenProgressValue,
    soundGenCardProgress,
    activeGenerationCardIndices,
    soundGenCardStatus,
    onGenerateSingle,
    isConfigValid,
    copiedPosition,
    linkingSelectedIds,
    showSpectrograms,
    setShowSpectrograms,
    usageTargets,
    reassignSoundParent,
    setSoundCategory,
    isOutsideSceneLocked,
  ]);  

  // Footer with generate button
  const handleGenerateAll = useCallback(() => {
    const pendingIndices = filteredCardItems
      .filter((item) => !isSoundGenerated(item.originalIndex) && !isOutsideSceneLocked(item.originalConfig))
      .map((item) => item.originalIndex);
    // The bake gate + pre-generation bake are owned by handleGenerateInternal.
    onGenerateFiltered(pendingIndices);
  }, [filteredCardItems, isSoundGenerated, onGenerateFiltered, isOutsideSceneLocked]);

  // Pending count for the generate-all button visibility gate (hide unless ≥ 2 pending)
  const pendingCardCount = useMemo(
    () => filteredCardItems.filter((item) => !isSoundGenerated(item.originalIndex)).length,
    [filteredCardItems, isSoundGenerated],
  );
  const showGenerateAll = pendingCardCount >= 2;

  // Whether any pending card is an AI-generated source (text-to-audio / TTS) —
  // drives the "Generate all sounds" button's magic-AI icon.
  const hasPendingAiCards = useMemo(
    () => filteredCardItems.some(
      (item) => !isSoundGenerated(item.originalIndex) &&
        (item.originalConfig.type === 'text-to-audio' || item.originalConfig.type === 'text-to-speech' || !item.originalConfig.type),
    ),
    [filteredCardItems, isSoundGenerated],
  );

  // Orchestrate toggle — only shown when pending scenario-derived sound cards exist
  // (orchestration runs in parallel with generation to compile the parametric timeline).
  const hasPendingScenarioCards = useMemo(
    () => filteredCardItems.some(
      (item) => item.originalConfig.scenarioSource && !isSoundGenerated(item.originalIndex),
    ),
    [filteredCardItems, isSoundGenerated],
  );

  // "Re-orchestrate timeline" — shown once a scenario-derived scene is fully
  // generated AND one of the orchestrate-agent inputs has changed since the last
  // orchestration (edited speech lines, copy counts, timestamps, objects, …).
  const hasReorchestratableCards = useMemo(
    () => filteredCardItems.some(
      (item) => isSoundGenerated(item.originalIndex) && !!item.originalConfig.scenarioSource,
    ),
    [filteredCardItems, isSoundGenerated],
  );
  const currentOrchestrateSignature = useMemo(
    () => orchestrateInputsSignature(soundConfigs),
    [soundConfigs],
  );
  // Re-orchestrate only the scene currently shown in the Sounds step: its scenario, or every zone's of a split scene.
  const activeScenarioIds = useMemo(() => {
    const shown = filteredCardItems.find((item) => item.originalConfig.scenarioSource)
      ?.originalConfig.scenarioSource?.scenarioId;
    const parent = visibleParentUsageIndex !== null && visibleParentUsageIndex !== undefined
      ? analysisConfigs[visibleParentUsageIndex]
      : undefined;
    return sceneReorchestrateIds(parent?.type === 'scenario' ? parent : undefined, shown);
  }, [filteredCardItems, visibleParentUsageIndex, analysisConfigs]);

  const showReorchestrate = !isSoundGenerating
    && pendingCardCount === 0
    && hasReorchestratableCards
    && orchestrateBaselineSignature !== null
    && currentOrchestrateSignature !== orchestrateBaselineSignature;

  const handleReorchestrate = useCallback(() => {
    void reorchestrateTimeline(activeScenarioIds);
  }, [reorchestrateTimeline, activeScenarioIds]);

  const footer = (isSoundGenerating || isReorchestrating || showGenerateAll || hasPendingScenarioCards || showReorchestrate) ? (
    <div className="flex flex-col gap-2 pt-2">
      {isSoundGenerating ? (
        /* Progress replaces the generate button while running */
        <GenerateButton
          status="generating"
          progress={soundGenProgressValue}
          statusText={displayProgress}
          onStop={onStopGeneration}
        />
      ) : isReorchestrating ? (
        /* Re-orchestrate shows the same live agent status line (no stop). */
        <GenerateButton
          status="generating"
          progress={soundGenProgressValue || 100}
          statusText={soundGenProgress || 'Re-orchestrating…'}
        />
      ) : (showGenerateAll || showReorchestrate) ? (
        <div className="flex items-stretch gap-2">
          {showGenerateAll && (
            <div className="flex-1">
              <GenerateButton
                status="idle"
                progress={0}
                label="Generate all sounds"
                isAi={hasPendingAiCards}
                disabled={shouldDisableGenerateButton}
                onGenerate={handleGenerateAll}
              />
            </div>
          )}
          {showReorchestrate && (
            <div className="flex-1">
              <HoverTip label="Re-run the orchestrate agent on the edited sounds and rebuild the timeline">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={handleReorchestrate}
                  disabled={isBakingSchedule || isReorchestrating}
                >
                  <span>{(isBakingSchedule || isReorchestrating) ? 'Re-orchestrating…' : 'Re-orchestrate timeline'}</span>
                </button>
              </HoverTip>
            </div>
          )}
        </div>
      ) : null}
      {hasPendingScenarioCards && !isSoundGenerating && (
        <ToggleField
          label="Orchestrate sounds following the scenario"
          checked={orchestrateSoundsEnabled}
          onChange={(checked) => setOrchestrateSoundsEnabled(checked)}
        />
      )}
    </div>
  ) : null;

    const header = (
    <div className="flex flex-col gap-2">
      <div className="text-xs font-medium text-primary">
        Sound cards
      </div>
    </div>
  );

  return (
    // Pointer-down anywhere in the sound cards makes Space drive the card preview
    // (the DAW dock claims it back the same way). display: contents keeps layout.
    <div style={{ display: 'contents' }} onPointerDownCapture={() => setPreferredPlaybackTarget('cardPreview')}>
    <CardSection
      items={filteredCardItems}
      availableTypes={availableTypes}
      emptyMessage="No sounds yet. Click + to add a sound configuration."
      statusLabel="sound"
      addButtonTitle="Add sound"
      onAddItem={handleTypeSelect}
      renderCard={renderCard}
      footer={footer}
      header={header}
      getPendingCount={getPendingCount}
      isRunning={isSoundGenerating}
      expandedIndex={expandedIndex}
      onExpandedIndexChange={handleExpandedIndexChange}
      scrollRequest={focusScrollRequest}
      color="primary"
      onReorder={(from, to) => {
        // CardSection reports positions in the (possibly filtered) list; the
        // store reorders by position in the full soundConfigs array.
        const fromOriginal = filteredCardItems[from]?.originalIndex;
        const toOriginal = filteredCardItems[to]?.originalIndex;
        if (fromOriginal === undefined || toOriginal === undefined) return;
        // Across a group boundary the card joins its new neighbour's group (same interaction = one undo step).
        sceneGroups.applyReorderGroup(from, to);
        handleReorderSoundConfigs(fromOriginal, toOriginal);
      }}
      groupHeaderBefore={sceneGroups.groupHeaderBefore}
      isItemHidden={sceneGroups.isItemHidden}
      onDropAt={sceneGroups.onDropAt}
      summary={sceneSummary}
      renderHeader={renderListHeader ? (addControl) => renderListHeader(sceneFacts, addControl) : undefined}
      onDuplicate={(from, toInsertion) => {
        const fromOriginal = filteredCardItems[from]?.originalIndex;
        if (fromOriginal === undefined) return;
        const toOriginal = toInsertion < filteredCardItems.length
          ? filteredCardItems[toInsertion]?.originalIndex
          : soundConfigs.length;
        if (toOriginal !== undefined) {
          duplicateConfigAt(fromOriginal, toOriginal);
        }
      }}

    />
    </div>
  );
}
