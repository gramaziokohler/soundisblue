'use client';

/** Sidebar section listing the usage cards (text context and scenario) with their config and result content. */

import React, { useMemo, useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Eye } from 'lucide-react';
import { useCanEdit } from '@/hooks/useCanEdit';
import { usePlan } from '@/hooks/usePlan';
import { sceneStartBlock, sceneStartBlockText } from '@/lib/plan/planAccess';
import { planLockText } from '@/lib/plan/planAccess';
import { GenerationCredits } from '@/components/plan/GenerationCredits';
import { useCanReorderScenes } from '@/hooks/useCanReorderScenes';
import { buildSavedVisibilityRows } from '@/utils/savedObjectVisibility';
import type {
  AnalysisConfig,
  AnalysisResult,
  TextAnalysisConfig,
  ScenarioConfig,
  AnalyzeModelConfig,
  AnalysisBaseConfig,
} from '@/types/analysis';
import type { CardTypeOption } from '@/components/ui/CardSection';
import { CARD_TYPE_LABELS } from '@/types/card';
import type { CardType, CustomMenuItem } from '@/types/card';
import { CardSection } from '@/components/ui/CardSection';
import { Card } from '@/components/ui/Card';
import { HoverTip } from '@/components/ui/HoverTip';
import { TextContextContent } from '@/components/layout/sidebar/analysis/TextContextContent';
import { ScenarioContent } from '@/components/layout/sidebar/analysis/ScenarioContent';
import { ScenarioAfterView, getScenarioPipelineStatus } from '@/components/layout/sidebar/analysis/ScenarioContent';
import { ScenarioParcoursToggle } from '@/components/layout/sidebar/analysis/ScenarioResultContent';
import { AnalysisResultContent } from '@/components/layout/sidebar/analysis/AnalysisResultContent';
import { TextResultPreview } from '@/components/layout/sidebar/analysis/TextResultPreview';
import { useAnalysisStore, useAreaDrawingStore, useCardFlowStore, useSoundscapeStore } from '@/store';
import { useServiceVersions } from '@/hooks/useServiceVersions';
import { LLM_MODEL_TO_PROVIDER } from '@/utils/constants';
import { getGenerationRevertPatch, getGenerationSignature, getModifiedGenerationFields, isGenerationDirty } from '@/utils/generationSignature';
import { isZonedScenario, sceneCardCollapsedInfo, sceneCardSteps } from '@/utils/sceneZones';

// ─── Props ────────────────────────────────────────────────────────────────────

export interface UsageSectionProps {
  /** Full analysisConfigs array — section filters internally to usage types */
  analysisConfigs: AnalysisConfig[];
  isRunning: boolean;
  analysisResult: AnalysisResult[];
  hasGlobalModelLoaded?: boolean;
  onAddConfig: (type: CardType) => void;
  onRemoveConfig: (index: number) => void;
  onUpdateConfig: (index: number, updates: Partial<AnalysisConfig>) => void;
  onRun: (index: number) => void;
  onStop: () => void;
  onTogglePromptSelection: (configIndex: number, promptId: string) => void;
  onSendToSoundGeneration: () => void;
  /** Send selected prompts AND advance to step 2 (Sounds). Receives original card index and title. */
  onAdvanceToSounds: (originalIndex: number, title: string) => void;
  /** Controlled expanded original index in analysisConfigs */
  expandedOriginalIndex?: number | null;
  /** Called when the expanded card changes (original index, or null if collapsed) */
  onExpandedOriginalIndexChange?: (originalIndex: number | null) => void;
  /** When set, only show usage cards whose parentContextOriginalIndex matches this value */
  activeContextOriginalIndex?: number | null;
}

const USAGE_CARD_TYPES: CardType[] = ['scenario', 'text', 'freeform'];

/**
 * Small square icon button that relaunches an LLM inference for a card with
 * the same data (new scenario / new sound prompts / refreshed foley+speech).
 */
function RegenerateButton({
  onClick,
  title,
  disabled = false,
}: {
  onClick: () => void;
  title: string;
  disabled?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <HoverTip label={title}>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={title}
        className="flex items-center justify-center transition-colors"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          width: '34px',
          flexShrink: 0,
          border: 'none',
          borderRadius: '6px',
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.5 : 1,
          backgroundColor: hovered
            ? 'color-mix(in srgb, var(--color-primary) 12%, var(--color-on-blue))'
            : 'var(--color-on-blue)',
          color: 'var(--color-primary)',
        }}
      >
        <RefreshCw size={13} />
      </button>
    </HoverTip>
  );
}

