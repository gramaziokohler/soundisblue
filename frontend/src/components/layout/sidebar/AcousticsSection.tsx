/**
 * AcousticsSection Component
 *
 * Main container for acoustic simulations.
 * Consolidated architecture using CardSection and Card components.
 * Manages simulation configurations, material assignments, and execution.
 *
 * Simulation execution is delegated to individual hooks:
 * - usePyroomAcousticsSimulation for Pyroomacoustics simulations
 * - runPffdtdSimulation (acoustics/runPffdtdSimulation.ts) for wave-based (PFFDTD) simulations
 * 
 * ARCHITECTURE:
 *   AcousticsSection.tsx (orchestration layer)
  ├── useAcousticsMaterials() - loads Pyroom materials
  ├── SimulationSetupContent - renders Pyroom / PFFDTD settings
  │   └── PyroomAcousticsSimulationSettings
  ├── SimulationSummaryBar - footer count dots (left of Start Simulation)
  ├── ResonanceContent
  └── SimulationResultContent
 */

'use client';

import { GA_ENGINE } from '@/utils/constants';
import { progressLanesFromPartial } from '@/utils/progressLanes';
import { useHybridRoomEstimate } from '@/hooks/useHybridRoomEstimate';
import { hybridRoomForRun, lastRunSchroederHz } from '@/lib/acoustics/hybrid';
import { settingsForWaveOption } from '@/lib/acoustics/hybrid-wave-fit';
import type { HybridWaveOption } from '@/types/acoustics';
import { resolveEngine } from '@/lib/acoustics/geometric-engine';
import { isEngineSimulation, isGeometricSimulation, materialColumnsType } from '@/types/acoustics';
import { useAcousticPathsStore, useDirectivityStore } from '@/store';
import { runHybridSimulation } from './acoustics/runHybridSimulation';
import { useCanEdit } from '@/hooks/useCanEdit';
import { useDocHelp } from '@/hooks/useDocHelp';
import { createMoveIndexMapper, remapIndexKeyedRecord, remapNullableIndex } from '@/utils/cardIndexRemap';
import { useShareLinkedSimulations } from '@/hooks/useShareLinkedSimulations';
import React, { useCallback, useEffect, useState, useRef, useMemo } from 'react';
import { Power, ChevronDown, ChevronRight, Eye, Copy, BarChart3 } from 'lucide-react';
import { CardSection, type CardTypeOption } from '@/components/ui/CardSection';
import { Card } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { HoverTip } from '@/components/ui/HoverTip';
import { Bubble, BubbleAddButton, BubbleHeading } from '@/components/ui/Bubble';
import { SimulationTypeIcon } from '@/components/ui/BubbleIcons';
import { BubbleLink, bubbleAnchorId, bubblePanelId } from '@/components/ui/BubbleLink';
import { ContextMenu } from '@/components/ui/ContextMenu';
import { CardContextMenu } from '@/components/ui/CardContextMenu';
import { buildSavedVisibilityRows } from '@/utils/savedObjectVisibility';
import { buildCopyMaterialsRows } from '@/utils/copyMaterialAssignments';
import { useDismissOnSceneClick } from '@/hooks/useDismissOnSceneClick';
import { useOnFloatingPanelsCollapse } from '@/hooks/useOnFloatingPanelsCollapse';
import { useBubbleColumnSpace } from '@/hooks/useBubbleColumnSpace';
import { useBubbleFrontLayer } from '@/hooks/useBubbleFrontLayer';
import { BubbleScrollColumn } from '@/components/ui/BubbleScrollColumn';
import { RangeSlider } from '@/components/ui/RangeSlider';
import { ToggleField } from '@/components/ui/ToggleField';
import { apiService, isLegacyJobTerminal } from '@/services/api';
import { CARD_TYPE_LABELS } from '@/types/card';
import { useSpeckleStore, useAcousticsSimulationStore, useReceiversStore, useGridListenersStore, useAudioControlsStore, useSoundscapeStore, useAcousticLayerStore, useRightSidebarStore, notifyError, runWithoutUndo } from '@/store';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
import { useUIStore } from '@/store/uiStore';
import { useSimulationPreflightStore, usePffdtdVisualsStore, type RunPreflightArgs } from '@/store';
import { useModelVersionStore } from '@/store';
import { SimulationOutdatedNotice } from '@/components/layout/sidebar/acoustics/SimulationOutdatedNotice';
import { SimulationVersionBadge } from '@/components/layout/sidebar/acoustics/SimulationVersionBadge';
import { SimulationSolveTime } from '@/components/layout/sidebar/acoustics/SimulationSolveTime';
import { SimulationSettingsRecap } from '@/components/layout/sidebar/acoustics/SimulationSettingsRecap';
import { buildCardGeometryRequest, simulationRequestSignature, simulationSourceSnapshot, type BuildResult } from '@/utils/simulationRequest';
import type { SimulationEngine } from '@/types/simulationPreflight';

// Content Components
import { ResonanceContent } from '@/components/layout/sidebar/acoustics/ResonanceContent';
import {
  SimulationResultContent,
  getSimulationResultCollapsedInfo,
} from '@/components/layout/sidebar/acoustics/SimulationResultContent';
import { PffdtdRunProblems } from '@/components/layout/sidebar/acoustics/PffdtdRunProblems';
import { SimulationSetupContent } from '@/components/layout/sidebar/acoustics/SimulationSetupContent';
import { HybridRerunPrompt, HybridRunStep, HybridStepBar, type HybridStep } from '@/components/layout/sidebar/acoustics/HybridSteps';
import { HybridCheckPanel } from '@/components/layout/sidebar/acoustics/HybridCheckPanel';
import { hybridVoxelGrid, hybridWaveGpuWarning } from '@/lib/acoustics/crossover-band';
import { useAcousticRegionBounds } from '@/hooks/useAcousticRegionBounds';
import { usePffdtdGpuMemory } from '@/hooks/usePffdtdGpuMemory';
import type { PreflightPanelControl } from '@/components/layout/sidebar/acoustics/SimulationPreflightPanel';
import { SimulationSummaryBar } from '@/components/layout/sidebar/acoustics/SimulationSummaryBar';
import { runPffdtdSimulation } from '@/components/layout/sidebar/acoustics/runPffdtdSimulation';
import { SpeckleSurfaceMaterialsSection } from '@/components/acoustics/SpeckleSurfaceMaterialsSection';

// Hooks
import { useAcousticsMaterials } from '@/hooks/useAcousticsMaterials';
import { useAvailableAcousticMaterials } from '@/hooks/useAvailableAcousticMaterials';
import { useAutoHideUnassignedObjects } from '@/hooks/useAutoHideUnassignedObjects';
import { usePffdtdStatus } from '@/hooks/usePffdtdStatus';
// Utils
import {
  importPyroomIRFiles,
  buildSimulationResultsText,
} from '@/utils/acousticMetrics';

// Types
import type {
  SimulationConfig,
  AcousticSimulationMode,
  PyroomAcousticsSimulationConfig,
  PffdtdSimulationConfig,
  HybridSimulationConfig,
  GridListenerSnapshot,
} from '@/types/acoustics';
import type { CardType, CustomMenuItem } from '@/types/card';
import type {
  MeshGeometry,
  EntityData,
  SoundEvent,
  GridListenerData,
} from '@/types';
import type {
  ImpulseResponseMetadata,
  AuralizationConfig
} from '@/types/audio';
import type {
  SelectedGeometry,
  AcousticMaterial
} from '@/types/materials';
import type { AudioRenderingMode } from '@/components/audio/AudioRenderingModeSelector';

// Constants
import {
  MAX_FACES_FOR_LAYER_AUTO_EXCLUDE,
  IMPULSE_RESPONSE,
  SIMULATION_POSITION_MATCH_THRESHOLD,
  SIMULATION_STATUS_MISS_TOLERANCE,
  RESONANCE_AUDIO,
  SIMPLE_MODE,
  COPY_MATERIALS,
  BAND_CHART,
} from '@/utils/constants';
import { comparisonCardName, isComparableConfig } from '@/lib/acoustics/band-comparison';
import { groupSimulationSources } from '@/utils/positionKey';
import { audibleSoundsInScene } from '@/lib/audio/utils/mute-solo';
import { useServiceVersions } from '@/hooks/useServiceVersions';
import { logSimulationLaunch, logSimulationResult } from '@/lib/study/simulationEvents';
import { recordInflightJob, removeInflightJob, claimSimulationResult, releaseSimulationResult } from '@/lib/job-tracker';
import { EMPTY_IR_IMPORT, gridHeatmapsOf } from '@/lib/acoustics/grid-heatmap';
import { captureGenerationSignature, getGenerationRevertPatch, getGenerationSignature, getModifiedGenerationFields, isGenerationDirty } from '@/utils/generationSignature';

interface AcousticsSectionProps {
  // IR Library props
  onSelectIRFromLibrary: (irMetadata: ImpulseResponseMetadata) => Promise<void>;
  onClearIR: () => void;
  selectedIRId: string | null;
  auralizationConfig: AuralizationConfig;

  // Audio Orchestrator props
  audioRenderingMode?: AudioRenderingMode;
  onAudioRenderingModeChange?: (mode: AudioRenderingMode) => void;

  // Material Assignment props
  modelEntities?: EntityData[];
  modelType?: '3dm' | 'obj' | 'ifc' | null;
  geometryData?: MeshGeometry | null;
  selectedGeometry?: SelectedGeometry | null;
  onSelectGeometry?: (selection: SelectedGeometry | null) => void;
  onHoverGeometry?: (selection: SelectedGeometry | null) => void;
  onAssignMaterial?: (selection: SelectedGeometry, material: AcousticMaterial | null) => void;

  // Simulation props
  modelFile?: File | null;
  speckleData?: { model_id: string; version_id: string; object_id: string; url: string; auth_token?: string } | null;
  soundscapeData?: SoundEvent[] | null;
  onIRImported?: () => void;
  irRefreshTrigger?: number;

  // Simulation state (passed from page/hook)
  simulationConfigs?: SimulationConfig[];
  activeSimulationIndex?: number | null;
  onAddSimulationConfig?: (mode: AcousticSimulationMode) => void;
  onRemoveSimulationConfig?: (index: number) => void;
  onUpdateSimulationConfig?: (index: number, updates: Partial<SimulationConfig>) => void;
  onSetActiveSimulation?: (index: number | null) => void;
  onUpdateSimulationName?: (index: number, name: string) => void;

  // IR hover line visualization
  onIRHover?: (sourceId: string | null, receiverId: string | null) => void;

  // Navigate to receiver in 3D view
  onGoToReceiver?: (receiverId: string) => void;

  // Increments when FPS mode exits — used to clear the active listener border
  fpsExitTrigger?: number;

  // True while the user is inside FPS (first-person) listener mode
  isFPSModeActive?: boolean;

  // When set, scrolls to and highlights the corresponding IR group in the simulation card
  forcedActiveGroupId?: string | null;

  // World Tree (Special for Speckle)
  worldTree?: any;

  // Import-IRs advanced settings
  onIRGainChange?: (index: number, gainOffset: number) => void;
  onIRNormalizeChange?: (index: number, enabled: boolean) => void;

  /**
   * `section` (default) = card list in the right sidebar. `bubbles` = Simple-mode
   * floating column of simulation bubbles + one floating card panel. Same
   * component instance either way, so polling / auralization logic never remounts.
   */
  presentation?: 'section' | 'bubbles';
}

/** Column label row height above the first simulation bubble (px). */
const BUBBLE_LABEL_HEIGHT = SIMPLE_MODE.HEADING_HEIGHT;
/** BubbleLink ids for the simulation column. */
const SIM_LINK_COLUMN = 'simulation';

/** Stable empty assignments (a fresh `{}` per render would re-run the auto-hide sync). */
const NO_SAVED_ASSIGNMENTS: Record<string, string> = {};

/**
 * Snapshot the active (non-hidden) grid listener configs exactly as they are at
 * simulation time. Stored in `simulationPositions.gridListeners` so the grid's
 * x/y/z spacing, zOffset, bounding box and linked objects can be restored later.
 */
function buildGridListenerSnapshot(gridListeners: GridListenerData[]): GridListenerSnapshot[] {
  return gridListeners
    .filter((g) => !g.hiddenForSimulation)
    .map((g) => ({
      id: g.id,
      name: g.name,
      xSpacing: g.xSpacing,
      ySpacing: g.ySpacing,
      zOffset: g.zOffset,
      selectedObjectIds: g.selectedObjectIds,
      boundingBox: g.boundingBox,
      points: g.points,
    }));
}

/**
 * Trimmed IR-gain offset range for an import-irs card.
 *
 * The gain slider adds a flat offset to every assigned IR's peak. For a peak `p`
 * the offset mutes at `-p` and clips at `1-p`, so the safe range is the
 * intersection across all assigned IRs: `[max(-minPeak), min(1-maxPeak)]`.
 * With normalization on every effective peak becomes 1, collapsing the range to [-1, 0].
 */
function computeIRGainSafeRange(
  mapping: Record<string, Record<string, ImpulseResponseMetadata>> | undefined,
  reportedPeaks: Record<string, number> | undefined,
  normalizeEnabled: boolean,
): { lo: number; hi: number; hasPeaks: boolean } {
  const peaks: number[] = [];
  if (mapping) {
    const seen = new Set<string>();
    for (const receiverMap of Object.values(mapping)) {
      for (const meta of Object.values(receiverMap)) {
        if (!meta || seen.has(meta.id)) continue;
        seen.add(meta.id);
        const metaPeak = (meta as any).peak_amplitude ?? (meta as any).peakAmplitude;
        const p = (typeof metaPeak === 'number' && metaPeak > 0) ? metaPeak : reportedPeaks?.[meta.id];
        if (typeof p === 'number' && Number.isFinite(p) && p > 0) peaks.push(p);
      }
    }
  }
  const effectivePeaks = peaks.map((p) =>
    (normalizeEnabled && p > IMPULSE_RESPONSE.MIN_AMPLITUDE_THRESHOLD)
      ? IMPULSE_RESPONSE.NORMALIZATION_SCALE
      : p
  );
  if (effectivePeaks.length === 0) {
    return { lo: IMPULSE_RESPONSE.GAIN_OFFSET_MIN, hi: IMPULSE_RESPONSE.GAIN_OFFSET_MAX, hasPeaks: false };
  }
  const loRaw = Math.max(IMPULSE_RESPONSE.GAIN_OFFSET_MIN, -Math.min(...effectivePeaks));
  const hiRaw = Math.min(IMPULSE_RESPONSE.GAIN_OFFSET_MAX, 1 - Math.max(...effectivePeaks));
  return { lo: Math.min(loRaw, hiRaw), hi: Math.max(loRaw, hiRaw), hasPeaks: true };
}