// ─── Component ────────────────────────────────────────────────────────────────

export function UsageSection({
  analysisConfigs = [],
  isRunning,
  analysisResult = [],
  onAddConfig,
  onRemoveConfig,
  onUpdateConfig,
  onRun,
  onStop,
  onTogglePromptSelection,
  onSendToSoundGeneration,
  onAdvanceToSounds,
  expandedOriginalIndex,
  onExpandedOriginalIndexChange,
  activeContextOriginalIndex,
}: UsageSectionProps) {
  const canEdit = useCanEdit();
  // Free account: sound prompts outside a scene are locked; a scenario needs a generation left and none running.
  const planAccess = usePlan();
  const { canUseMemberTools } = planAccess;
  const scenarioBlockText = sceneStartBlockText(sceneStartBlock(planAccess));
  const canReorderScenes = useCanReorderScenes();
  // Controlled expansion state: filtered index within usageConfigs
  const [filteredExpandedIndex, setFilteredExpandedIndex] = useState<number | null>(null);
  const serviceVersions = useServiceVersions();
  const llmModel = useSoundscapeStore((s) => s.llmModel);
  const soundConfigs = useSoundscapeStore((s) => s.soundConfigs);
  // Cards analyze concurrently — each card follows only its own run.
  const analyzingConfigIndices = useAnalysisStore((s) => s.analyzingConfigIndices);
  const analysisStatusByIndex = useAnalysisStore((s) => s.analysisStatusByIndex);
  const handleReorderConfigs = useAnalysisStore((s) => s.handleReorderConfigs);
  const duplicateConfigAt = useAnalysisStore((s) => s.duplicateConfigAt);
  const usageAdvanced = useCardFlowStore((s) => s.usageAdvanced);
  const [refreshingScenarioIndex, setRefreshingScenarioIndex] = useState<number | null>(null);

  // Whether a text card's PARENT context is a model-analysis card with a result.
  const textHasParentAnalysis = useCallback(
    (originalIndex: number): boolean => {
      const config = analysisConfigs[originalIndex];
      if (config?.type !== 'text') return false;
      const parentIdx = (config as AnalysisBaseConfig).parentContextOriginalIndex;
      if (parentIdx === undefined) return false;
      const parent = analysisConfigs[parentIdx];
      return (
        parent?.type === 'model-analysis' &&
        !!(parent as AnalyzeModelConfig).analysisResult?.analysisId
      );
    },
    [analysisConfigs],
  );

  // Relaunch foley + speech for a scenario whose sound scene was already sent,
  // replacing the old child scene with the new result (and re-sending to Sounds).
  const handleRefreshScenario = useCallback(
    async (originalIndex: number, title: string) => {
      setRefreshingScenarioIndex(originalIndex);
      try {
        await useAnalysisStore.getState().handleRefreshScenario(originalIndex);
        onAdvanceToSounds(originalIndex, title);
      } finally {
        setRefreshingScenarioIndex(null);
      }
    },
    [onAdvanceToSounds],
  );

  // Re-run the scenarist inference with the same data (new scenario text).
  const handleRegenerateScenario = useCallback(
    async (originalIndex: number) => {
      setRefreshingScenarioIndex(originalIndex);
      try {
        await useAnalysisStore.getState().handleScenarioAnalyze(originalIndex);
      } finally {
        setRefreshingScenarioIndex(null);
      }
    },
    [],
  );

  // Re-run the text-based LLM inference with the same data (new sound prompts).
  const handleRegenerateText = useCallback(
    async (originalIndex: number) => {
      setRefreshingScenarioIndex(originalIndex);
      try {
        await useAnalysisStore.getState().handleRegenerateText(originalIndex);
      } finally {
        setRefreshingScenarioIndex(null);
      }
    },
    [],
  );

  // Kebab rows: save / clear the Object Explorer hide-isolate view of this scene.
  const buildVisibilityMenu = useCallback(
    (config: AnalysisConfig, originalIndex: number): CustomMenuItem[] =>
      buildSavedVisibilityRows({
        saved: config.savedObjectVisibility,
        onSave: (snapshot) => onUpdateConfig(originalIndex, { savedObjectVisibility: snapshot }),
        onClear: () => onUpdateConfig(originalIndex, { savedObjectVisibility: undefined }),
      }).map((row): CustomMenuItem => ({
        key: row.key,
        icon: <Eye className="h-3 w-3" />,
        label: row.label,
        isActive: row.isActive,
        onClick: (e) => { e.stopPropagation(); row.onClick(); },
      })),
    [onUpdateConfig],
  );

  // Restore the inputs of the last generation. A reverted drawn area is mirrored
  // into the area-drawing store, which owns the viewer polygon and placement.
  const handleRevertSettings = useCallback(
    (config: AnalysisConfig, originalIndex: number) => {
      const patch = getGenerationRevertPatch(config);
      if (!patch) return;
      onUpdateConfig(originalIndex, patch as Partial<AnalysisConfig>);
      if ('drawnArea' in patch) {
        const area = patch.drawnArea as TextAnalysisConfig['drawnArea'];
        const areaStore = useAreaDrawingStore.getState();
        if (area) areaStore.finishDrawing(originalIndex, area);
        else areaStore.removeArea(originalIndex);
      }
    },
    [onUpdateConfig],
  );

  // Filter to usage card types only, then by active parent context if set
  // Freeform cards without parentContextOriginalIndex belong to Context, exclude them here.
  const usageConfigs = useMemo(
    () => analysisConfigs.filter((c) => {
      if (!USAGE_CARD_TYPES.includes(c.type as CardType)) return false;
      if (c.type === 'freeform' && (c as AnalysisBaseConfig).parentContextOriginalIndex === undefined) return false;
      if (activeContextOriginalIndex !== null && activeContextOriginalIndex !== undefined) {
        return (c as AnalysisBaseConfig).parentContextOriginalIndex === activeContextOriginalIndex;
      }
      return true;
    }),
    [analysisConfigs, activeContextOriginalIndex],
  );

  // Map from filtered index → original index in analysisConfigs
  const indexMap = useMemo(
    () => usageConfigs.map((uc) => analysisConfigs.indexOf(uc)),
    [usageConfigs, analysisConfigs],
  );

  // Sync controlled expandedOriginalIndex → filtered index for CardSection
  useEffect(() => {
    if (expandedOriginalIndex === undefined) return;
    if (expandedOriginalIndex === null) {
      setFilteredExpandedIndex(null);
    } else {
      const fi = indexMap.indexOf(expandedOriginalIndex);
      setFilteredExpandedIndex(fi >= 0 ? fi : null);
    }
  }, [expandedOriginalIndex, indexMap]);

  // Auto-expand newly added usage cards; auto-advance for freeform cards
  // Initialize to current length so existing cards don't re-trigger auto-advance on remount
  const prevUsageLength = useRef(usageConfigs.length);
  useEffect(() => {
    if (usageConfigs.length > prevUsageLength.current) {
      const lastFi = usageConfigs.length - 1;
      const originalIndex = indexMap[lastFi];
      const newConfig = usageConfigs[lastFi];

      if (newConfig?.type === 'freeform') {
        // Skip expansion — jump straight to Sounds step
        const name = newConfig.display_name || 'Untitled usage';
        if (originalIndex !== undefined) onAdvanceToSounds(originalIndex, name);
      } else {
        setFilteredExpandedIndex(lastFi);
        if (originalIndex !== undefined) onExpandedOriginalIndexChange?.(originalIndex);
      }
    }
    prevUsageLength.current = usageConfigs.length;
  }, [usageConfigs.length, indexMap, onExpandedOriginalIndexChange, onAdvanceToSounds]);

  const handleCardSectionExpandedChange = useCallback(
    (fi: number | null) => {
      setFilteredExpandedIndex(fi);
      const originalIndex = fi !== null ? (indexMap[fi] ?? null) : null;
      onExpandedOriginalIndexChange?.(originalIndex);
    },
    [indexMap, onExpandedOriginalIndexChange],
  );

  // Track scenario cards pending auto-send (foley started, waiting for completion)
  const pendingAutoSendRef = useRef<Set<number>>(new Set());

  // When foleyResult arrives for a pending scenario, auto-send and advance
  useEffect(() => {
    const pending = pendingAutoSendRef.current;
    if (pending.size === 0) return;
    for (const originalIndex of [...pending]) {
      const config = analysisConfigs[originalIndex];
      if (config?.type !== 'scenario') continue;
      const sc = config as ScenarioConfig;
      // A split scene: foley done in every zone.
      const steps = sceneCardSteps(sc);
      if (!steps.foleyDone) continue;
      // Wait until foley streaming finishes — foleyResult is set incrementally during streaming
      if (analyzingConfigIndices.has(originalIndex)) {
        console.log('[UsageSection] Foley streaming in progress for config', originalIndex, '— deferring auto-send');
        continue;
      }
      pending.delete(originalIndex);
      const soundCount = steps.foleyCount;
      console.log('[UsageSection] Auto-advancing to Sounds for config', originalIndex, 'with', soundCount, 'sounds, selectedKeys:', sc.selectedFoleyKeys?.length ?? 0);
      const scenarioTitle =
        sc.scenarioResult?.scenarios?.[0]?.title ||
        config.display_name ||
        CARD_TYPE_LABELS['scenario'] ||
        'Scenario';
      // onAdvanceToSounds → handleUsageSendToSounds → props.onSendToSoundGeneration(originalIndex)
      // Do NOT call onSendToSoundGeneration() separately — it would push all configs unfiltered
      onAdvanceToSounds(originalIndex, scenarioTitle);
    }
  }, [analysisConfigs, analyzingConfigIndices, onAdvanceToSounds]);

  // Check if config has result (for floating action visibility)
  // afterContent for cards
  const getAfterContent = useCallback(
    (config: AnalysisConfig, originalIndex: number) => {
      if (config.type === 'scenario') {
        const sc = config as ScenarioConfig;
        if (sc.scenarioResult || sc.foleyResult) {
          return <ScenarioAfterView config={sc} index={originalIndex} />;
        }
        return null;
      }
      // Text cards: show analysis result prompts if any
      const result = analysisResult.find((r) => r.configIndex === originalIndex);
      if (!result) return null;
      return (
        <div className="card-stack">
          <TextResultPreview configIndex={originalIndex} prompts={result.prompts} />
          <AnalysisResultContent
            analysisResult={result}
            onTogglePromptSelection={onTogglePromptSelection}
            onSetAllPromptsSelected={useAnalysisStore.getState().handleSetAllPromptsSelected}
          />
        </div>
      );
    },
    [analysisResult],
  );

  const hasResult = useCallback(
    (originalIndex: number): boolean => {
      const config = analysisConfigs[originalIndex];
      if (config?.type === 'scenario') {
        // For scenario: "has result" means the scenario exists (a split scene: every zone has its scenario)
        return sceneCardSteps(config as ScenarioConfig).scenarioDone;
      }
      return analysisResult.some((r) => r.configIndex === originalIndex);
    },
    [analysisResult, analysisConfigs],
  );

  const getCollapsedInfo = useCallback(
    (config: AnalysisConfig, originalIndex: number): string => {
      if (config.type === 'scenario') return sceneCardCollapsedInfo(config as ScenarioConfig);
      const result = analysisResult.find((r) => r.configIndex === originalIndex);
      if (result) {
        const selectedCount = result.prompts.filter((p) => p.selected).length;
        return `(${selectedCount} selected prompt${selectedCount !== 1 ? 's' : ''})`;
      }
      return '';
    },
    [analysisResult],
  );

  // Wrap onAddConfig to tag new cards with the active parent context index
  const handleAddConfig = useCallback((type: CardType) => {
    const nextIndex = analysisConfigs.length; // new card will be appended at this index
    onAddConfig(type);
    if (type === 'freeform') {
      onUpdateConfig(nextIndex, { display_name: 'Untitled usage' } as Partial<AnalysisConfig>);
    }
    if (activeContextOriginalIndex !== null && activeContextOriginalIndex !== undefined) {
      onUpdateConfig(nextIndex, { parentContextOriginalIndex: activeContextOriginalIndex });
    }
  }, [analysisConfigs.length, onAddConfig, onUpdateConfig, activeContextOriginalIndex]);

  const availableTypes: CardTypeOption[] = useMemo(
    () => [
      { type: 'scenario', label: CARD_TYPE_LABELS['scenario'], enabled: true },
      {
        type: 'text',
        label: CARD_TYPE_LABELS['text'],
        enabled: canUseMemberTools,
        disabledTooltip: planLockText('singlePrompt'),
      },
      { type: 'freeform', label: 'Placeholder usage', enabled: true },
    ],
    [canUseMemberTools],
  );

  const getBeforeContent = useCallback(
    (config: AnalysisConfig, originalIndex: number) => {
      switch (config.type) {
        case 'text':
          return (
            <TextContextContent
              config={config as TextAnalysisConfig}
              index={originalIndex}
              isAnalyzing={analyzingConfigIndices.has(originalIndex)}
              onUpdateConfig={onUpdateConfig}
            />
          );
        case 'scenario':
          return (
            <ScenarioContent
              config={config as ScenarioConfig}
              index={originalIndex}
              isAnalyzing={analyzingConfigIndices.has(originalIndex)}
              onUpdateConfig={onUpdateConfig}
            />
          );
        case 'freeform': {
          const childSounds = soundConfigs.filter(
            (s) => s.parentUsageOriginalIndex === originalIndex,
          );
          return (
            <div className="text-xs text-secondary-hover card-stack">
              {childSounds.length === 0 ? (
                <p>No sounds linked. Click &quot;Go to Sounds&quot; to create sounds for this usage.</p>
              ) : (
                <>
                  <p className="font-medium text-foreground">Linked sounds:</p>
                  <ul className="card-stack--tight">
                    {childSounds.map((s, i) => (
                      <li key={i} className="flex items-center gap-1">
                        <span>•</span>
                        <span>{s.display_name || s.prompt || `Sound ${i + 1}`}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          );
        }
        default:
          return null;
      }
    },
    [analyzingConfigIndices, onUpdateConfig, soundConfigs],
  );

  const getCardVersion = useCallback(
    (config: AnalysisConfig): string | undefined => {
      if (!serviceVersions) return undefined;
      if (config.type === 'text' || config.type === 'scenario') {
        const providers = serviceVersions.llm_providers;
        const providerKey = LLM_MODEL_TO_PROVIDER[llmModel] ?? 'google';
        const p = providers?.[providerKey as keyof typeof providers];
        if (!p) return undefined;
        return p.installed
          ? `${p.name} ${p.version ?? ''}`.trim()
          : `${p.name} (not installed)`;
      }
      return undefined;
    },
    [serviceVersions, llmModel],
  );

  const getPendingCount = useCallback(
    (items: AnalysisConfig[]) => items.length - analysisResult.length,
    [analysisResult.length],
  );

  const renderCard = useCallback(
    (
      config: AnalysisConfig,
      filteredIndex: number,
      isExpanded: boolean,
      onToggleExpand: (index: number) => void,
    ) => {
      const originalIndex = indexMap[filteredIndex] ?? filteredIndex;
      const configHasResult = hasResult(originalIndex);
      const scenarioTitle =
        config.type === 'scenario'
          ? (config as ScenarioConfig).scenarioResult?.scenarios?.[0]?.title
          : null;
      const title = config.display_name || scenarioTitle || CARD_TYPE_LABELS[config.type as CardType] || 'Card';

      // Done-state continue action per card type (idle → run button, done → continue)
      let doneActionLabel: string | undefined;
      let onDoneAction: (() => void) | undefined;

      if (config.type === 'scenario') {
        const sc = config as ScenarioConfig;
        // A split scene reads its zones (handleAnalyze / "Send to sounds" take the zoned path for it).
        const steps = sceneCardSteps(sc);
        const isFoleyLoading =
          analyzingConfigIndices.has(originalIndex) &&
          steps.scenarioDone &&
          !steps.foleyDone;
        const sentToSounds = usageAdvanced.has(originalIndex);
        const childSoundCount = soundConfigs.filter(
          (s) => s.parentUsageOriginalIndex === originalIndex,
        ).length;

        if (steps.foleyDone) {
          // Foley complete → "Send to sounds" before the first send; once the
          // child sound scene exists, "Go to sounds (N)" jumps to it.
          doneActionLabel = sentToSounds
            ? `Go to sounds (${childSoundCount})`
            : 'Send to sounds';
          onDoneAction = () => {
            // onAdvanceToSounds → handleUsageSendToSounds → pushes only this card's sounds
            onAdvanceToSounds(originalIndex, title);
          };
        } else if (steps.scenarioDone) {
          // Scenario generated, no foley yet → run foley (auto-chains to send)
          doneActionLabel = 'Send to sounds';
          onDoneAction = () => {
            if (!isFoleyLoading) {
              pendingAutoSendRef.current.add(originalIndex);
              onRun(originalIndex);
            }
          };
        }
      } else if (config.type === 'text') {
        const result = analysisResult.find((r) => r.configIndex === originalIndex);
        if (result) {
          const selectedCount = result.prompts.filter((p) => p.selected).length;
          doneActionLabel = selectedCount > 0 ? 'Send to sounds' : 'Select prompts to send';
          onDoneAction = () => {
            // onAdvanceToSounds → handleUsageSendToSounds → pushes only this card's sounds
            onAdvanceToSounds(originalIndex, title);
          };
        }
      }

      const isRegenerable = getGenerationSignature(config) !== null;

      // Scenario action button label
      let actionButtonLabel = 'Generate Sound Prompts';
      if (config.type === 'scenario') {
        actionButtonLabel = 'Generate Scenario';
      } else if (config.type === 'freeform') {
        actionButtonLabel = 'Go to Sounds';
      }

      const cardAnalyzing = analyzingConfigIndices.has(originalIndex);
      const cardStatus = analysisStatusByIndex[originalIndex];
      const card = (
        <Card
          config={config}
          index={filteredIndex}
          isExpanded={isExpanded}
          hasResult={configHasResult}
          result={undefined}
          isRunning={refreshingScenarioIndex === originalIndex || cardAnalyzing}
          status={
            cardAnalyzing
              ? config.type === 'scenario'
                ? getScenarioPipelineStatus(
                    config as ScenarioConfig,
                    true,
                    cardStatus?.status ?? '',
                    cardStatus?.progress ?? 0,
                  ).status
                : cardStatus?.status ?? ''
              : undefined
          }
          progress={
            config.type === 'scenario'
              ? getScenarioPipelineStatus(
                  config as ScenarioConfig,
                  cardAnalyzing,
                  cardAnalyzing ? cardStatus?.status ?? '' : undefined,
                  cardStatus?.progress ?? 0,
                ).progress
              : cardStatus?.progress ?? 0
          }
          collapsedInfo={getCollapsedInfo(config, originalIndex)}
          defaultName={
            config.type === 'scenario'
              ? ((config as ScenarioConfig).scenarioResult?.scenarios?.[0]?.title ?? undefined)
              : undefined
          }
          showIndex={true}
          canRemove={true}
          closeButtonTitle="Remove"
          onToggleExpand={(i) => onToggleExpand(i)}
          onUpdateConfig={(_i, updates) => onUpdateConfig(originalIndex, updates)}
          onRemove={() => onRemoveConfig(originalIndex)}
          customButtons={canEdit ? buildVisibilityMenu(config, originalIndex) : undefined}
          error={config.error || null}
          onDismissError={() => onUpdateConfig(originalIndex, { error: null })}
          beforeContent={getBeforeContent(config, originalIndex)}
          afterContent={getAfterContent(config, originalIndex)}
          // Text / scenario: pending editors stay editable once generated; an edit surfaces "Regenerate"
          settingsContent={isRegenerable && configHasResult ? getBeforeContent(config, originalIndex) : undefined}
          settingsDirty={configHasResult && isGenerationDirty(config)}
          onRevertSettings={isRegenerable ? () => handleRevertSettings(config, originalIndex) : undefined}
          modifiedSettings={isRegenerable && configHasResult ? getModifiedGenerationFields(config) : undefined}
          onRegenerate={
            // A split scene's zones are re-run from the Simple-mode workflow, not by the single-scene scenarist.
            config.type === 'scenario' && scenarioBlockText === null && !isZonedScenario(config as ScenarioConfig)
              ? () => handleRegenerateScenario(originalIndex)
              : config.type === 'text' && canUseMemberTools ? () => handleRegenerateText(originalIndex)
              : undefined
          }
          onRun={config.type === 'freeform' ? async () => onAdvanceToSounds(originalIndex, title) : async () => onRun(originalIndex)}
          onCancel={onStop}
          actionButtonLabel={actionButtonLabel}
          actionIsAi={config.type === 'scenario' || config.type === 'text'}
          actionButtonDisabled={
            (config.type === 'text' && !canUseMemberTools) ||
            (config.type === 'scenario' && scenarioBlockText !== null) ||
            (config.type === 'text' &&
              !(config as TextAnalysisConfig).textInput.trim() &&
              !((config as TextAnalysisConfig).useAnalysisResult && textHasParentAnalysis(originalIndex)))
          }
          actionButtonDisabledReason={
            config.type === 'text' && !canUseMemberTools
              ? planLockText('singlePrompt')
              : config.type === 'scenario' && scenarioBlockText !== null
              ? scenarioBlockText
              : config.type === 'text' &&
                !(config as TextAnalysisConfig).textInput.trim() &&
                !((config as TextAnalysisConfig).useAnalysisResult && textHasParentAnalysis(originalIndex))
              ? 'Please enter a text description'
              : undefined
          }
          doneActionLabel={doneActionLabel}
          onDoneAction={onDoneAction}
          footerSuffix={
            config.type === 'scenario' && (config as ScenarioConfig).scenarioResult ? (
              <div className="flex gap-1">
                <RegenerateButton
                  title={scenarioBlockText ?? 'Regenerate scenario with the same data'}
                  onClick={() => handleRegenerateScenario(originalIndex)}
                  disabled={cardAnalyzing || scenarioBlockText !== null}
                />
                {(config as ScenarioConfig).foleyResult && usageAdvanced.has(originalIndex) ? (
                  <RegenerateButton
                    title="Regenerate foley + speech and replace the sound scene"
                    onClick={() => handleRefreshScenario(originalIndex, title)}
                  />
                ) : null}
              </div>
            ) : config.type === 'text' && configHasResult ? (
              <RegenerateButton
                title={canUseMemberTools ? 'Regenerate sound prompts with the same data' : planLockText('singlePrompt')}
                onClick={() => handleRegenerateText(originalIndex)}
                disabled={cardAnalyzing || !canUseMemberTools}
              />
            ) : undefined
          }
          color="primary"
          version={getCardVersion(config)}
          beforeSettingsSummary={
            config.type === 'scenario' && (config as ScenarioConfig).scenarioResult
              ? <ScenarioParcoursToggle />
              : undefined
          }
        />
      );

      return card;
    },
    [
      indexMap,
      hasResult,
      getCollapsedInfo,
      analyzingConfigIndices,
      analysisStatusByIndex,
      analysisResult,
      getBeforeContent,
      getAfterContent,
      getCardVersion,
      onUpdateConfig,
      onRemoveConfig,
      onRun,
      onStop,
      onSendToSoundGeneration,
      onAdvanceToSounds,
      soundConfigs,
      usageAdvanced,
      refreshingScenarioIndex,
      handleRefreshScenario,
      handleRegenerateScenario,
      handleRegenerateText,
      handleRevertSettings,
      textHasParentAnalysis,
      canUseMemberTools,
      scenarioBlockText,
    ],
  );

  const header = (
    <div className="flex flex-col gap-1">
      <div className="text-xs font-medium text-primary">Usage cards</div>
      <GenerationCredits />
    </div>
  );

  return (
    <CardSection
      items={usageConfigs}
      availableTypes={availableTypes}
      emptyMessage="No usage cards yet. Add a scenario or typology card, or choose 'Skip usage' to go straight to sounds."
      statusLabel="usage"
      addButtonTitle="Add usage card"
      onAddItem={handleAddConfig}
      renderCard={renderCard}
      header={header}
      getPendingCount={getPendingCount}
      isRunning={isRunning}
      color="primary"
      expandedIndex={filteredExpandedIndex}
      onExpandedIndexChange={handleCardSectionExpandedChange}
      // Scene order is pinned while a scene runs or a card is analyzing (raw-index job records).
      onReorder={canReorderScenes ? (from, to) => {
        const fromOriginal = indexMap[from];
        const toOriginal = indexMap[to];
        if (fromOriginal !== undefined && toOriginal !== undefined) {
          handleReorderConfigs(fromOriginal, toOriginal);
        }
      } : undefined}
      onDuplicate={(from, toInsertion) => {
        const fromOriginal = indexMap[from];
        const toOriginal = toInsertion < indexMap.length ? indexMap[toInsertion] : analysisConfigs.length;
        if (fromOriginal !== undefined && toOriginal !== undefined) {
          duplicateConfigAt(fromOriginal, toOriginal);
        }
      }}
    />
  );
}