export function AcousticsSection(props: AcousticsSectionProps) {
  // Share view: simulations can only be powered on/off and inspected.
  const canEdit = useCanEdit();
  const {
    onSelectIRFromLibrary,
    onClearIR,
    selectedIRId,
    auralizationConfig,
    audioRenderingMode = 'anechoic',
    onAudioRenderingModeChange,
    modelEntities = [],
    geometryData,
    modelFile,
    speckleData,
    soundscapeData,
    onIRImported,
    irRefreshTrigger = 0,
    simulationConfigs = [],
    activeSimulationIndex = null,
    onAddSimulationConfig,
    onRemoveSimulationConfig,
    onUpdateSimulationConfig,
    onSetActiveSimulation,
    worldTree: propWorldTree,
    onGoToReceiver,
    fpsExitTrigger,
    isFPSModeActive = false,
    forcedActiveGroupId,
    onIRGainChange,
    onIRNormalizeChange,
    presentation = 'section',
  } = props;

  // ==========================================================================
  // Hooks & State
  // ==========================================================================

  const serviceVersions = useServiceVersions();
  const activeResonanceIds = useAcousticsSimulationStore((s) => s.activeResonanceIds);
  const hasActiveResonance = activeResonanceIds.length > 0;

  const powerOnResonance = useCallback((id: string) => {
    const { activeResonanceIds: ids, toggleResonanceActive } = useAcousticsSimulationStore.getState();
    if (!ids.includes(id)) toggleResonanceActive(id);
  }, []);

  const filteringEnabled = useSpeckleStore((s) => s.filteringEnabled);
  const viewMode = useSpeckleStore((s) => s.viewMode);
  const worldTreeVersion = useSpeckleStore((s) => s.worldTreeVersion);
  const { getViewerRef, clearMaterialColors, setViewMode } = useSpeckleStore.getState();
  const handleReorderSimulationConfigs = useAcousticsSimulationStore((s) => s.handleReorderConfigs);
  const duplicateConfigAt = useAcousticsSimulationStore((s) => s.duplicateConfigAt);
  // Read here so the card menu's comparison checkmarks follow the store.
  const comparisonByConfig = useAcousticsSimulationStore((s) => s.comparisonByConfig);
  const viewerRef = useMemo<{ current: any }>(() => ({ get current() { return getViewerRef(); } }), [getViewerRef]);

  // Read listeners/receivers from global store (no longer passed as props)
  const receivers = useReceiversStore((s) => s.receivers);
  const updateReceiverPosition = useReceiversStore((s) => s.updateReceiverPosition);
  const gridListeners = useGridListenersStore((s) => s.gridListeners);
  const setGridListenerBounds = useGridListenersStore((s) => s.setGridListenerBounds);
  const updateGridListener = useGridListenersStore((s) => s.updateGridListener);
  const updateSoundPosition = useSoundscapeStore((s) => s.updateSoundPosition);

  // Active sound parent index from UIStore (controls which sound section is active)
  const activeSoundParentIndex = useUIStore((s) => s.activeSoundParentIndex);
  // Home stage (no model) — ray-tracing simulation is disabled there.
  const isSandbox = useUIStore((s) => !s.globalSpeckleData);
  const soundConfigsFromStore = useSoundscapeStore((s) => s.soundConfigs);

  // Per-card IR peak amplitudes reported by ImpulseResponseUpload (decoded-buffer fallback
  // for IRs whose backend metadata lacks peak_amplitude). Keyed by config index.
  const [irPeaksByCard, setIrPeaksByCard] = useState<Record<number, Record<string, number>>>({});
  const handleIRPeaksChange = useCallback((configIndex: number, peaks: Record<string, number>) => {
    setIrPeaksByCard((prev) => {
      const current = prev[configIndex];
      if (current) {
        const same = Object.keys(peaks).length === Object.keys(current).length
          && Object.entries(peaks).every(([k, v]) => current[k] === v);
        if (same) return prev;
      }
      return { ...prev, [configIndex]: peaks };
    });
  }, []);

  // Muted / soloed sounds from audio controls store
  const mutedSounds = useAudioControlsStore((s) => s.mutedSounds);
  const soloedSounds = useAudioControlsStore((s) => s.soloedSounds);
  const individualSoundStates = useAudioControlsStore((s) => s.individualSoundStates);
  // Which variant is active per sound source — used to pick the representative variant
  // when collapsing multi-variant sources into single acoustic simulation sources.
  const selectedVariants = useAudioControlsStore((s) => s.selectedVariants);
  const isAudioActuallyPlaying = useMemo(
    () => Object.values(individualSoundStates).some(s => s === 'playing'),
    [individualSoundStates]
  );

  // Combined receiver list: active (not hidden) point receivers + active grid listener points
  const allReceivers = useMemo<Array<{ id: string; position: [number, number, number] }>>(() => {
    const list: Array<{ id: string; position: [number, number, number] }> = receivers
      .filter((r) => !r.hiddenForSimulation)
      .map((r) => ({ id: r.id, position: r.position }));
    for (const g of gridListeners) {
      if (!g.hiddenForSimulation) {
        g.points.forEach((pt, i) => {
          list.push({ id: `${g.id}-${i}`, position: pt });
        });
      }
    }
    return list;
  }, [receivers, gridListeners]);

  // ==========================================================================
  // Geometry readiness for simulation cards
  // ==========================================================================
  // This must match exactly what runPyroomSimulation consumes:
  // they parse project_id + model_id from speckleData.url (the backend fetches
  // geometry from the Speckle server at run time). They do NOT use speckleData.object_id,
  // so that field must not gate the button. On the soundscape-restore bootstrap path
  // (page.tsx) object_id is hardcoded to '' even though the model renders fine — gating
  // on it produced the intermittent "No geometry loaded" while the model was visible.
  const hasLocalModelFile = !!modelFile;
  const hasSpeckleModel = !!(
    speckleData?.model_id && speckleData?.version_id && !!speckleData?.url
  );
  const hasValidGeometry = hasLocalModelFile || hasSpeckleModel;

  // Active soundscape: exclude silenced sounds (muted, or not soloed while a solo is
  // active) and limit to the active sound section
  const activeSoundscapeData = useMemo(
    () => audibleSoundsInScene(
      soundscapeData ?? [], soundConfigsFromStore ?? [], activeSoundParentIndex, mutedSounds, soloedSounds,
    ),
    [soundscapeData, mutedSounds, soloedSounds, activeSoundParentIndex, soundConfigsFromStore],
  );

  // Only fetch materials when a card of that type exists
  // Wave-based (PFFDTD) cards share the pyroomacoustics absorption database and `pyroom_` ids.
  const hasPyroomCard = simulationConfigs.some(c => isEngineSimulation(c));
  const pffdtdStatus = usePffdtdStatus();
  // compas_acoustics engine capabilities (which engine runs, what it offers)
  const engineCapabilities = useAcousticPathsStore((s) => s.capabilities);
  useEffect(() => { void useAcousticPathsStore.getState().loadCapabilities(); }, []);
  // Directivity presets + library: a run checks each source's directivity id against
  // them, and they are otherwise only fetched when a sound card's picker mounts.
  useEffect(() => { void useDirectivityStore.getState().load(); }, []);
  const compasAcousticsAvailable = engineCapabilities
    ? !!engineCapabilities.engines[GA_ENGINE.COMPAS_ACOUSTICS]?.available
    : true; // unknown (older backend): let the run decide
  /** Why a hybrid (wave + rays) run cannot start here; null when it can. */
  const hybridUnavailableReason = !pffdtdStatus.available
    ? pffdtdStatus.reason ?? 'Wave solver unavailable'
    : !compasAcousticsAvailable
      ? 'The compas_acoustics engine is not installed on the server'
      : null;
  const hasImportIrsCard = simulationConfigs.some(c => c.type === 'import-irs');

  const { materials: builtInPyroomMaterials } = useAcousticsMaterials({
    fetchMaterials: () => apiService.getPyroomacousticsMaterials(),
    idPrefix: 'pyroom',
    enabled: hasPyroomCard || hasImportIrsCard
  });
  // Built-ins + my custom materials + custom materials of a shared soundscape
  const pyroomMaterials = useAvailableAcousticMaterials(builtInPyroomMaterials, hasPyroomCard || hasImportIrsCard);

  // Clear material colors when layer isolation is disabled (filteringEnabled comes from context,
  // controlled by the View Mode switch in SpeckleScene)
  useEffect(() => {
    if (!filteringEnabled) {
      clearMaterialColors();
    }
  }, [filteringEnabled, clearMaterialColors]);

  // World Tree state (for Speckle material assignment)
  const [localWorldTree, setLocalWorldTree] = useState(propWorldTree);

  // Load World Tree from Speckle viewer if not provided as prop.
  // worldTreeVersion is a reactive Zustand counter incremented by SpeckleScene
  // when the tree loads. Also poll briefly in case the version was already set
  // before this component mounted (e.g., soundscape restore after model load).
  useEffect(() => {
    if (propWorldTree) {
      setLocalWorldTree(propWorldTree);
      return;
    }
    const tryGetTree = (): boolean => {
      const viewer = getViewerRef();
      if (!viewer) return false;
      const tree = viewer.getWorldTree?.();
      const treeAny = tree as any;
      const children = treeAny?.tree?._root?.children ||
                      treeAny?._root?.children ||
                      treeAny?.root?.children ||
                      treeAny?.children;
      if (children && children.length > 0) {
        setLocalWorldTree(tree);
        return true;
      }
      return false;
    };
    // Try immediately
    if (tryGetTree()) return;
    // Fallback: poll briefly in case viewer is still initializing
    const interval = setInterval(() => {
      if (tryGetTree()) clearInterval(interval);
    }, 300);
    return () => clearInterval(interval);
  }, [propWorldTree, getViewerRef, worldTreeVersion]);

  // ==========================================================================
  // Handlers
  // ==========================================================================

  // Stable fallback function to prevent infinite re-renders
  const noopUpdateConfig = useCallback((_index: number, _updates: Partial<SimulationConfig>) => {}, []);
  const handleUpdateConfig = onUpdateSimulationConfig || noopUpdateConfig;

  // Keep each import-irs card's stored gain inside its trimmed clip/mute range when the
  // assigned IR peaks (or the normalize toggle) change. Converges after one write.
  useEffect(() => {
    simulationConfigs.forEach((cfg, idx) => {
      if (cfg.type !== 'import-irs') return;
      const { lo, hi } = computeIRGainSafeRange(
        (cfg as any).sourceReceiverIRMapping as Record<string, Record<string, ImpulseResponseMetadata>> | undefined,
        irPeaksByCard[idx],
        !!(cfg as any).irNormalizeEnabled
      );
      const gain = (cfg as any).irGain ?? IMPULSE_RESPONSE.GAIN_OFFSET_DEFAULT;
      const clamped = Math.min(hi, Math.max(lo, gain));
      // Derived correction — inside an interaction it joins that step, otherwise untracked.
      if (clamped !== gain) runWithoutUndo(() => handleUpdateConfig(idx, { irGain: clamped } as any));
    });
  }, [simulationConfigs, irPeaksByCard, handleUpdateConfig]);

  // Add Config with Auto-Exclude Logic
  const handleAddItem = useCallback((type: CardType) => {
    if (!onAddSimulationConfig) return;

    const mode = type as AcousticSimulationMode;
    onAddSimulationConfig(mode);

    // Check for large layers to exclude
    if (geometryData && geometryData.face_entity_map && (mode === 'pyroomacoustics' || mode === 'pffdtd' || mode === 'hybrid')) {
      const layerFaceCounts = new Map<string, number>();

      geometryData.face_entity_map.forEach((entityIndex) => {
        const entity = modelEntities.find(e => e.index === entityIndex);
        const layerName = entity?.layer || 'Default';
        layerFaceCounts.set(layerName, (layerFaceCounts.get(layerName) || 0) + 1);
      });

      const layersToExclude = new Set<string>();
      layerFaceCounts.forEach((count, layerName) => {
        if (count > MAX_FACES_FOR_LAYER_AUTO_EXCLUDE) {
          layersToExclude.add(layerName);
        }
      });

      if (layersToExclude.size > 0 && onUpdateSimulationConfig) {
        const newIndex = simulationConfigs.length;
        setTimeout(() => {
          onUpdateSimulationConfig(newIndex, { excludedLayers: layersToExclude } as any);
        }, 0);
      }
    }
  }, [onAddSimulationConfig, geometryData, modelEntities, simulationConfigs.length, onUpdateSimulationConfig]);


  // ==========================================================================
  // Simulation Execution - Delegated to hooks (single source of truth)
  // ==========================================================================

  /**
   * Per-card polling interval refs — keyed by card index.
   * Cleared on cancel, completion, error, or component unmount.
   */
  const pollIntervalsRef = useRef<Map<number, ReturnType<typeof setInterval>>>(new Map());

  // Clear all active poll intervals when this component unmounts
  useEffect(() => {
    return () => {
      pollIntervalsRef.current.forEach(clearInterval);
      pollIntervalsRef.current.clear();
    };
  }, []);

  // Resume polling for any cards that were already running when the component mounts
  // (e.g. after a hot-reload or panel re-mount mid-simulation)
  useEffect(() => {
    simulationConfigs.forEach((config, index) => {
      if (
        (config as any).isRunning &&
        (config as any).currentSimulationRunId &&
        !pollIntervalsRef.current.has(index)
      ) {
        const simulationId = (config as any).currentSimulationRunId as string;
        const pollInterval = setInterval(async () => {
          try {
            const statusData = await apiService.getPyroomacousticsSimulationStatus(simulationId);
            handleUpdateConfig(index, { progress: statusData.progress, status: statusData.status, progressLanes: progressLanesFromPartial(statusData.partial) } as any);
            if (!isLegacyJobTerminal(statusData)) return;
            clearInterval(pollInterval);
            pollIntervalsRef.current.delete(index);
            if (statusData.cancelled) {
              handleUpdateConfig(index, { isRunning: false, progress: 0, status: 'Cancelled', currentSimulationRunId: null } as any);
            } else if (statusData.error) {
              handleUpdateConfig(index, { isRunning: false, status: 'Error', error: statusData.error, currentSimulationRunId: null } as any);
            } else {
              handleUpdateConfig(index, { isRunning: false, progress: 100, status: 'Complete!', currentSimulationRunId: null } as any);
            }
          } catch {
            clearInterval(pollInterval);
            pollIntervalsRef.current.delete(index);
            handleUpdateConfig(index, { isRunning: false, status: 'Error', error: 'Status check failed', currentSimulationRunId: null } as any);
          }
        }, 1000);
        pollIntervalsRef.current.set(index, pollInterval);
      }
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ==========================================================================
  // Pre-simulation phase: shared request + geometry preflight
  // ==========================================================================
  // Mesh settings are subscribed so a settings change re-renders the cards and
  // marks their preflight result as outdated.
  const simulationMeshSettings = useUIStore((s) => s.simulationMeshSettings);
  /** Card whose run was stopped by preflight errors (awaiting "Run anyway"). */
  const [preflightBlockedIndex, setPreflightBlockedIndex] = useState<number | null>(null);
  /** Hybrid card: the step each card shows (transient, per config id). */
  const [hybridSteps, setHybridSteps] = useState<Record<string, HybridStep>>({});
  /** Geometry checks in flight: the hybrid card does not start a run while its check runs. */
  const preflightEntries = useSimulationPreflightStore((st) => st.entries);
  const setHybridStep = useCallback((configId: string, step: HybridStep) => {
    setHybridSteps((cur) => (cur[configId] === step ? cur : { ...cur, [configId]: step }));
  }, []);
  /** Hybrid card: the generation signature each running card started with (offers a re-run when it changes). */
  const [hybridRunSignatures, setHybridRunSignatures] = useState<Record<string, string | null>>({});
  // GPU memory check of the hybrid card's wave grid: a run does not start while it fails
  const { bounds: acousticRegionBounds } = useAcousticRegionBounds();
  const gpuMemory = usePffdtdGpuMemory();
  const acousticRegionExtents = acousticRegionBounds
    ? [0, 1, 2].map((i) => acousticRegionBounds.max[i] - acousticRegionBounds.min[i]) as [number, number, number]
    : null;

  /** Geometry inputs of a card — identical for the run and its preflight. */
  const buildCardRequest = useCallback((config: SimulationConfig): BuildResult => buildCardGeometryRequest(config, {
    speckleUrl: speckleData?.url,
    receivers: allReceivers,
    sounds: activeSoundscapeData,
    selectedVariants: useAudioControlsStore.getState().selectedVariants,
  }), [speckleData, allReceivers, activeSoundscapeData]);

  // the room a hybrid run plans its Schroeder crossover with, until a run has measured it
  const { estimate: hybridRoomEstimate } = useHybridRoomEstimate();

  /**
   * Voxel-preview inputs of a wave-based card, or of a hybrid card's wave grid (same geometry as
   * its run). The wave solver works on the voxel grid, so the voxel preview is its pre-simulation
   * check. A hybrid card without a wave part (or whose wave band is not known yet) has none.
   */
  const buildVoxelPreviewArgs = useCallback((
    config: PffdtdSimulationConfig | HybridSimulationConfig,
  ): BuildResult & { signature?: string; grid?: { fmax: number; ppw: number } } => {
    const grid = config.type === 'pffdtd'
      ? { fmax: config.settings.fmax, ppw: config.settings.ppw }
      : hybridVoxelGrid(config.settings, lastRunSchroederHz(config.hybridInfo) ?? hybridRoomEstimate?.schroederHz ?? null);
    if (!grid) return { ok: false, error: 'This card has no wave grid to preview' };
    const built = buildCardRequest(config);
    if (!built.ok) return built;
    return { ...built, grid, signature: simulationRequestSignature('pffdtd', built.request, simulationMeshSettings, grid) };
  }, [buildCardRequest, simulationMeshSettings, hybridRoomEstimate]);

  /** "Preview voxels" of a wave-based card, or the hybrid Check step's wave grid (`quiet`: no notice when there is none). */
  const runVoxelPreviewForCard = useCallback((config: PffdtdSimulationConfig | HybridSimulationConfig, quiet = false) => {
    const prepared = buildVoxelPreviewArgs(config);
    if (!prepared.ok || !prepared.signature || !prepared.grid) {
      if (!quiet) notifyError(prepared.ok ? 'Voxel preview unavailable' : prepared.error, 'warning');
      return;
    }
    void usePffdtdVisualsStore.getState().runVoxelPreview({
      configId: config.id,
      request: prepared.request,
      fmax: prepared.grid.fmax,
      ppw: prepared.grid.ppw,
      precision: config.settings.precision,
      meshSettings: simulationMeshSettings,
      signature: prepared.signature,
    });
  }, [buildVoxelPreviewArgs, simulationMeshSettings]);

  /** Hybrid card: start the wave grid's voxel preview unless one is running or current for the card's inputs. */
  const ensureHybridVoxelPreview = useCallback((config: SimulationConfig) => {
    if (config.type !== 'hybrid' || !pffdtdStatus.available) return;
    const voxel = buildVoxelPreviewArgs(config);
    const preview = usePffdtdVisualsStore.getState().voxelPreviews[config.id];
    const current = preview && (preview.status === 'running'
      || (preview.status === 'done' && voxel.ok && preview.signature === voxel.signature));
    if (!current) runVoxelPreviewForCard(config, true);
  }, [buildVoxelPreviewArgs, runVoxelPreviewForCard, pffdtdStatus.available]);

  /** Preflight job arguments (incl. the staleness signature) of a card. */
  const buildPreflightArgs = useCallback(
    (config: SimulationConfig): { ok: true; args: RunPreflightArgs } | { ok: false; error: string } => {
      const built = buildCardRequest(config);
      if (!built.ok) return built;
      // Wave-based cards get the wave solver's checks (grid size, GPU memory, runtime, clearance)
      const wave = config.type === 'pffdtd' ? config.settings : null;
      const engine: SimulationEngine = wave ? 'pffdtd' : 'pyroomacoustics';
      const pySettings = isGeometricSimulation(config) ? config.settings : null;
      const extra = wave
        ? { fmax: wave.fmax, ppw: wave.ppw }
        : { maxOrder: pySettings?.max_order, rayTracing: pySettings?.ray_tracing };
      // Engine-specific checks (ambisonic output in an open model, BTMS in mono, ...)
      const geometricEngine = !pySettings
        ? undefined
        : config.type === 'hybrid' ? GA_ENGINE.COMPAS_ACOUSTICS : resolveEngine(pySettings, engineCapabilities);
      const engineExtra = wave
        ? {
          simulationMode: wave.simulation_mode,
          freeMode: wave.free_mode,
          pffdtd: { fmax: wave.fmax, ppw: wave.ppw, duration: wave.duration, precision: wave.precision },
        }
        : pySettings
          ? { geometricEngine, simulationMode: pySettings.simulation_mode, diffraction: pySettings.diffraction ?? GA_ENGINE.DIFFRACTION_OFF }
          : {};
      return {
        ok: true,
        args: {
          configId: config.id,
          engine,
          request: built.request,
          meshSettings: simulationMeshSettings,
          signature: simulationRequestSignature(engine, built.request, simulationMeshSettings, extra) + JSON.stringify(engineExtra),
          ...extra,
          ...engineExtra,
        },
      };
    },
    [buildCardRequest, simulationMeshSettings, engineCapabilities],
  );

  /** "Check geometry" button of a card. */
  const runPreflightForCard = useCallback((config: SimulationConfig) => {
    const prepared = buildPreflightArgs(config);
    if (!prepared.ok) {
      notifyError(prepared.error, 'warning');
      return;
    }
    const store = useSimulationPreflightStore.getState();
    store.setPreviewConfig(config.id);
    void store.runPreflight(prepared.args);
    // The hybrid's wave grid is checked at the same time (voxel preview: its own CPU job, run in parallel)
    ensureHybridVoxelPreview(config);
  }, [buildPreflightArgs, ensureHybridVoxelPreview]);

  /**
   * Hybrid card, "Check geometry": opens the Check step and runs the geometry check unless
   * one for exactly these inputs is done or running (the run then re-uses it).
   */
  const openHybridCheck = useCallback((config: SimulationConfig) => {
    setHybridStep(config.id, 'check');
    // the Check step shows the mesh see-through by default (the model stays readable behind it)
    useSimulationPreflightStore.getState().setGhost(true);
    const prepared = buildPreflightArgs(config);
    const entry = useSimulationPreflightStore.getState().entries[config.id];
    const current = prepared.ok && entry
      && (entry.status === 'running' || (entry.status === 'done' && entry.signature === prepared.args.signature));
    if (current) {
      useSimulationPreflightStore.getState().setPreviewConfig(config.id);
      // the geometry check is current: (re-)run the wave grid's voxel preview only if it is not
      ensureHybridVoxelPreview(config);
    } else runPreflightForCard(config);
  }, [buildPreflightArgs, runPreflightForCard, setHybridStep, ensureHybridVoxelPreview]);


  /**
   * Run Pyroomacoustics simulation via Speckle
   */
  const runPyroomSimulation = useCallback(async (index: number) => {
    const config = simulationConfigs[index] as PyroomAcousticsSimulationConfig;
    if (!config || config.type !== 'pyroomacoustics') return;
    // Inputs this run is made of — stored on completion as the Regenerate baseline.
    const runSignature = captureGenerationSignature(config);

    if (!speckleData) {
      handleUpdateConfig(index, { error: 'No Speckle data' } as any);
      return;
    }

    const settings = config.settings;
    const built = buildCardRequest(config);
    if (!built.ok) {
      handleUpdateConfig(index, { error: built.error } as any);
      return;
    }
    const {
      projectId, versionId, layerName, objectMaterials, geometryObjectIds, objectScattering,
      sourceReceiverPairs, modelId,
    } = built.request;

    handleUpdateConfig(index, { isRunning: true, progress: 0, status: 'Submitting...', error: null } as any);

    const receiversList = allReceivers;

    try {

      // Start simulation — returns immediately with simulation_id
      const { simulation_id } = await apiService.runPyroomacousticsSimulationSpeckle(
        projectId,
        versionId,
        objectMaterials,
        layerName,
        config.display_name || 'Simulation',
        { ...settings, sound_speed: useUIStore.getState().globalSoundSpeed },
        sourceReceiverPairs,
        geometryObjectIds,
        objectScattering,
        useUIStore.getState().simulationMeshSettings,
        built.request.customMaterials,
        modelId,
      );

      // Store running simulation ID so the cancel handler can reach it
      handleUpdateConfig(index, { currentSimulationRunId: simulation_id } as any);
      recordInflightJob(simulation_id, 'pyroom', { configId: config.id, instanceId: config.simulationInstanceId, versionId });

      // Poll for progress every 1.5 seconds
      let statusMisses = 0;
      const pollInterval = setInterval(async () => {
        try {
          let statusData;
          try {
            statusData = await apiService.getPyroomacousticsSimulationStatus(simulation_id);
            statusMisses = 0;
          } catch (statusErr) {
            if (++statusMisses < SIMULATION_STATUS_MISS_TOLERANCE) return; // transient (e.g. API restart)
            throw statusErr;
          }

          // Build status string — include queue position when waiting
          const statusStr = statusData.queue_position != null
            ? `Queued — position ${statusData.queue_position} of ${statusData.queue_total}`
            : statusData.status;

          handleUpdateConfig(index, { progress: statusData.progress, status: statusStr, progressLanes: progressLanesFromPartial(statusData.partial) } as any);

          if (!isLegacyJobTerminal(statusData)) return; // keep polling

          // ── Terminal states ──────────────────────────────────────────────
          clearInterval(pollInterval);
          pollIntervalsRef.current.delete(index);
          removeInflightJob(simulation_id);

          if (statusData.cancelled) {
            handleUpdateConfig(index, { isRunning: false, progress: 0, status: 'Cancelled', currentSimulationRunId: null } as any);
            return;
          }

          if (statusData.error) {
            handleUpdateConfig(index, { isRunning: false, status: 'Error', error: statusData.error, currentSimulationRunId: null } as any);
            return;
          }

          const result = statusData.result;
          // grid listeners only: no IRs with the run, a heatmap per grid (IRs on demand)
          const gridOnly = gridHeatmapsOf(result).length > 0;
          if (!result || (!result.ir_files?.length && !gridOnly)) {
            handleUpdateConfig(index, { isRunning: false, error: 'Simulation completed but generated no impulse responses.', currentSimulationRunId: null } as any);
            return;
          }

          // The finished-simulation reconcile (useJobRecovery) may already be
          // importing this result into the card — never import it twice.
          if (!claimSimulationResult(result.simulation_id)) return;

          // ── Import IRs + build results text ──────────────────────────────
          const irImportResult = result.ir_files?.length
            ? await importPyroomIRFiles(result.simulation_id, result.ir_files)
            : EMPTY_IR_IMPORT;
          logSimulationResult(index, 'pyroomacoustics', result.simulation_id, irImportResult);

          if (irImportResult.importedCount > 0 || gridOnly) {
            const resultsText = await buildSimulationResultsText(result.simulation_id, irImportResult.sourceReceiverMapping);

            handleUpdateConfig(index, {
              importedIRMetadata: irImportResult.importedIRMetadataList[0],
              isRunning: false,
              status: 'Complete!',
              progress: 100,
              state: 'completed',
              completedAt: Date.now(),
              ...runSignature,
              // Geometry this result was simulated on (drives the outdated check).
              simulatedVersionId: versionId,
              simulationResults: resultsText,
              importedIRIds: irImportResult.importedIRIds,
              sourceReceiverIRMapping: irImportResult.sourceReceiverMapping,
              currentSimulationRunId: null,
              currentSimulationId: result.simulation_id,
              simulationPositions: {
                ...simulationSourceSnapshot(built.request),
                receivers: Object.fromEntries(receiversList.map(r => [r.id, r.position])),
                gridListeners: buildGridListenerSnapshot(gridListeners),
              },
            } as any);
            if (onIRImported) onIRImported();
          } else {
            releaseSimulationResult(result.simulation_id);
            handleUpdateConfig(index, {
              isRunning: false,
              error: 'Simulation completed but failed to import impulse responses.',
              currentSimulationRunId: null,
            } as any);
          }

        } catch (pollErr) {
          clearInterval(pollInterval);
          pollIntervalsRef.current.delete(index);
          removeInflightJob(simulation_id);
          handleUpdateConfig(index, {
            isRunning: false,
            status: 'Error',
            error: pollErr instanceof Error ? pollErr.message : 'Status check failed',
            currentSimulationRunId: null,
          } as any);
        }
      }, 1500);

      pollIntervalsRef.current.set(index, pollInterval);

    } catch (e) {
      handleUpdateConfig(index, { isRunning: false, error: e instanceof Error ? e.message : 'Failed' } as any);
    }
  }, [simulationConfigs, speckleData, allReceivers, activeSoundscapeData, handleUpdateConfig, onIRImported]);

  /**
   * Start the engine run for the given config index (no geometry check).
   */

  // `override`: the card as just changed (a fitted wave option), before the store update reaches `simulationConfigs`
  const dispatchSimulation = useCallback(async (index: number, override?: SimulationConfig) => {
    const config = override ?? simulationConfigs[index];
    if (!config) return;

    if (isEngineSimulation(config)) logSimulationLaunch(index, config);
    if (config.type === 'pyroomacoustics') {
      await runPyroomSimulation(index);
    } else if (config.type === 'hybrid') {
      const built = buildCardRequest(config);
      if (!built.ok) {
        handleUpdateConfig(index, { error: built.error });
        return;
      }
      await runHybridSimulation({
        index,
        config,
        request: built.request,
        update: handleUpdateConfig,
        pollIntervals: pollIntervalsRef.current,
        receivers: allReceivers,
        gridListenerSnapshot: buildGridListenerSnapshot(gridListeners),
        room: hybridRoomForRun(config.hybridInfo ?? null, hybridRoomEstimate),
        onIRImported,
      });
    } else if (config.type === 'pffdtd') {
      const built = buildCardRequest(config);
      if (!built.ok) {
        handleUpdateConfig(index, { error: built.error });
        return;
      }
      await runPffdtdSimulation({
        index,
        config,
        request: built.request,
        update: handleUpdateConfig,
        pollIntervals: pollIntervalsRef.current,
        receivers: allReceivers,
        gridListenerSnapshot: buildGridListenerSnapshot(gridListeners),
        onIRImported,
      });
    }
  }, [simulationConfigs, runPyroomSimulation, buildCardRequest, handleUpdateConfig, allReceivers, gridListeners, onIRImported, hybridRoomEstimate]);

  /**
   * Run simulation for the given config index.
   *
   * Pre-simulation phase: re-uses the card's geometry preflight when it was
   * computed for exactly the current inputs, otherwise runs it first. Errors
   * stop the run, expand the card on its preflight panel and ask "Run anyway";
   * warnings never block. A preflight that itself fails (e.g. busy worker)
   * does not block either: the simulation reports its own errors.
   */
  const runSimulation = useCallback(async (index: number, override?: SimulationConfig) => {
    const config = override ?? simulationConfigs[index];
    if (!config) return;
    setPreflightBlockedIndex((cur) => (cur === index ? null : cur));

    if (isGeometricSimulation(config)) {
      const prepared = buildPreflightArgs(config);
      if (prepared.ok) {
        const store = useSimulationPreflightStore.getState();
        let entry = store.entries[config.id];
        if (!entry || entry.status !== 'done' || entry.signature !== prepared.args.signature) {
          handleUpdateConfig(index, { isRunning: true, progress: 0, status: 'Checking geometry...', error: null } as any);
          entry = await store.runPreflight(prepared.args);
          handleUpdateConfig(index, { isRunning: false, status: 'Idle', progress: 0 } as any);
          if (entry.status === 'idle') return; // cancelled from the card
        }
        if (entry.status === 'done' && (entry.summary?.n_errors ?? 0) > 0) {
          store.setPreviewConfig(config.id);
          setExpandedCardIndex(index);
          setPreflightBlockedIndex(index);
          return;
        }
      }
    }
    await dispatchSimulation(index, override);
  }, [simulationConfigs, buildPreflightArgs, handleUpdateConfig, dispatchSimulation]);

  /** Hybrid card: run (geometry check first, as runSimulation), remember its inputs, show the Run step. */
  const runHybrid = useCallback(async (index: number, override?: SimulationConfig) => {
    const config = override ?? simulationConfigs[index];
    if (!config) return;
    setHybridRunSignatures((cur) => ({ ...cur, [config.id]: getGenerationSignature(config) }));
    setHybridStep(config.id, 'run');
    await runSimulation(index, override);
  }, [simulationConfigs, runSimulation, setHybridStep]);

  // Re-runs requested from the model-version review panel ("Re-run all outdated").
  const rerunQueue = useModelVersionStore((s) => s.rerunQueue);
  useEffect(() => {
    if (rerunQueue.length === 0) return;
    for (const id of useModelVersionStore.getState().consumeRerunQueue()) {
      const index = simulationConfigs.findIndex((c) => c.id === id);
      if (index >= 0) void runSimulation(index);
    }
  }, [rerunQueue, simulationConfigs, runSimulation]);

  /**
   * Cancel a running simulation.
   * Stops the local poll interval, tells the backend to abort, and resets card state.
   */
  const cancelSimulation = useCallback((index: number) => {
    // Stop polling immediately
    const interval = pollIntervalsRef.current.get(index);
    if (interval) {
      clearInterval(interval);
      pollIntervalsRef.current.delete(index);
    }

    // Tell backend to cancel (fire-and-forget — UI resets regardless)
    const config = simulationConfigs[index] as any;
    if (config?.currentSimulationRunId) {
      removeInflightJob(config.currentSimulationRunId);
      if (config.type === 'pyroomacoustics') {
        apiService.cancelPyroomacousticsSimulation(config.currentSimulationRunId).catch(console.error);
      } else if (config.type === 'pffdtd' || config.type === 'hybrid') {
        apiService.cancelPffdtdSimulation(config.currentSimulationRunId).catch(console.error);
      }
    }


    // Stop a pre-simulation geometry check still in flight for this card
    const preflightStore = useSimulationPreflightStore.getState();
    if (config && preflightStore.entries[config.id]?.status === 'running') {
      preflightStore.cancelPreflight(config.id);
    }

    handleUpdateConfig(index, { isRunning: false, status: 'Cancelled', progress: 0, currentSimulationRunId: null } as any);
  }, [simulationConfigs, handleUpdateConfig]);

  /** Hybrid card: stop the run and start one with the card's current settings. */
  const rerunHybrid = useCallback((index: number) => {
    cancelSimulation(index);
    void runHybrid(index);
  }, [cancelSimulation, runHybrid]);

  /**
   * Hybrid card: the user picked the other fitted wave option (Run step, HybridWaveFitNotice):
   * set the card to it, stop the run if one is going, and run with it.
   */
  const chooseHybridWaveOption = useCallback((index: number, option: HybridWaveOption) => {
    const config = simulationConfigs[index];
    if (config?.type !== 'hybrid') return;
    const settings = settingsForWaveOption(config.settings, option);
    handleUpdateConfig(index, { settings } as Partial<SimulationConfig>);
    if (config.isRunning) cancelSimulation(index);
    void runHybrid(index, { ...config, settings });
  }, [simulationConfigs, handleUpdateConfig, cancelSimulation, runHybrid]);

  /**
   * Duplicate a simulation config.
   * - Before-simulation: copies all settings and material assignments into a new card.
   * - After-simulation (completed): creates a new card reset to before-simulation state,
   *   restoring the pre-run settings snapshot (savedSettings) and material assignments.
   */
  const handleDuplicateSimulation = useCallback((index: number) => {
    const config = simulationConfigs[index];
    if (!config || !onAddSimulationConfig || !onUpdateSimulationConfig) return;

    const newIndex = simulationConfigs.length;
    onAddSimulationConfig(config.type);

    // Resonance cards have no per-card settings to copy — just add the new card.
    if (config.type === 'resonance') return;

    if (config.type === 'import-irs') {
      const clonedMapping = (config as any).sourceReceiverIRMapping as Record<string, unknown> | undefined;
      const hasIRs = !!clonedMapping && Object.keys(clonedMapping).length > 0;
      onUpdateSimulationConfig(newIndex, {
        state: hasIRs ? 'completed' : 'idle',
        simulationResults: hasIRs ? (config as any).simulationResults : null,
        sourceReceiverIRMapping: (config as any).sourceReceiverIRMapping,
        importedIRIds: (config as any).importedIRIds,
        simulationPositions: (config as any).simulationPositions,
        completedAt: (config as any).completedAt,
        irImportMode: (config as any).irImportMode,
        savedObjectVisibility: config.savedObjectVisibility,
      } as any);
      return;
    }

    const simConfig = config as PyroomAcousticsSimulationConfig;
    const isCompleted = config.state === 'completed';

    // Speckle material data that should always be preserved
    const speckleMaterials = {
      speckleMaterialAssignments: (simConfig as any).speckleMaterialAssignments,
      speckleLayerName: (simConfig as any).speckleLayerName,
      speckleGeometryObjectIds: (simConfig as any).speckleGeometryObjectIds,
      speckleScatteringAssignments: (simConfig as any).speckleScatteringAssignments,
      speckleIsolatedObjectIds: (simConfig as any).speckleIsolatedObjectIds,
      // Project content (not a run field): the copy keeps the saved Object Explorer view.
      savedObjectVisibility: simConfig.savedObjectVisibility,
    };

    // Apply updates synchronously — Zustand updates are synchronous and React 18
    // auto-batches them, so the new card renders with speckleMaterialAssignments
    // already set. This ensures SpeckleSurfaceMaterialsSection mounts with the
    // correct initialAssignments instead of an empty object.
    const updates: any = {
      state: 'before-simulation',
      isRunning: false,
      status: '',
      error: null,
      progress: 0,
      simulationResults: null,
      importedIRMetadata: undefined,
      currentSimulationId: null,
      currentSimulationRunId: null,
      importedIRIds: undefined,
      sourceReceiverIRMapping: undefined,
      ...speckleMaterials,
    };

    if (isCompleted && simConfig.savedSettings) {
      // Restore from the pre-run snapshot saved before the simulation ran
      updates.settings = { ...simConfig.savedSettings.settings };
      updates.faceToMaterialMap = new Map(simConfig.savedSettings.faceToMaterialMap);
      updates.expandedMaterialItems = simConfig.savedSettings.expandedMaterialItems;
      updates.excludedLayers = simConfig.savedSettings.excludedLayers;
    } else {
      // Copy current (before-simulation) state directly
      updates.settings = { ...(simConfig as any).settings };
      if (simConfig.faceToMaterialMap) {
        updates.faceToMaterialMap = new Map(simConfig.faceToMaterialMap);
      }
      updates.expandedMaterialItems = simConfig.expandedMaterialItems;
      updates.excludedLayers = simConfig.excludedLayers;
    }

    onUpdateSimulationConfig(newIndex, updates);
  }, [simulationConfigs, onAddSimulationConfig, onUpdateSimulationConfig]);

  // Speckle Material Assignments Handler (for SimulationSetup)
  // A completed card keeps its results when materials change: the new assignments
  // are part of its generation signature, so the edit surfaces "Regenerate".
  const handleSpeckleMaterialAssignments = useCallback((index: number, assignments: Record<string, string>, layerName: string | null, geometryObjectIds: string[], scatteringAssignments: Record<string, number>) => {
    // This mirrors the acousticMaterial store into the card config. Inside the
    // user's interaction it joins that interaction's undo step (so the material
    // edit and its config copy undo together); outside one (re-sync after an
    // undo / load) it records nothing.

    // Snapshot the live acoustic region together with the material assignments.
    // This is the region the card is generated with, and what the Object Explorer
    // offers to restore if the user later re-assigns a different region.
    const acousticSel = useAcousticLayerStore.getState();
    const acousticSelectionSnapshot = {
      nodeIds: [...acousticSel.selectedAcousticLayerIds],
      nodeNames: [...acousticSel.selectedAcousticLayerNames],
      geometryIds: [...acousticSel.selectedAcousticGeometryIds],
      isWholeModel: acousticSel.isWholeModel,
      autoDetected: acousticSel.autoDetected,
    };

    runWithoutUndo(() => handleUpdateConfig(index, {
      speckleMaterialAssignments: assignments,
      speckleLayerName: layerName,
      speckleGeometryObjectIds: geometryObjectIds,
      speckleScatteringAssignments: scatteringAssignments,
      speckleAcousticSelection: acousticSelectionSnapshot,
    } as any));
  }, [handleUpdateConfig]);

  // Auto-Select IR logic - use refs to avoid infinite loops
  // Store callbacks in refs to avoid dependency issues
  const onAudioRenderingModeChangeRef = useRef(onAudioRenderingModeChange);
  const onSelectIRFromLibraryRef = useRef(onSelectIRFromLibrary);
  useEffect(() => {
    onAudioRenderingModeChangeRef.current = onAudioRenderingModeChange;
    onSelectIRFromLibraryRef.current = onSelectIRFromLibrary;
  });

  // Derive the active config's relevant properties to use as stable dependencies
  const activeConfig = activeSimulationIndex !== null ? simulationConfigs[activeSimulationIndex] : null;
  const activeConfigState = activeConfig?.state;
  const activeConfigIRId = activeConfig && 'importedIRMetadata' in activeConfig
    ? (activeConfig as any).importedIRMetadata?.id
    : null;

  useEffect(() => {
    const changeMode = onAudioRenderingModeChangeRef.current;
    const selectIR = onSelectIRFromLibraryRef.current;
    if (!changeMode || !selectIR) return;

    if (hasActiveResonance) {
      if (audioRenderingMode !== 'resonance') changeMode('resonance');
      return;
    }

    if (activeSimulationIndex === null) {
      if (audioRenderingMode !== 'anechoic') changeMode('anechoic');
    } else if (activeConfigState === 'completed') {
      const activeSimConfig = simulationConfigs[activeSimulationIndex] as any;
      const hasPerSourceMapping =
        activeSimConfig?.sourceReceiverIRMapping &&
        Object.keys(activeSimConfig.sourceReceiverIRMapping).length > 0;

      if (hasPerSourceMapping) {
        // Per-source IRs are applied via page.tsx setSourceReceiverIRMapping.
        // Loading a global IR here would reinit the decoder and overwrite per-source filters.
        if (audioRenderingMode !== 'precise') changeMode('precise');
      } else if (activeConfigIRId) {
        if (selectedIRId !== activeConfigIRId) {
          if (activeSimConfig?.importedIRMetadata) {
            selectIR(activeSimConfig.importedIRMetadata).catch(console.error);
          }
        } else if (audioRenderingMode !== 'precise') {
          changeMode('precise');
        }
      }
    }
  }, [hasActiveResonance, activeSimulationIndex, activeConfigState, activeConfigIRId, audioRenderingMode, selectedIRId, simulationConfigs]);

  // ==========================================================================
  // Mono Convolution Helper — "rotation does not change anything"
  // ==========================================================================
  // A mono (1-channel) IR is converted to FOA with the signal only in the
  // omnidirectional W channel (see AmbisonicIRMode.convertMonoToFOA). Rotating
  // the listener/camera in FPS mode therefore has no audible effect. Surface a
  // transient Toast (ui-convention.mdc channel) when the user rotates the
  // camera while in this state.

  const isMonoConvolution = useMemo(() => {
    if (audioRenderingMode !== 'precise') return false;
    const buffer = auralizationConfig.impulseResponseBuffer;
    if (buffer) return buffer.numberOfChannels === 1;
    const meta = activeConfig && 'importedIRMetadata' in activeConfig
      ? (activeConfig as any).importedIRMetadata
      : null;
    return meta?.channels === 1 || meta?.format === 'mono';
  }, [audioRenderingMode, auralizationConfig, activeConfig]);

  const monoRotationToastShownRef = useRef(false);
  const monoRotationToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!isFPSModeActive || !isMonoConvolution || !isAudioActuallyPlaying) return;

    monoRotationToastShownRef.current = false;

    // The camera jumps to the receiver position when FPS mode is entered, which
    // itself rotates the view. Capture the settled orientation AFTER that entry
    // placement so the helper only fires when the user rotates afterwards.
    let settledBaseline: { yaw: number; pitch: number; roll: number } | null = null;
    const settleTimer = setTimeout(() => {
      settledBaseline = { ...useSpeckleEngineStore.getState().currentCameraOrientation };
    }, 300);

    const clearCooldownTimer = () => {
      if (monoRotationToastTimerRef.current) {
        clearTimeout(monoRotationToastTimerRef.current);
        monoRotationToastTimerRef.current = null;
      }
    };

    const armCooldownTimer = () => {
      clearCooldownTimer();
      // Match the toast's 5s auto-dismiss so the helper can re-surface after a
      // pause in rotation, but never while the user keeps rotating continuously.
      monoRotationToastTimerRef.current = setTimeout(() => {
        monoRotationToastShownRef.current = false;
      }, 5000);
    };

    const unsub = useSpeckleEngineStore.subscribe((state) => {
      if (!settledBaseline) return;
      const ori = state.currentCameraOrientation;
      const moved =
        Math.abs(ori.yaw - settledBaseline.yaw) > 0.02 ||
        Math.abs(ori.pitch - settledBaseline.pitch) > 0.02 ||
        Math.abs(ori.roll - settledBaseline.roll) > 0.02;
      if (!moved) return;

      // Still rotating — extend the cooldown instead of re-toasting.
      if (monoRotationToastShownRef.current) {
        armCooldownTimer();
        return;
      }

      monoRotationToastShownRef.current = true;
      notifyError('Rotation does not change anything in mono convolution mode.', 'info');
      armCooldownTimer();
    });

    return () => {
      unsub();
      clearTimeout(settleTimer);
      clearCooldownTimer();
    };
  }, [isFPSModeActive, isMonoConvolution, isAudioActuallyPlaying]);

  // ==========================================================================
  // Expand / Active Simulation Sync
  // ==========================================================================

  // Local expanded state (controlled mode for CardSection). Always starts
  // collapsed — opening a model / refreshing a page never restores an expanded
  // simulation card.
  const [expandedCardIndex, setExpandedCardIndex] = useState<number | null>(null);
  // Opening a model / reloading the page starts with every simulation pop-up reduced.
  useOnFloatingPanelsCollapse(() => setExpandedCardIndex(null));

  // Generated cards whose settings section is open ("edit mode"), by config id.
  const [editingCardIds, setEditingCardIds] = useState<ReadonlySet<string>>(() => new Set());
  const handleCardSettingsExpandedChange = useCallback((configId: string, open: boolean) => {
    setEditingCardIds((prev) => {
      if (prev.has(configId) === open) return prev;
      const next = new Set(prev);
      if (open) next.add(configId); else next.delete(configId);
      return next;
    });
  }, []);

  // Acoustics view: hide the unassigned objects of a generated (not pending /
  // running), not-in-edit-mode simulation card via the Object Explorer eye state.
  // The powered-on card takes priority over the expanded one.
  const isAutoHideCandidate = (config: SimulationConfig | undefined): config is SimulationConfig =>
    !!config
    && isEngineSimulation(config)
    && config.state === 'completed'
    && !(config as { isRunning?: boolean }).isRunning
    && !editingCardIds.has(config.id);
  const poweredConfig = activeSimulationIndex !== null ? simulationConfigs[activeSimulationIndex] : undefined;
  const expandedConfig = expandedCardIndex !== null ? simulationConfigs[expandedCardIndex] : undefined;
  const autoHideConfig = viewMode !== 'acoustic'
    ? undefined
    : isAutoHideCandidate(poweredConfig)
      ? poweredConfig
      : isAutoHideCandidate(expandedConfig) ? expandedConfig : undefined;
  useAutoHideUnassignedObjects({
    cardKey: autoHideConfig?.id ?? null,
    // The expanded card owns the live material store (unsaved explorer edits);
    // any other card is read from its persisted assignments.
    savedAssignments: autoHideConfig && autoHideConfig !== expandedConfig
      ? ((autoHideConfig as { speckleMaterialAssignments?: Record<string, string> }).speckleMaterialAssignments
        ?? NO_SAVED_ASSIGNMENTS)
      : null,
    worldTree: localWorldTree,
  });
  // Generated (completed) simulation awaiting a remove confirmation — same
  // inline danger dialog as removing a sound scene.
  const [confirmRemoveIndex, setConfirmRemoveIndex] = useState<number | null>(null);

  // Baselines for the auto-expand effects below.
  const prevSimCount = useRef(simulationConfigs.length);
  const prevStatesRef = useRef<string[]>(simulationConfigs.map(c => c.state));

  // A restored payload must arrive fully collapsed — no auto-expand, no
  // auto-activate. `restoreSimulationState` bumps `restoreNonce`; consume it
  // here (declared BEFORE the auto-expand effects so their baselines are synced
  // first) and drop any expanded card.
  const lastRestoreNonceRef = useRef(useAcousticsSimulationStore.getState().restoreNonce);
  useEffect(() => {
    const { restoreNonce } = useAcousticsSimulationStore.getState();
    if (restoreNonce === lastRestoreNonceRef.current) return;
    lastRestoreNonceRef.current = restoreNonce;
    prevSimCount.current = simulationConfigs.length;
    prevStatesRef.current = simulationConfigs.map(c => c.state);
    setExpandedCardIndex(null);
    useUIStore.getState().setExpandedSimulationTabIndex(null);
  }, [simulationConfigs]);

  // Auto-expand newly added cards, deactivate audio, and switch to Acoustic mode
  useEffect(() => {
    if (simulationConfigs.length > prevSimCount.current) {
      const newIndex = simulationConfigs.length - 1;
      const newConfig = simulationConfigs[newIndex];
      setExpandedCardIndex(newIndex);
      if (newConfig?.type === 'resonance') {
        // Resonance card is always ready → power it on so ShoeBox acoustics launch.
        // Do NOT change the view mode — Resonance doesn't use layer isolation/coloring.
        powerOnResonance(newConfig.id);
      } else {
        // Non-resonance cards are always before-simulation → deactivate audio
        if (activeSimulationIndex !== null && onSetActiveSimulation) {
          onSetActiveSimulation(null);
        }
        // Switch to Acoustic mode so the new card's layer isolation + colors are active
        if (viewMode !== 'acoustic') {
          setViewMode('acoustic');
        }
      }
    }
    prevSimCount.current = simulationConfigs.length;
  }, [simulationConfigs.length, simulationConfigs, activeSimulationIndex, onSetActiveSimulation, viewMode, setViewMode, powerOnResonance]);

  // Track last completed-card index so the power button can re-enable it
  const lastActiveIndexRef = useRef<number | null>(null);
  useEffect(() => {
    if (activeSimulationIndex !== null) {
      lastActiveIndexRef.current = activeSimulationIndex;
    }
  }, [activeSimulationIndex]);

  // Auto-activate a card when it transitions to completed state
  useEffect(() => {
    const prevStates = prevStatesRef.current;
    simulationConfigs.forEach((config, index) => {
      if (config.state === 'completed' && prevStates[index] !== 'completed') {
        // Card just became completed → activate and expand it
        if (onSetActiveSimulation) onSetActiveSimulation(index);
        setExpandedCardIndex(index);
      }
    });
    prevStatesRef.current = simulationConfigs.map(c => c.state);
  }, [simulationConfigs, onSetActiveSimulation]);

  // Handle expand/collapse from CardSection
  const handleExpandedIndexChange = useCallback((index: number | null) => {
    setExpandedCardIndex(index);
    useUIStore.getState().setExpandedSimulationTabIndex(index);

    if (index === null) {
      // Collapsing all cards — deactivate IR auralization. Powered Resonance
      // rooms stay on (collapse is not power-off).
      if (activeSimulationIndex !== null && onSetActiveSimulation) {
        onSetActiveSimulation(null);
      }
    } else {
      const config = simulationConfigs[index];
      // Resonance cards don't use layer isolation/coloring — don't touch the view mode
      if (config?.type !== 'resonance' && viewMode !== 'dark') {
        setViewMode('acoustic');
      }
      if (config?.type === 'resonance') {
        powerOnResonance(config.id);
      } else if (config?.state === 'completed') {
        if (onSetActiveSimulation) onSetActiveSimulation(index);
      } else if (activeSimulationIndex !== null && onSetActiveSimulation) {
        // Expanding a before-simulation card → deactivate current IR
        onSetActiveSimulation(null);
      }
    }
  }, [onSetActiveSimulation, simulationConfigs, activeSimulationIndex, viewMode, setViewMode, powerOnResonance]);

  // Model-version review panel: expand a simulation card so its materials become
  // editable ("Assign") or its outdated results are shown. Without an explicit
  // card, keep an already expanded geometry card, else the first one.
  const revealSimulation = useModelVersionStore((s) => s.revealSimulation);
  const lastRevealSeqRef = useRef(revealSimulation?.seq ?? 0);
  useEffect(() => {
    if (!revealSimulation || revealSimulation.seq === lastRevealSeqRef.current) return;
    lastRevealSeqRef.current = revealSimulation.seq;
    const isGeometryCard = (c: SimulationConfig | undefined) => isEngineSimulation(c);
    let index = revealSimulation.configId
      ? simulationConfigs.findIndex((c) => c.id === revealSimulation.configId)
      : -1;
    if (index < 0 && !revealSimulation.configId) {
      index = expandedCardIndex !== null && isGeometryCard(simulationConfigs[expandedCardIndex])
        ? expandedCardIndex
        : simulationConfigs.findIndex(isGeometryCard);
    }
    if (index < 0) return;
    useRightSidebarStore.getState().requestExpand();
    if (index !== expandedCardIndex) handleExpandedIndexChange(index);
  }, [revealSimulation, simulationConfigs, expandedCardIndex, handleExpandedIndexChange]);

  // Global power button: toggle audio rendering (only for completed cards)
  const hasAnyCompletedCard = simulationConfigs.some(c => c.state === 'completed');
  const isAudioActive = activeSimulationIndex !== null;
  const handleToggleAudioRendering = useCallback(() => {
    if (!onSetActiveSimulation) return;
    if (activeSimulationIndex !== null) {
      // Deactivate and collapse the active card — DON'T switch away from acoustic mode
      onSetActiveSimulation(null);
      setExpandedCardIndex(null);
    } else {
      // Re-activate audio: prefer the currently expanded card if it's completed,
      // then fall back to the last active card, then the first completed card
      const expandedIsCompleted =
        expandedCardIndex !== null &&
        simulationConfigs[expandedCardIndex]?.state === 'completed';

      let targetIndex: number | null = null;
      if (expandedIsCompleted) {
        targetIndex = expandedCardIndex;
      } else if (
        lastActiveIndexRef.current !== null &&
        lastActiveIndexRef.current < simulationConfigs.length &&
        simulationConfigs[lastActiveIndexRef.current]?.state === 'completed'
      ) {
        targetIndex = lastActiveIndexRef.current;
      } else {
        const firstCompleted = simulationConfigs.findIndex(c => c.state === 'completed');
        targetIndex = firstCompleted >= 0 ? firstCompleted : null;
      }

      if (targetIndex !== null) {
        onSetActiveSimulation(targetIndex);
        setExpandedCardIndex(targetIndex);
      }
      if (viewMode !== 'dark') {
        setViewMode('acoustic');
      }
    }
  }, [activeSimulationIndex, onSetActiveSimulation, simulationConfigs, viewMode, setViewMode, expandedCardIndex]);

  // Transient reminder: when "Play all" starts while the right sidebar is
  // collapsed and a completed (generated) acoustic card is expanded, flash a
  // hint on the sidebar's expand handle that convolution is active. The card is
  // active whenever it is expanded, so this reassures a non-expert that the dry
  // sounds they hear are being convolved through the room.
  const playAllNonce = useAudioControlsStore((s) => s.playAllNonce);
  const lastPlayAllNonceRef = useRef(0);
  useEffect(() => {
    if (playAllNonce === lastPlayAllNonceRef.current) return;
    lastPlayAllNonceRef.current = playAllNonce;
    if (useRightSidebarStore.getState().isExpanded) return;
    if (expandedCardIndex === null) return;
    if (simulationConfigs[expandedCardIndex]?.state !== 'completed') return;
    useRightSidebarStore.getState().requestConvolutionHint();
  }, [playAllNonce, expandedCardIndex, simulationConfigs]);

  // ==========================================================================
  // Render Helpers
  // ==========================================================================

  const docHelp = useDocHelp();
  const AVAILABLE_TYPES: CardTypeOption[] = [
    { type: 'resonance', label: CARD_TYPE_LABELS['resonance'], enabled: true, help: docHelp('simulation.shoebox') },
    {
      type: 'pyroomacoustics',
      label: CARD_TYPE_LABELS['pyroomacoustics'],
      help: docHelp('simulation.ray-tracing'),
      enabled: !isSandbox,
      disabledTooltip: 'Ray-tracing simulation needs a loaded model. Load one from the Home stage first.',
    },
    {
      type: 'pffdtd',
      label: CARD_TYPE_LABELS['pffdtd'],
      help: docHelp('simulation.wave'),
      enabled: !isSandbox && pffdtdStatus.available,
      disabledTooltip: isSandbox
        ? 'Wave-based simulation needs a loaded model. Load one from the Home stage first.'
        : pffdtdStatus.reason ?? undefined,
    },
    {
      type: 'hybrid',
      label: CARD_TYPE_LABELS['hybrid'],
      help: docHelp('simulation.hybrid'),
      enabled: !isSandbox && hybridUnavailableReason === null,
      disabledTooltip: isSandbox
        ? 'Hybrid simulation needs a loaded model. Load one from the Home stage first.'
        : hybridUnavailableReason ?? undefined,
    },
    { type: 'import-irs', label: CARD_TYPE_LABELS['import-irs'], enabled: true, help: docHelp('simulation.import-irs') },
  ];

  const header = (
  <div className="flex items-center gap-2 w-full justify-between">
    {simulationConfigs.length > 0 && hasAnyCompletedCard && (
      <HoverTip label={isAudioActive ? "Disable Auralization" : "Enable Auralization"}>
        <button
          onClick={(e) => {
            e.stopPropagation();
            handleToggleAudioRendering();
          }}
          className={`p-1.5 rounded-full transition-colors flex items-center justify-center ${
            isAudioActive
              ? 'bg-primary text-white'
              : 'text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100'
          }`}
          aria-label={isAudioActive ? "Disable Auralization" : "Enable Auralization"}
        >
          <Power size={11} />
        </button>
      </HoverTip>
    )}
  </div>
    );

  // A bubble's "Rename": the floating card opens with its title editable.
  const [renameRequest, setRenameRequest] = useState<{ index: number; seq: number } | null>(null);

  // Running polls write their results by config index, so a running simulation pins the order.
  const isAnySimulationRunning = simulationConfigs.some((c) => (c as { isRunning?: boolean }).isRunning);
  // Move a card (drag in the bubble column or the card list) and keep every
  // index-keyed UI state on the same card. The store remaps the active / expanded tab.
  const handleReorderSimulations = useCallback((from: number, to: number) => {
    if (from === to || isAnySimulationRunning) return;
    handleReorderSimulationConfigs(from, to);
    const mapIndex = createMoveIndexMapper(from, to);
    setExpandedCardIndex((i) => remapNullableIndex(i, mapIndex));
    setRenameRequest((r) => (r ? { ...r, index: mapIndex(r.index) ?? r.index } : r));
    setIrPeaksByCard((prev) => remapIndexKeyedRecord(prev, mapIndex));
    const ui = useUIStore.getState();
    ui.setExpandedSimulationTabIndex(remapNullableIndex(ui.expandedSimulationTabIndex, mapIndex));
  }, [isAnySimulationRunning, handleReorderSimulationConfigs]);

  // Card / bubble right-click rows: the same menu on an expanded card and on its bubble.
  const buildSimulationMenu = (index: number): CustomMenuItem[] => {
    const config = simulationConfigs[index];
    const customButtons: CustomMenuItem[] = [];
    if (!config) return customButtons;
    if (canEdit && onAddSimulationConfig && onUpdateSimulationConfig) {
      customButtons.push({
        key: 'duplicate',
        icon: (
          <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
          </svg>
        ),
        label: 'Duplicate simulation',
        onClick: (e) => { e.stopPropagation(); handleDuplicateSimulation(index); },
      });
    }
    // Compare the band chart with other generated cards (edit mode only: the share view cannot load their results).
    if (canEdit && isComparableConfig(config)) {
      const compared = comparisonByConfig[config.id] ?? [];
      const others = simulationConfigs.filter((c) => c.id !== config.id && isComparableConfig(c));
      customButtons.push({
        key: 'compare-simulations',
        icon: <BarChart3 className="h-3 w-3" />,
        label: BAND_CHART.MENU_LABEL,
        subItems: others.length === 0
          ? [{ key: 'none', label: BAND_CHART.MENU_NONE, disabled: true, onClick: () => {} }]
          : others.map((other) => {
            const selected = compared.includes(other.id);
            return {
              key: other.id,
              label: comparisonCardName(other),
              isActive: selected,
              // A full selection takes no further card, but a chosen one can still be dropped.
              disabled: !selected && compared.length >= BAND_CHART.MAX_COMPARED,
              onClick: (e: React.MouseEvent) => {
                e.stopPropagation();
                useAcousticsSimulationStore.getState().toggleComparison(config.id, other.id);
                // Show the chart: open the card (its table opens the chart on the request).
                if (!selected && expandedCardIndex !== index) handleExpandedIndexChange(index);
              },
            };
          }),
      });
    }
    if (canEdit && onUpdateSimulationConfig) {
      const copyRows = buildCopyMaterialsRows({ configs: simulationConfigs, sourceIndex: index, onUpdate: handleUpdateConfig });
      if (copyRows.length > 0) {
        customButtons.push({
          key: 'copy-materials',
          icon: <Copy className="h-3 w-3" />,
          label: COPY_MATERIALS.LABEL,
          subItems: copyRows.map((row) => ({
            key: row.key,
            label: row.label,
            onClick: (e) => { e.stopPropagation(); row.onClick(); },
          })),
        });
      }
      for (const row of buildSavedVisibilityRows({
        saved: config.savedObjectVisibility,
        onSave: (snapshot) => handleUpdateConfig(index, { savedObjectVisibility: snapshot }),
        onClear: () => handleUpdateConfig(index, { savedObjectVisibility: undefined }),
      })) {
        customButtons.push({
          key: row.key,
          icon: <Eye className="h-3 w-3" />,
          label: row.label,
          isActive: row.isActive,
          onClick: (e) => { e.stopPropagation(); row.onClick(); },
        });
      }
    }
    return customButtons;
  };

  const renderCard = (
    config: SimulationConfig,
    index: number,
    isExpanded: boolean,
    onToggleExpand: (index: number) => void,
    floating?: FloatingCardOptions,
  ) => {
    const isCompleted = config.state === 'completed';
    const isRunning = config.type !== 'resonance' && (config as any).isRunning;
    const hasResult = isCompleted;
    const singleIRMode = config.type === 'import-irs' && (config as any).irImportMode === 'single';

    // Simulation action button state
    const isSimulationType = isEngineSimulation(config);
    const hasReceivers = allReceivers.length > 0;
    const hasSounds = activeSoundscapeData.length > 0;
    const solverUnavailable = (config.type === 'pffdtd' && !pffdtdStatus.available)
      || (config.type === 'hybrid' && hybridUnavailableReason !== null);
    const isHybrid = config.type === 'hybrid';
    const hybridGpuWarning = isHybrid && config.type === 'hybrid'
      ? hybridWaveGpuWarning(
        config.settings,
        lastRunSchroederHz(config.hybridInfo) ?? hybridRoomEstimate?.schroederHz ?? null,
        acousticRegionExtents,
        gpuMemory?.available_bytes ?? null,
      )
      : null;
    const hybridChecking = isHybrid && preflightEntries[config.id]?.status === 'running';
    const actionButtonDisabled = isSimulationType
      && (!hasValidGeometry || !hasReceivers || !hasSounds || solverUnavailable || !!hybridGpuWarning || hybridChecking);
    const actionButtonDisabledReason = hybridGpuWarning ? hybridGpuWarning
      : hybridChecking ? 'Wait for the geometry check to finish'
      : solverUnavailable
      ? (config.type === 'hybrid' ? hybridUnavailableReason : pffdtdStatus.reason) ?? 'Wave solver unavailable'
      : !hasValidGeometry
      ? 'No geometry loaded'
      : !hasReceivers
        ? 'No listeners configured (all hidden)'
        : !hasSounds
          ? 'No sounds configured (all muted)'
          : undefined;

    // Choose Materials based on Type
    const currentMaterials = isEngineSimulation(config)
        ? pyroomMaterials
        : config.type === 'import-irs'
        ? pyroomMaterials
        : [];

    // Input signature of this card right now (marks an older preflight / voxel preview as outdated)
    const hasGeometryCheck = isGeometricSimulation(config);
    const preflightSignature = (() => {
      if (config.type === 'pffdtd') {
        const prepared = buildVoxelPreviewArgs(config);
        return prepared.ok ? prepared.signature ?? null : null;
      }
      if (!hasGeometryCheck) return null;
      const prepared = buildPreflightArgs(config);
      return prepared.ok ? prepared.args.signature : null;
    })();
    // Hybrid card with a wave part: its wave grid's voxel preview, shown in the Check step
    const hybridVoxelSignature = (() => {
      if (config.type !== 'hybrid' || !pffdtdStatus.available) return null;
      const prepared = buildVoxelPreviewArgs(config);
      return prepared.ok ? prepared.signature ?? null : null;
    })();

    const preflightControl: PreflightPanelControl | undefined = hasGeometryCheck ? {
      currentSignature: preflightSignature,
      onRun: () => runPreflightForCard(config),
      runBlocked: preflightBlockedIndex === index,
      onRunAnyway: () => {
        setPreflightBlockedIndex(null);
        void dispatchSimulation(index);
      },
      onDismissBlocked: () => setPreflightBlockedIndex(null),
      disabled: isRunning,
    } : undefined;

    // Hybrid card: Setup → Check → Run → Results. Check and Run replace the settings (the
    // material section stays mounted); while it runs, Setup and Check stay open to the user and the
    // Run step offers a re-run when the inputs changed. A run stopped by geometry errors (also a
    // Regenerate) shows Check so "Run anyway" is reachable.
    const chosenHybridStep = hybridSteps[config.id];
    const hybridView: HybridStep = !isRunning && preflightBlockedIndex === index
      ? 'check'
      : isRunning
        ? (chosenHybridStep === 'setup' || chosenHybridStep === 'check' ? chosenHybridStep : 'run')
        : isCompleted
          ? (chosenHybridStep === 'setup' || chosenHybridStep === 'check' ? chosenHybridStep : 'results')
          : (chosenHybridStep === 'check' || chosenHybridStep === 'run' ? 'check' : 'setup');
    const hybridReached: HybridStep = isRunning ? 'run' : isCompleted ? 'results' : hybridView;
    const hybridDirty = isHybrid && isCompleted && isGenerationDirty(config);
    const showHybridCheck = isHybrid && preflightControl !== undefined && hybridView === 'check';
    const runSignature = hybridRunSignatures[config.id];
    const hybridRunStep = isHybrid && isRunning && hybridView === 'run' ? (
      <HybridRunStep
        progress={(config as any).progress ?? 0}
        status={(config as any).status}
        lanes={(config as any).progressLanes ?? null}
        changedSinceStart={runSignature !== undefined && getGenerationSignature(config) !== runSignature}
        onRerun={() => rerunHybrid(index)}
        onStop={() => cancelSimulation(index)}
        waveAdjustment={config.type === 'hybrid' ? config.waveAdjustment ?? null : null}
        onChooseWaveOption={canEdit ? (option) => chooseHybridWaveOption(index, option) : undefined}
      />
    ) : undefined;
    const hybridStepBody = showHybridCheck && preflightControl
      ? (
        <HybridCheckPanel
          configId={config.id}
          {...preflightControl}
          // A completed card has no footer button: its Check step starts the run itself.
          onStart={isCompleted && !isRunning ? () => void runHybrid(index) : undefined}
          startDisabled={actionButtonDisabled}
          startDisabledReason={actionButtonDisabledReason}
          voxelPreview={config.type === 'hybrid' && hybridVoxelSignature !== null ? {
            currentSignature: hybridVoxelSignature,
            onRun: () => runVoxelPreviewForCard(config),
            disabled: isRunning,
          } : undefined}
        />
      )
      : !isCompleted ? hybridRunStep : undefined;
    // On a completed card the Results / Run views keep only the (headless) material section mounted.
    const hybridBodyHidden = isHybrid && isCompleted && (hybridView === 'results' || hybridView === 'run');

    // Simulation setup component — always rendered for non-resonance types
    // so that settings stay available regardless of completion state
    const simulationSetup = config.type !== 'resonance' && config.type !== 'import-irs' ? (
        <SimulationSetupContent
            config={config}
            index={index}
            viewerRef={viewerRef}
            worldTree={localWorldTree}
            availableMaterials={currentMaterials}
            filteringEnabled={filteringEnabled}
            isActive={isExpanded}
            onMaterialAssignmentsChange={(assignments, layerName, geometryObjectIds, scatteringAssignments) =>
              handleSpeckleMaterialAssignments(index, assignments, layerName, geometryObjectIds, scatteringAssignments)
            }
            onUpdateConfig={(updates) => handleUpdateConfig(index, updates)}
            onIsolationChange={(ids) => handleUpdateConfig(index, { speckleIsolatedObjectIds: ids } as any)}
            preflight={preflightControl}
            stepBody={hybridStepBody}
            bodyHidden={hybridBodyHidden}
            voxelPreview={config.type === 'pffdtd' ? {
              currentSignature: preflightSignature,
              onRun: () => runVoxelPreviewForCard(config),
              // a running simulation unlocks the preview once its own voxelisation is done
              disabled: (isRunning && !config.runVoxelised) || solverUnavailable,
            } : undefined}
        />
    ) : null;

    // Resonance content is rendered as beforeContent for resonance cards. The actual
    // beforeContent/afterContent assignment happens below the IR-import handlers so the
    // import-IRS body can be shared between its collecting (neutral) and completed (blue) states.
    const resonanceContent = config.type === 'resonance' ? (
        <ResonanceContent config={config} />
    ) : null;

    // After Content - results. The setup editors (which also keep the material
    // filtering/coloring effects mounted) live in the Card's settings section.
    // Build display name maps from current soundscapeData and receivers for the IR label override.
    // Collapse variants to one representative per prompt so a multi-copy sound counts as ONE
    // simulation source (one position, one IR per receiver) in the source count and saved positions.
    const { soundToPosKey: sourceSoundToPosKey, uniquePositions: renderUniqueSourcePositions } =
      groupSimulationSources(activeSoundscapeData ?? [], selectedVariants);

    const sourceDisplayNames: Record<string, string> = {};
    const currentSourcePositions: Record<string, [number, number, number]> = {};
    for (const [posKey, pos] of renderUniqueSourcePositions) {
      currentSourcePositions[posKey] = pos;
    }
    // An IR belongs to a simulated source position (simPosKey). Label it with the name of
    // EVERY sound whose current position is within SIMULATION_POSITION_MATCH_THRESHOLD of the
    // recorded simulation coordinate — not only the ones whose quantized posKey coincides.
    const simPositions = (config as any).simulationPositions as {
      sources: Record<string, [number, number, number]>;
    } | undefined;
    const simSourceEntries = Object.entries(simPositions?.sources ?? {});
    if (simSourceEntries.length > 0) {
      const posKeyToSourceNames = new Map<string, string[]>(simSourceEntries.map(([pk]) => [pk, []]));
      (activeSoundscapeData ?? []).forEach((s) => {
        const p = s.position;
        if (!p) return;
        for (const [pk, simPos] of simSourceEntries) {
          if (Math.hypot(simPos[0] - p[0], simPos[1] - p[1], simPos[2] - p[2]) <= SIMULATION_POSITION_MATCH_THRESHOLD) {
            posKeyToSourceNames.get(pk)!.push(s.display_name || s.id);
          }
        }
      });
      for (const [pk, names] of posKeyToSourceNames) {
        sourceDisplayNames[pk] = names.join(', ');
      }
    }
    // Per-sound current positions and display names for drift detection
    const currentSoundPositions: Record<string, [number, number, number]> = {};
    const currentSoundNames: Record<string, string> = {};
    (activeSoundscapeData ?? []).forEach((s) => {
      currentSoundPositions[s.id] = s.position;
      currentSoundNames[s.id] = s.display_name || s.id;
    });
    const receiverDisplayNames: Record<string, string> = {};
    (receivers ?? []).forEach((r) => {
      if (r.id) receiverDisplayNames[r.id] = r.name || r.id;
    });

    // Build receiverGroups: maps each individual receiver ID to a group
    // Regular receivers: groupId = receiver ID; grid listener points: groupId = parent grid listener ID
    const receiverGroups: Record<string, { groupId: string; groupName: string }> = {};
    (receivers ?? []).forEach((r) => {
      if (r.id) receiverGroups[r.id] = { groupId: r.id, groupName: r.name || r.id };
    });
    gridListeners.forEach((g) => {
      g.points.forEach((_, i) => {
        const pointId = `${g.id}-${i}`;
        receiverGroups[pointId] = { groupId: pointId, groupName: `${g.name || g.id} ${i + 1}` };
      });
    });

    // Current receiver positions for mismatch detection in SimulationResultContent
    const currentReceiverPositions: Record<string, [number, number, number]> = {};
    receivers.forEach((r) => { currentReceiverPositions[r.id] = r.position; });
    gridListeners.forEach((g) => {
      g.points.forEach((pt, i) => { currentReceiverPositions[`${g.id}-${i}`] = pt; });
    });

    const pairDefinitions = allReceivers.flatMap(({ id: receiverId }) =>
      Array.from(renderUniqueSourcePositions.keys()).map((posKey) => ({ sourceId: posKey, receiverId }))
    );
    const availableSourceCount = renderUniqueSourcePositions.size;
    const availableReceiverCount = allReceivers.length;

    const importIRMapping = (config as any).sourceReceiverIRMapping as Record<string, Record<string, ImpulseResponseMetadata>> | undefined;
    const missingPairCount = config.type === 'import-irs'
      ? pairDefinitions.filter(({ sourceId, receiverId }) => !importIRMapping?.[sourceId]?.[receiverId]).length
      : 0;

    const handlePairIRUploaded = (sourceId: string, receiverId: string, irMetadata: ImpulseResponseMetadata) => {
      const prevMapping = ((config as any).sourceReceiverIRMapping ?? {}) as Record<string, Record<string, ImpulseResponseMetadata>>;
      const nextMapping: Record<string, Record<string, ImpulseResponseMetadata>> = { ...prevMapping };
      nextMapping[sourceId] = { ...(nextMapping[sourceId] ?? {}), [receiverId]: irMetadata };

      const usedIds = new Set<string>();
      Object.values(nextMapping).forEach((receiverMap) => {
        Object.values(receiverMap).forEach((ir) => usedIds.add(ir.id));
      });

      handleUpdateConfig(index, {
        sourceReceiverIRMapping: nextMapping,
        importedIRIds: Array.from(usedIds),
        simulationResults: 'Manual IR import',
        state: 'completed',
        completedAt: Date.now(),
        simulationPositions: {
          sources: currentSourcePositions,
          receivers: currentReceiverPositions,
          soundToPosKey: Object.fromEntries(sourceSoundToPosKey.entries()),
          gridListeners: buildGridListenerSnapshot(gridListeners),
        },
      } as any);

      if (onIRImported) onIRImported();
    };

    const handlePairAssignmentCleared = (sourceId: string, receiverId: string) => {
      const prevMapping = ((config as any).sourceReceiverIRMapping ?? {}) as Record<string, Record<string, ImpulseResponseMetadata>>;
      if (!prevMapping[sourceId]?.[receiverId]) return;

      const nextMapping: Record<string, Record<string, ImpulseResponseMetadata>> = { ...prevMapping };
      const nextSourceMap = { ...(nextMapping[sourceId] ?? {}) };
      delete nextSourceMap[receiverId];

      if (Object.keys(nextSourceMap).length > 0) {
        nextMapping[sourceId] = nextSourceMap;
      } else {
        delete nextMapping[sourceId];
      }

      const usedIds = new Set<string>();
      Object.values(nextMapping).forEach((receiverMap) => {
        Object.values(receiverMap).forEach((ir) => usedIds.add(ir.id));
      });

      const hasRemaining = Object.keys(nextMapping).length > 0;
      handleUpdateConfig(index, {
        sourceReceiverIRMapping: hasRemaining ? nextMapping : undefined,
        importedIRIds: usedIds.size > 0 ? Array.from(usedIds) : undefined,
        state: hasRemaining ? 'completed' : 'idle',
      } as any);
    };

    // Single-IR-per-listener: assign one IR to every source pair under a listener
    const handleListenerIRUploaded = (pairs: Array<{ sourceId: string; receiverId: string }>, irMetadata: ImpulseResponseMetadata) => {
      const prevMapping = ((config as any).sourceReceiverIRMapping ?? {}) as Record<string, Record<string, ImpulseResponseMetadata>>;
      const nextMapping: Record<string, Record<string, ImpulseResponseMetadata>> = { ...prevMapping };
      for (const { sourceId, receiverId } of pairs) {
        nextMapping[sourceId] = { ...(nextMapping[sourceId] ?? {}), [receiverId]: irMetadata };
      }

      const usedIds = new Set<string>();
      Object.values(nextMapping).forEach((receiverMap) => {
        Object.values(receiverMap).forEach((ir) => usedIds.add(ir.id));
      });

      handleUpdateConfig(index, {
        sourceReceiverIRMapping: nextMapping,
        importedIRIds: Array.from(usedIds),
        simulationResults: 'Manual IR import',
        state: 'completed',
        completedAt: Date.now(),
        simulationPositions: {
          sources: currentSourcePositions,
          receivers: currentReceiverPositions,
          soundToPosKey: Object.fromEntries(sourceSoundToPosKey.entries()),
          gridListeners: buildGridListenerSnapshot(gridListeners),
        },
      } as any);

      if (onIRImported) onIRImported();
    };

    const handleListenerAssignmentCleared = (pairs: Array<{ sourceId: string; receiverId: string }>) => {
      const prevMapping = ((config as any).sourceReceiverIRMapping ?? {}) as Record<string, Record<string, ImpulseResponseMetadata>>;
      const nextMapping: Record<string, Record<string, ImpulseResponseMetadata>> = { ...prevMapping };

      for (const { sourceId, receiverId } of pairs) {
        if (!nextMapping[sourceId]?.[receiverId]) continue;
        const nextSourceMap = { ...nextMapping[sourceId] };
        delete nextSourceMap[receiverId];
        if (Object.keys(nextSourceMap).length > 0) {
          nextMapping[sourceId] = nextSourceMap;
        } else {
          delete nextMapping[sourceId];
        }
      }

      const usedIds = new Set<string>();
      Object.values(nextMapping).forEach((receiverMap) => {
        Object.values(receiverMap).forEach((ir) => usedIds.add(ir.id));
      });

      const hasRemaining = Object.keys(nextMapping).length > 0;
      handleUpdateConfig(index, {
        sourceReceiverIRMapping: hasRemaining ? nextMapping : undefined,
        importedIRIds: usedIds.size > 0 ? Array.from(usedIds) : undefined,
        state: hasRemaining ? 'completed' : 'idle',
      } as any);
    };

    // Reset mismatched objects to their simulation-time positions
    const handleResetPositions = (soundIds: string[], receiverIds: string[]) => {
      const simPositions = (config as any).simulationPositions as {
        sources: Record<string, [number, number, number]>;
        receivers: Record<string, [number, number, number]>;
        soundToPosKey?: Record<string, string>;
        gridListeners?: GridListenerSnapshot[];
      } | undefined;
      if (!simPositions) return;
      // soundIds are sound IDs — move each back to its simulation-time position
      for (const soundId of soundIds) {
        const posKey = simPositions.soundToPosKey?.[soundId];
        const pos = posKey ? simPositions.sources[posKey] : undefined;
        if (pos) updateSoundPosition(soundId, pos);
      }
      const gridSnapshots = simPositions.gridListeners ?? [];
      for (const id of receiverIds) {
        // Grid listener id → restore the grid card's x/y/z spacing, zOffset,
        // bounding box and linked object so its points recompute to sim-time values.
        const gridSnap = gridSnapshots.find((g) => g.id === id);
        if (gridSnap) {
          if (gridSnap.boundingBox) {
            setGridListenerBounds(id, gridSnap.selectedObjectIds, gridSnap.boundingBox);
          }
          updateGridListener(id, {
            xSpacing: gridSnap.xSpacing,
            ySpacing: gridSnap.ySpacing,
            zOffset: gridSnap.zOffset,
          });
          continue;
        }
        // Regular receiver — move back to its simulation-time position
        const pos = simPositions.receivers[id];
        if (pos) updateReceiverPosition(id, pos);
      }
    };


    // ── IR gain: peaks of the IRs assigned to THIS card, and the resulting safe offset range ──
    // The slider value is a flat offset added to each IR's peak; the range is trimmed to the
    // intersection of every assigned IR's mute (−peak) and clip (1−peak) thresholds.
    const irNormalizeEnabled = !!(config as any).irNormalizeEnabled;
    const { lo: safeLo, hi: safeHi, hasPeaks: hasAssignedPeaks } = computeIRGainSafeRange(
      (config as any).sourceReceiverIRMapping as Record<string, Record<string, ImpulseResponseMetadata>> | undefined,
      irPeaksByCard[index],
      irNormalizeEnabled
    );
    const derivedIRGain = (config as any).irGain ?? IMPULSE_RESPONSE.GAIN_OFFSET_DEFAULT;
    const displayedIRGain = Math.min(safeHi, Math.max(safeLo, derivedIRGain));
    const handleIRPeaksForCard = (peaks: Record<string, number>) => handleIRPeaksChange(index, peaks);

    // Shared SimulationResultContent element — used by both the read-only result list
    // (pyroomacoustics/pffdtd, and completed import-irs) and the import-irs body.
    const simResultContent = (
      <SimulationResultContent
          config={config}
          onClearIR={onClearIR}
          irRefreshTrigger={irRefreshTrigger}
          onIRHover={props.onIRHover}
          sourceDisplayNames={sourceDisplayNames}
          receiverDisplayNames={receiverDisplayNames}
          isExpanded={isExpanded}
          selectedMetric={(config as any).selectedGradientMetric ?? null}
          onMetricChange={(metric) => handleUpdateConfig(index, { selectedGradientMetric: metric } as any)}
          currentSoundPositions={currentSoundPositions}
          currentSoundNames={currentSoundNames}
          currentReceiverPositions={currentReceiverPositions}
          onResetPositions={handleResetPositions}
          receiverGroups={receiverGroups}
          onGoToReceiver={onGoToReceiver}
          fpsExitTrigger={fpsExitTrigger}
          forcedActiveGroupId={forcedActiveGroupId}
          pairDefinitions={config.type === 'import-irs' ? pairDefinitions : undefined}
          availableSourceCount={config.type === 'import-irs' ? availableSourceCount : undefined}
          availableReceiverCount={config.type === 'import-irs' ? availableReceiverCount : undefined}
          allowPairUploads={config.type === 'import-irs'}
          singleIRPerListener={singleIRMode}
          onPairIRUploaded={config.type === 'import-irs' ? handlePairIRUploaded : undefined}
          onPairAssignmentCleared={config.type === 'import-irs' ? handlePairAssignmentCleared : undefined}
          onListenerIRUploaded={config.type === 'import-irs' ? handleListenerIRUploaded : undefined}
          onListenerAssignmentCleared={config.type === 'import-irs' ? handleListenerAssignmentCleared : undefined}
          onBlueBackground={isCompleted}
          irGain={displayedIRGain}
          irNormalizeEnabled={irNormalizeEnabled}
          onIRPeaksChange={config.type === 'import-irs' ? handleIRPeaksForCard : undefined}
      />
    );

    // Import granularity — one IR per listener (simpler) vs per source–listener pair (precise).
    const importIrsGranularity = config.type === 'import-irs' ? (
      <div className="card-field">
        <label
          className="text-xxs"
          style={{ color: isCompleted ? 'var(--color-on-blue-muted)' : 'var(--color-secondary-hover)' }}
        >
          Import granularity
        </label>
        <div
          className="flex items-center gap-0.5 p-0.5 rounded-lg border"
          style={isCompleted
            ? { borderColor: 'var(--color-on-blue-faint)', backgroundColor: 'var(--color-blue-chip-bg)' }
            : { borderColor: 'var(--color-border-strong)', backgroundColor: 'var(--color-secondary-lighter)' }}
        >
          {([
            { mode: 'single', label: 'One per listener' },
            { mode: 'per-pair', label: 'One per pair' },
          ] as const).map(({ mode, label }) => {
            const isActive = mode === 'single' ? singleIRMode : !singleIRMode;
            return (
              <HoverTip
                key={mode}
                label={mode === 'single'
                  ? 'One IR per listener, applied to all its source pairs'
                  : 'One IR per source–listener pair'}
              >
                <button
                  onClick={() => handleUpdateConfig(index, { irImportMode: mode })}
                  className="flex-1 px-2 py-1 rounded text-[11px] font-medium transition-colors"
                  style={isActive
                    ? {
                        backgroundColor: isCompleted ? 'var(--color-on-blue)' : 'var(--color-primary)',
                        color: isCompleted ? 'var(--color-primary)' : 'var(--color-on-blue)',
                      }
                    : { color: isCompleted ? 'var(--color-on-blue-muted)' : 'var(--color-secondary-hover)' }}
                >
                  {label}
                </button>
              </HoverTip>
            );
          })}
        </div>
      </div>
    ) : null;

    // Advanced settings for the import-irs card (materials, IR gain, normalization).
    const importIrsAdvanced = config.type === 'import-irs' ? (
      <div>
        <button
          onClick={() => handleUpdateConfig(index, { advancedSettingsExpanded: !(config as any).advancedSettingsExpanded } as any)}
          aria-expanded={!!(config as any).advancedSettingsExpanded}
          className={`flex items-center gap-1.5 w-full text-left text-xs rounded transition-colors ${isCompleted ? 'text-on-blue-muted hover:text-on-blue hover:bg-[var(--color-blue-chip-bg)]' : 'text-secondary-hover hover:text-foreground'}`}
        >
          {(config as any).advancedSettingsExpanded ? <ChevronDown size={11} className="shrink-0" /> : <ChevronRight size={11} className="shrink-0" />}
          <span>Advanced settings</span>
        </button>
        {(config as any).advancedSettingsExpanded && (
          <div className="card-collapse-body card-stack">
            <ToggleField
              checked={!!(config as any).materialAssignmentsEnabled}
              onChange={(enabled) => handleUpdateConfig(index, { materialAssignmentsEnabled: enabled } as any)}
              label="Enable material assignment"
              onBlueBackground={isCompleted}
            />
            {(config as any).materialAssignmentsEnabled && (
              <SpeckleSurfaceMaterialsSection
                viewerRef={viewerRef}
                worldTree={localWorldTree}
                availableMaterials={currentMaterials}
                cardType="pyroomacoustics"
                filteringEnabled={filteringEnabled}
                isReadOnly={false}
                isActive={isExpanded}
                onMaterialAssignmentsChange={(assignments, layerName, geometryObjectIds, scatteringAssignments) => {
                  handleUpdateConfig(index, {
                    speckleMaterialAssignments: assignments,
                    speckleLayerName: layerName,
                    speckleGeometryObjectIds: geometryObjectIds,
                    speckleScatteringAssignments: scatteringAssignments,
                  } as any);
                }}
                initialAssignments={(config as any).speckleMaterialAssignments}
                initialLayerName={(config as any).speckleLayerName}
                initialScatteringAssignments={(config as any).speckleScatteringAssignments}
                initialIsolatedObjectIds={(config as any).speckleIsolatedObjectIds}
                onIsolationChange={(ids) => handleUpdateConfig(index, { speckleIsolatedObjectIds: ids } as any)}
              />
            )}
            <div className="card-stack--tight">
              {(() => {
                const applyIRGain = (value: number) => {
                  const clamped = Math.min(safeHi, Math.max(safeLo, value));
                  handleUpdateConfig(index, { irGain: clamped } as any);
                  if (onIRGainChange && index === activeSimulationIndex) {
                    onIRGainChange(index, clamped);
                  }
                };
                const markerCount = hasAssignedPeaks ? 2 : 0;
                return (
                  <>
                    <RangeSlider
                      label="IR Gain"
                      value={displayedIRGain}
                      min={safeLo}
                      max={safeHi}
                      step={IMPULSE_RESPONSE.GAIN_OFFSET_STEP}
                      precision={2}
                      defaultValue={Math.min(safeHi, Math.max(safeLo, IMPULSE_RESPONSE.GAIN_OFFSET_DEFAULT))}
                      showLabels={markerCount === 0}
                      minLabel={safeLo.toFixed(2)}
                      maxLabel={safeHi.toFixed(2)}
                      markers={hasAssignedPeaks
                        ? [
                            { value: safeLo, label: 'mute' },
                            { value: safeHi, label: 'clip' },
                          ]
                        : undefined}
                      onBlueBackground={isCompleted}
                      onChange={applyIRGain}
                      hoverText={hasAssignedPeaks
                        ? 'Flat offset added to every assigned IR peak. Negative lowers toward mute, positive raises toward clipping.'
                        : undefined}
                    />
                    <p
                      className="text-[10px]"
                      style={isCompleted
                        ? { color: 'var(--color-on-blue-muted)' }
                        : { color: 'var(--color-secondary-hover)' }}
                    >
                      {hasAssignedPeaks
                        ? `Peak offset: mute at ${safeLo.toFixed(2)}, clip at ${safeHi.toFixed(2)}.`
                        : 'Import IRs to trim the gain range to their clip/mute thresholds.'}
                    </p>
                  </>
                );
              })()}
            </div>
            <ToggleField
              checked={!!(config as any).irNormalizeEnabled}
              onChange={(enabled) => {
                // Normalize collapses every assigned IR to peak 1, so the safe offset range
                // changes; clamp the stored gain into the new range before applying.
                const nextRange = computeIRGainSafeRange(
                  (config as any).sourceReceiverIRMapping as Record<string, Record<string, ImpulseResponseMetadata>> | undefined,
                  irPeaksByCard[index],
                  enabled
                );
                const nextGain = Math.min(nextRange.hi, Math.max(nextRange.lo, (config as any).irGain ?? 0));
                handleUpdateConfig(index, { irNormalizeEnabled: enabled, irGain: nextGain } as any);
                if (onIRNormalizeChange && index === activeSimulationIndex) {
                  onIRNormalizeChange(index, enabled);
                }
                if (onIRGainChange && index === activeSimulationIndex) {
                  onIRGainChange(index, nextGain);
                }
              }}
              label={`Normalize IR (peak to ${IMPULSE_RESPONSE.NORMALIZATION_SCALE})`}
              onBlueBackground={isCompleted}
            />
          </div>
        )}
      </div>
    ) : null;

    // The import-irs body renders in the beforeContent slot while collecting (neutral
    // surface) and in the afterContent slot once IRs exist (solid blue card).
    const importIrsContent = config.type === 'import-irs' ? (
      <>
        {importIrsGranularity}
        {simResultContent}
        {importIrsAdvanced}
      </>
    ) : null;

    // Wave-based runs: grid problems reported after voxelising (during polling, then with the result)
    const runProblems = config.type === 'pffdtd' && config.runProblems?.length
      ? <PffdtdRunProblems problems={config.runProblems} />
      : null;

    // Hybrid card: the step bar above the card's body (on-blue once generated). Setup's reset
    // restores the last run's settings when they changed; Results then offers a re-run.
    const resetHybrid = () => {
      const patch = getGenerationRevertPatch(config);
      if (patch) handleUpdateConfig(index, patch as Partial<SimulationConfig>);
    };
    const hybridStepBar = isHybrid ? (
      <HybridStepBar
        step={hybridView}
        reached={hybridReached}
        running={isRunning}
        onBlue={isCompleted}
        clickable={isRunning ? ['setup', 'check', 'run'] : isCompleted ? ['setup', 'check', 'results'] : ['setup', 'check']}
        onReset={hybridDirty && !isRunning && canEdit ? resetHybrid : undefined}
        onStep={canEdit
          ? (step) => {
            setPreflightBlockedIndex((cur) => (cur === index ? null : cur));
            if (step === 'check' && !isRunning) openHybridCheck(config);
            else setHybridStep(config.id, step);
          }
          : undefined}
      />
    ) : null;
    const hybridCompletedBody = isHybrid && isCompleted ? (
      hybridView === 'setup' || hybridView === 'check' ? (
        <>{simulationSetup}</>
      ) : (
        <>
          {simulationSetup}
          {hybridRunStep}
          {hybridDirty && !isRunning && canEdit && (
            <HybridRerunPrompt onRunNow={() => void runHybrid(index)} onCheckFirst={() => openHybridCheck(config)} />
          )}
          {simResultContent}
        </>
      )
    ) : null;

    const beforeContent = config.type === 'resonance'
      ? resonanceContent
      : config.type === 'import-irs'
        ? (!isCompleted ? importIrsContent : undefined)
        : (!isCompleted ? <>{hybridStepBar}{simulationSetup}{runProblems}</> : undefined);

    // Collapsed header summary for the import-irs card: awaiting vs x/N assigned.
    const importIrsCollapsedInfo = (() => {
      if (config.type !== 'import-irs') return getSimulationResultCollapsedInfo(config);
      const total = pairDefinitions.length;
      const assigned = total - missingPairCount;
      if (total === 0) return 'Awaiting IRs';
      if (assigned <= 0) return `Awaiting IRs (0/${total})`;
      if (assigned >= total) return `(${assigned} IR${assigned === 1 ? '' : 's'})`;
      return `(${assigned}/${total} assigned)`;
    })();

    const afterContent = isCompleted ? (
        <>
          {confirmRemoveIndex === index && (
            <ConfirmDialog
              message="Remove this simulation and its results?"
              variant="danger"
              confirmLabel="Remove"
              onConfirm={() => {
                setConfirmRemoveIndex(null);
                onRemoveSimulationConfig?.(index);
              }}
              onCancel={() => setConfirmRemoveIndex(null)}
            />
          )}
          {/* Simulated on another model version: outdated above tolerance (still playable) */}
          {isEngineSimulation(config) && (
            <SimulationOutdatedNotice config={config} onRerun={() => void runSimulation(index)} />
          )}
          {runProblems}
          {/* FPS mode warning: shown when this card is active, audio is actually playing, and user is not in listener view */}
          {/* {index === activeSimulationIndex && isExpanded && isAudioActuallyPlaying && !isFPSModeActive && (
            <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-error/10 border border-error/40 text-error text-xs">
              <span className="font-bold shrink-0 mt-0.5">⚠</span>
              <span>Not in listener mode — use <strong>Go to Listener</strong> to auralize from a receiver&apos;s perspective.</span>
            </div>
          )}
          {config.type === 'import-irs' && missingPairCount > 0 && (
            <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-warning/10 border border-warning/40 text-warning text-xs">
              <span className="font-bold shrink-0 mt-0.5">!</span>
              <span>{missingPairCount} source-listener pair{missingPairCount === 1 ? '' : 's'} still need an IR. Auralization stays disabled for listener groups with missing assignments.</span>
            </div>
          )} */}
          {hybridStepBar}
          {hybridCompletedBody ?? (config.type === 'import-irs' ? importIrsContent : simResultContent)}
        </>
    ) : undefined;

    const customButtons = buildSimulationMenu(index);
    if (floating?.extraMenu) customButtons.push(...floating.extraMenu);

    // Derive the service version for this card type
    const cardVersion = (() => {
      let versionLine: string | undefined;
      if (config.type === 'resonance') {
        // Frontend-only engine — version is a local constant, not a backend service.
        versionLine = `resonance-audio ${RESONANCE_AUDIO.VERSION}`;
      } else if (!serviceVersions) {
        return undefined;
      } else if (config.type === 'pyroomacoustics') {
        // The ray-tracing card runs on compas_acoustics unless it picked the legacy engine.
        const ca = serviceVersions.compas_acoustics;
        const v = resolveEngine(config.settings, engineCapabilities) === GA_ENGINE.COMPAS_ACOUSTICS && ca
          ? ca
          : serviceVersions.pyroomacoustics;
        versionLine = `${v.name} ${v.version}`;
      } else if (config.type === 'pffdtd') {
        const v = serviceVersions.pffdtd;
        versionLine = v ? `${v.name} ${v.version}` : undefined;
      } else if (config.type === 'hybrid') {
        const wave = serviceVersions.pffdtd;
        const ca = serviceVersions.compas_acoustics;
        const rays = ca ? `${ca.name} ${ca.version}` : 'compas_acoustics';
        versionLine = wave ? `${wave.name} ${wave.version} + ${rays}` : rays;
      }
      return versionLine;
    })();

    return (
        <Card
            config={config}
            index={index}
            isExpanded={isExpanded}
            hasResult={hasResult}
            isRunning={isRunning}
            progress={(config as any).progress ?? 0}
            status={(config as any).status}
            progressLanes={(config as any).progressLanes ?? null}
            error={(config as any).error}
            onToggleExpand={() => onToggleExpand(index)}
            onUpdateConfig={(idx, updates) => handleUpdateConfig(idx, updates)}
            onRemove={() => {
              if (!onRemoveSimulationConfig) return;
              // Floating cards already confirmed through their bottom-right trash button.
              if (!isCompleted || floating) { onRemoveSimulationConfig(index); return; }
              // Generated results are costly to recompute — confirm inside the (expanded) card.
              setConfirmRemoveIndex(index);
              if (!isExpanded) setExpandedCardIndex(index);
            }}
            onDismissError={(idx) => handleUpdateConfig(idx, { error: null } as any)}
            beforeContent={beforeContent}
            afterContent={afterContent}
            // Completed ray-tracing / wave-based cards: editable settings + Regenerate
            // (footerPrefix dots also sit left of Regenerate)
            // (the hybrid card: its steps replace the settings section and Regenerate)
            settingsContent={isSimulationType && isCompleted && !isHybrid ? simulationSetup : undefined}
            settingsDirty={isSimulationType && isCompleted && !isHybrid && isGenerationDirty(config)}
            onRegenerate={isSimulationType && !isHybrid ? () => runSimulation(index) : undefined}
            onRevertSettings={isSimulationType ? () => {
              // Settings + material assignments of the last run (materials re-sync
              // into the Object Explorer through SpeckleSurfaceMaterialsSection).
              const patch = getGenerationRevertPatch(config);
              if (patch) handleUpdateConfig(index, patch as Partial<SimulationConfig>);
            } : undefined}
            modifiedSettings={isSimulationType && isCompleted ? getModifiedGenerationFields(config) : undefined}
            onSettingsExpandedChange={isSimulationType
              ? (open) => handleCardSettingsExpandedChange(config.id, open)
              : undefined}
            onReduce={floating?.onReduce}
            // Power: completed IR cards use activeSimulationIndex; Resonance uses activeResonanceIds
            onTogglePower={config.type === 'resonance'
              ? () => { useAcousticsSimulationStore.getState().toggleResonanceActive(config.id); }
              : isCompleted && onSetActiveSimulation
                ? () => onSetActiveSimulation(activeSimulationIndex === index ? null : index)
                : undefined}
            isPoweredOn={config.type === 'resonance'
              ? activeResonanceIds.includes(config.id)
              : activeSimulationIndex === index}
            closeButtonTitle="Remove simulation"
            removeConfirmMessage={isCompleted ? 'Remove this simulation and its results?' : 'Remove this simulation?'}
            customButtons={customButtons.length > 0 ? customButtons : undefined}
            renameRequest={renameRequest?.index === index ? renameRequest.seq : undefined}
            // Simulation action button props (for pyroomacoustics/pffdtd)
            // Hybrid card: Setup's button opens the Check step; Check's starts the run
            onRun={isSimulationType
              ? isHybrid && hybridView === 'setup'
                ? async () => openHybridCheck(config)
                : isHybrid
                  ? async () => await runHybrid(index)
                  : async () => await runSimulation(index)
              : undefined}
            onCancel={isSimulationType ? () => cancelSimulation(index) : undefined}
            footerPrefix={isSimulationType ? <SimulationSummaryBar /> : undefined}
            actionButtonLabel={isHybrid && hybridView === 'setup' ? 'Check geometry' : 'Start Simulation'}
            runProgressInBody={isHybrid}
            actionButtonDisabled={actionButtonDisabled}
            actionButtonDisabledReason={actionButtonDisabledReason}
            actionButtonColor='primary'
            color="primary"
            version={cardVersion}
            // Share view: "Simulation settings ⌄" (solve time + settings) instead of the bare solve time.
            footerNote={isEngineSimulation(config) && isCompleted && canEdit ? <SimulationSolveTime config={config} /> : undefined}
            beforeSettingsSummary={isEngineSimulation(config) && isCompleted && !canEdit
              ? <SimulationSettingsRecap config={config} />
              : undefined}
            headerBadge={isEngineSimulation(config) && isCompleted
              ? <SimulationVersionBadge config={config} />
              : undefined}
            collapsedInfo={importIrsCollapsedInfo}
        />
    );
  };

  if (presentation === 'bubbles') {
    // A reduced bubble card is not rendered at all, so its headless material
    // section (store activation + viewer colors) would unmount with it. Keep the
    // active simulation's materials showing in Acoustics view while no card is
    // open — exactly as if its card were expanded. The share view's read-only
    // card has no settings section (where that section lives), so there it
    // always stays mounted.
    const activeConfig = activeSimulationIndex !== null ? simulationConfigs[activeSimulationIndex] : undefined;
    const reducedActiveMaterials = (expandedCardIndex === null || !canEdit)
      && activeSimulationIndex !== null
      && activeConfig
      && isEngineSimulation(activeConfig) ? (
        <SpeckleSurfaceMaterialsSection
          key={activeConfig.id ?? activeSimulationIndex}
          viewerRef={viewerRef}
          worldTree={localWorldTree}
          availableMaterials={pyroomMaterials}
          cardType={materialColumnsType(activeConfig)}
          filteringEnabled={filteringEnabled}
          isReadOnly
          isActive
          onMaterialAssignmentsChange={(assignments, layerName, geometryObjectIds, scatteringAssignments) =>
            handleSpeckleMaterialAssignments(activeSimulationIndex, assignments, layerName, geometryObjectIds, scatteringAssignments)
          }
          initialAssignments={(activeConfig as any).speckleMaterialAssignments}
          initialLayerName={(activeConfig as any).speckleLayerName}
          initialScatteringAssignments={(activeConfig as any).speckleScatteringAssignments}
          initialIsolatedObjectIds={(activeConfig as any).speckleIsolatedObjectIds}
          onIsolationChange={(ids) => handleUpdateConfig(activeSimulationIndex, { speckleIsolatedObjectIds: ids } as any)}
        />
      ) : null;

    const openBubbleCard = (index: number) => {
      setExpandedCardIndex(index);
      setRenameRequest(null);
      useUIStore.getState().setExpandedSimulationTabIndex(index);
      const opened = simulationConfigs[index];
      if (opened?.type === 'resonance') {
        powerOnResonance(opened.id);
      } else if (opened && viewMode !== 'dark' && canEdit) {
        // The share view keeps the viewer's chosen view mode.
        setViewMode('acoustic');
      }
    };

    return (
      <>
        {reducedActiveMaterials}
        <AcousticsBubbles
          simulationConfigs={simulationConfigs}
          activeSimulationIndex={activeSimulationIndex}
          activeResonanceIds={activeResonanceIds}
          openIndex={expandedCardIndex}
          availableTypes={AVAILABLE_TYPES}
          onAddItem={handleAddItem}
          onSetActiveSimulation={onSetActiveSimulation}
          buildMenu={canEdit ? buildSimulationMenu : undefined}
          onRename={canEdit && onUpdateSimulationConfig ? (index) => {
            if (expandedCardIndex !== index) openBubbleCard(index);
            setRenameRequest({ index, seq: Date.now() });
          } : undefined}
          onOpen={openBubbleCard}
          onReorder={canEdit && !isAnySimulationRunning ? handleReorderSimulations : undefined}
          onReduce={() => {
            // Reduce is not deactivate: the auralization keeps running with the panel closed.
            setExpandedCardIndex(null);
            setRenameRequest(null);
            useUIStore.getState().setExpandedSimulationTabIndex(null);
          }}
          renderCard={renderCard}
        />
      </>
    );
  }

  return (
    <div className="flex flex-col min-h-0 gap-4">
      <div className="flex-1">
        <CardSection
          items={simulationConfigs}
          availableTypes={AVAILABLE_TYPES}
          emptyMessage="No acoustic simulation configured."
          statusLabel="simulation"
          addButtonTitle="Add acoustic simulation"
          onAddItem={handleAddItem}
          renderCard={renderCard}
          color="primary"
          header={header}
          expandedIndex={expandedCardIndex}
          onExpandedIndexChange={handleExpandedIndexChange}
          onReorder={handleReorderSimulations}
          onDuplicate={(from, toInsertion) => {
            duplicateConfigAt(from, toInsertion);
          }}
        />
     </div>

     <div className="flex-1" />

    </div>
  );
}

// ============================================================================
// Simple-mode presentation
// ============================================================================

/** Extra Card props used when a card floats beside its bubble (Simple mode). */
export interface FloatingCardOptions {
  onReduce: () => void;
  extraMenu?: CustomMenuItem[];
}

/** Viewer objects whose click keeps an open simulation card (it scrolls to their IRs). */
const SIM_CARD_KEEP_ON_TYPES = ['sound', 'receiver', 'grid-receiver'] as const;

interface AcousticsBubblesProps {
  simulationConfigs: SimulationConfig[];
  activeSimulationIndex: number | null;
  activeResonanceIds: string[];
  openIndex: number | null;
  availableTypes: CardTypeOption[];
  onAddItem: (type: CardType) => void;
  onSetActiveSimulation?: (index: number | null) => void;
  onOpen: (index: number) => void;
  onReduce: () => void;
  /** Right-click menu rows — the expanded card's own. Undefined = no menu (read-only). */
  buildMenu?: (index: number) => CustomMenuItem[];
  /** "Rename" row of the menu: opens the card with its title editable. */
  onRename?: (index: number) => void;
  /** Drag a bubble to a new place (config indices). Undefined = not reorderable. */
  onReorder?: (from: number, to: number) => void;
  renderCard: (
    config: SimulationConfig,
    index: number,
    isExpanded: boolean,
    onToggleExpand: (index: number) => void,
    floating?: FloatingCardOptions,
  ) => React.ReactNode;
}

/** Runtime execution fields shared by pyroom / pffdtd / import cards (absent on resonance). */
function simRuntime(config: SimulationConfig): { isRunning: boolean; progress: number; status?: string; error?: string | null } {
  const c = config as Partial<{ isRunning: boolean; progress: number; status: string; error: string | null }>;
  return {
    isRunning: config.type !== 'resonance' && !!c.isRunning,
    progress: c.progress ?? 0,
    status: c.status,
    error: c.error,
  };
}

/**
 * Top-right column of simulation bubbles.
 * Click: open / reduce the card only. Ready (completed / resonance) bubbles
 * carry a power button in their hover flyout (auralization on / off); the card
 * floats beside the column (no wrapper) with the same power button and a "−"
 * in its header. Bubbles can be dragged up / down to reorder them (not while a
 * simulation runs). A click on the hover label opens the card. Share view: a
 * click on a simulation that is off turns it on; on the active one, it opens.
 */
function AcousticsBubbles({
  simulationConfigs,
  activeSimulationIndex,
  activeResonanceIds,
  openIndex,
  availableTypes,
  onAddItem,
  onSetActiveSimulation,
  onOpen,
  onReduce,
  buildMenu,
  onRename,
  onReorder,
  renderCard,
}: AcousticsBubblesProps) {
  const [addMenu, setAddMenu] = useState<{ x: number; y: number } | null>(null);
  const [simMenu, setSimMenu] = useState<{ x: number; y: number; index: number } | null>(null);
  // Rows are built from the live config on every render, so labels reflect what is saved now.
  const simMenuItems = simMenu && buildMenu ? buildMenu(simMenu.index) : [];
  const columnSpace = useBubbleColumnSpace();
  // Share view: only the simulations linked to the powered scene (null = all).
  const linkedIds = useShareLinkedSimulations();
  const shown = useMemo(
    () => simulationConfigs
      .map((config, index) => ({ config, index }))
      .filter(({ config }) => !linkedIds || linkedIds.has(config.id)),
    [simulationConfigs, linkedIds],
  );
  const simulationCount = shown.length;
  // An open card whose simulation was just filtered out closes.
  const openHidden = openIndex !== null && !shown.some((s) => s.index === openIndex);
  useEffect(() => {
    if (openHidden) onReduce();
  }, [openHidden, onReduce]);

  // Acoustics and Listeners share the right edge's height budget.
  useEffect(() => {
    useUIStore.getState().setBubbleColumnCount('acoustics', simulationCount);
    return () => useUIStore.getState().setBubbleColumnCount('acoustics', 0);
  }, [simulationCount]);

  // A sound sphere / listener click focuses its IR in the open card: it never reduces it.
  useDismissOnSceneClick(
    onReduce,
    openIndex !== null,
    () => useUIStore.getState().showObjectExplorer,
    SIM_CARD_KEEP_ON_TYPES,
  );

  const isReady = (config: SimulationConfig) => config.state === 'completed' || config.type === 'resonance';
  const canEdit = useCanEdit();

  const isActiveAt = (index: number) => {
    const config = simulationConfigs[index];
    return config?.type === 'resonance' ? activeResonanceIds.includes(config.id) : activeSimulationIndex === index;
  };
  /** Share view: a ready simulation that is off — a click turns it on instead of opening it. */
  const activatesOnClick = (index: number) => {
    const config = simulationConfigs[index];
    return !canEdit && !!config && isReady(config) && !isActiveAt(index);
  };

  // Share view: the first click turns the simulation on (and reduces any open
  // card); a click on the active one expands / reduces it.
  const handleClick = (index: number) => {
    if (activatesOnClick(index)) {
      if (openIndex !== null) onReduce();
      const config = simulationConfigs[index];
      if (config.type === 'resonance') useAcousticsSimulationStore.getState().toggleResonanceActive(config.id);
      else onSetActiveSimulation?.(index);
      return;
    }
    if (openIndex === index) {
      onReduce();
      return;
    }
    onOpen(index);
  };

  const openConfig = openIndex !== null ? simulationConfigs[openIndex] : undefined;
  // The open card and the docked DAW overlap: whichever was clicked last is on top.
  const frontLayer = useBubbleFrontLayer(openIndex);
  const columnTop = SIMPLE_MODE.RIGHT_TOP_OFFSET + BUBBLE_LABEL_HEIGHT;
  const runningIndex = simulationConfigs.findIndex((c) => simRuntime(c).isRunning);
  const focusConfigIndex = openIndex ?? activeSimulationIndex ?? (runningIndex >= 0 ? runningIndex : null);
  // The column scrolls by bubble position, which differs from the config index once filtered.
  const focusPosition = shown.findIndex((s) => s.index === focusConfigIndex);
  const focusIndex = focusPosition >= 0 ? focusPosition : null;

  return (
    <>
      <BubbleHeading style={{ right: SIMPLE_MODE.EDGE_MARGIN, top: SIMPLE_MODE.RIGHT_TOP_OFFSET }}>
        Acoustics
      </BubbleHeading>
      <BubbleScrollColumn
        id={SIMPLE_MODE.ACOUSTICS_COLUMN_ID}
        availablePx={columnSpace.acoustics}
        focusIndex={focusIndex}
        align="flex-end"
        labelSide="left"
        style={{ right: SIMPLE_MODE.EDGE_MARGIN, top: columnTop, zIndex: SIMPLE_MODE.Z_INDEX }}
        onReorder={onReorder
          ? (from, to) => {
            const fromIndex = shown[from]?.index;
            const toIndex = shown[to]?.index;
            if (fromIndex !== undefined && toIndex !== undefined) onReorder(fromIndex, toIndex);
          }
          : undefined}
        items={shown.map(({ config, index }) => {
          const rt = simRuntime(config);
          const label = config.display_name || CARD_TYPE_LABELS[config.type] || 'Simulation';
          const isActive = isActiveAt(index);
          const action = activatesOnClick(index)
            ? 'click to turn on'
            : openIndex === index ? 'click to reduce' : 'click to open';
          const detail = rt.isRunning
            ? rt.status || 'Running…'
            : isReady(config)
              ? `${isActive ? 'Active' : 'Off'} — ${action}`
              : `Not simulated yet — ${action}`;
          return (
            <Bubble
              key={config.id ?? index}
              id={bubbleAnchorId(SIM_LINK_COLUMN, index)}
              label={label}
              detail={detail}
              icon={<SimulationTypeIcon type={config.type} size={SIMPLE_MODE.BUBBLE_SIZE / 2} />}
              labelSide="left"
              ready={isReady(config)}
              selected={isActive}
              status={rt.isRunning ? 'running' : rt.error ? 'error' : 'idle'}
              progress={rt.progress / 100}
              onClick={() => handleClick(index)}
              onTogglePower={isReady(config)
                ? config.type === 'resonance'
                  ? () => { useAcousticsSimulationStore.getState().toggleResonanceActive(config.id); }
                  : onSetActiveSimulation
                    ? () => onSetActiveSimulation(isActive ? null : index)
                    : undefined
                : undefined}
              powerTitle={isActive ? 'Disable simulation' : 'Enable simulation'}
              onLabelClick={() => { if (openIndex !== index) onOpen(index); }}
              onContextMenu={buildMenu
                ? (e) => setSimMenu({ x: e.clientX, y: e.clientY, index })
                : undefined}
            />
          );
        })}
        addButton={
          <BubbleAddButton
            label="Add acoustic simulation"
            labelSide="left"
            active={addMenu !== null}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setAddMenu({ x: rect.left, y: rect.bottom + SIMPLE_MODE.BUBBLE_GAP });
            }}
          />
        }
      />

      {addMenu && (
        <ContextMenu
          x={addMenu.x}
          y={addMenu.y}
          title="Add simulation"
          items={availableTypes
            .filter((t) => t.enabled !== false)
            .map((t) => ({ key: t.type, label: t.label, onClick: () => onAddItem(t.type) }))}
          onClose={() => setAddMenu(null)}
        />
      )}

      {simMenu && (simMenuItems.length > 0 || onRename) && (
        <CardContextMenu
          x={simMenu.x}
          y={simMenu.y}
          items={simMenuItems}
          onRename={onRename ? () => onRename(simMenu.index) : undefined}
          onClose={() => setSimMenu(null)}
        />
      )}

      {openConfig && openIndex !== null && (
        <BubbleLink anchorId={bubbleAnchorId(SIM_LINK_COLUMN, openIndex)} panelId={bubblePanelId(SIM_LINK_COLUMN)} />
      )}
      {openConfig && openIndex !== null && (
        <div
          id={bubblePanelId(SIM_LINK_COLUMN)}
          className="bubble-card-host"
          onPointerDownCapture={frontLayer.onPointerDownCapture}
          style={{
            right: SIMPLE_MODE.EDGE_MARGIN + SIMPLE_MODE.BUBBLE_SIZE + SIMPLE_MODE.PANEL_GAP,
            top: columnTop,
            width: SIMPLE_MODE.PANEL_WIDTH,
            maxHeight: SIMPLE_MODE.PANEL_MAX_HEIGHT,
            zIndex: frontLayer.zIndex,
          }}
        >
          {renderCard(openConfig, openIndex, true, onReduce, { onReduce })}
        </div>
      )}
    </>
  );
}
