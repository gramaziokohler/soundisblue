"use client";

/** Main client page that orchestrates the Speckle scene, sidebars, soundscape load and autosave, and job recovery. */

import { isEngineSimulation, type AcousticSimulationMode as SimulationCardMode } from '@/types/acoustics';
import { getSandboxResonanceBoundsFromScene } from '@/lib/three/placeholder-room-manager';
import { useEffect, useState, useCallback, useRef, useMemo, Suspense } from "react";
import { useRouter } from "next/navigation";
import { SpeckleScene } from "@/components/scene/SpeckleScene";
import { Sidebar } from "@/components/layout/Sidebar";
import { RightSidebar } from "@/components/layout/RightSidebar";
import { SimpleSoundscapes } from "@/components/simple/SimpleSoundscapes";
import { ShareTutorial } from "@/components/share/ShareTutorial";
import { HomeSceneComposer } from "@/components/simple/HomeSceneComposer";
import { registerSendToSoundGeneration } from "@/store/sceneWorkflowStore";
import type { SidebarProps } from "@/types/components";
import { AdvancedSettingsPanel } from "@/components/scene/AdvancedSettingsPanel";
import { SoundEditorWindow } from "@/components/audio/fx/SoundEditorWindow";
import { ErrorToast } from "@/components/ui/ErrorToast";
import { CustomMaterialDialogsHost } from "@/components/acoustics/CustomMaterialDialogsHost";
import { DirectivityDialogsHost } from "@/components/acoustics/DirectivityDialogsHost";
import { useApiErrorHandler } from "@/hooks/useApiErrorHandler";
import { useObjectSelectionPhase } from "@/hooks/useObjectSelectionPhase";
import { buildEntityFromObjectId, resolveEntityByNameLayer } from "@/lib/three/speckle-entity-utils";
import {
  useAudioControlsStore,
  useFileUploadStore,
  useSoundscapeStore,
  useAnalysisStore,
  useSpeckleStore,
  useReceiversStore,
  useAcousticsSimulationStore,
  usePyroomAcousticsStore,
  useSEDStore,
  useRightSidebarStore,
  useAcousticLayerStore,
  useShareConfigStore,
  useShareViewStore,
  selectShareConfig,
  pruneShareConfig,
  getAcousticSelectionForSave,
  restoreAcousticSelection,
  useUIStore,
  selectHasSaveTarget,
  useGridListenersStore,
  useErrorsStore,
  useCardFlowStore,
  useWorkspaceStore,
  selectIsReadOnlyWorkspace,
  useAreaDrawingStore,
  notifyError,
  runWithoutUndo,
  clearUndoHistory,
  useModelVersionStore,
  useStudyStore,
} from "@/store";
import { entityIdentities, rebaseGeometryReconciliation, type EntityReconciliation } from "@/store/geometryReconciliationUndo";
import type { LinkReconciliationItem } from "@/store";
import { useSpeckleEngineStore } from "@/store/speckleEngineStore";
import { syncExpertNavigation } from "@/store/sceneWorkflowStore";
import * as THREE from "three";
import { useAudioNormalization } from "@/hooks/useAudioNormalization";
import { useUserPreferencesSync } from "@/hooks/useUserPreferencesSync";
import { clearChosenModels, reapplyUserPreferences } from "@/lib/user-preferences-sync";
import { useAudioOrchestrator } from "@/hooks/useAudioOrchestrator";
import { useAudioOutputDeviceSync } from "@/hooks/useAudioOutputDeviceSync";
import { useAmbisonicSendSync } from "@/hooks/useAmbisonicSendSync";
import { usePerformanceSources } from "@/hooks/usePerformanceSources";
import { useCrashReporter } from "@/hooks/useCrashReporter";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { ViewerRecoveryPanel } from "@/components/scene/ViewerRecoveryPanel";
import { reportSceneRenderError } from "@/lib/diagnostics/crash-reporter";
import { useIRSwapIndicator } from "@/hooks/useIRSwapIndicator";
import { useIRCacheBudgetSync } from "@/hooks/useIRCacheBudgetSync";
import { usePffdtdFreeMovement } from "@/hooks/usePffdtdFreeMovement";
import { applyOutputDevice } from "@/lib/audio/output-device";
import { useViewportScale } from "@/hooks/useViewportScale";
import { useUndoRedo } from "@/hooks/useUndoRedo";
import { scheduleUndoSafeDeletion } from "@/lib/undo-safe-deletion";
import { useGlobalShortcuts } from "@/hooks/useGlobalShortcuts";
import { useJobRecovery, discoverRunningWorkspaceJobs, reconcileFinishedSimulations } from "@/hooks/useJobRecovery";
import { useApplySavedObjectVisibility } from "@/hooks/useApplySavedObjectVisibility";
import { useModelVersionSession } from "@/hooks/useModelVersionSession";
import { useProjectFromUrl } from "@/hooks/useProjectFromUrl";
import { useListenerOrientationAutosave } from "@/hooks/useListenerOrientationAutosave";
import { useStudyLogging } from "@/hooks/useStudyLogging";
import { logStudyEvent } from "@/lib/study/studyLogger";
import { apiService } from "@/services/api";
import { API_BASE_URL, DEFAULT_BACKGROUND_DURATION_SECONDS, DEFAULT_DBFS, DEFAULT_NUM_SOUNDS, RECEIVER_CONFIG, SPIRAL_PLACEMENT, DEFAULT_LISTENER_ORIENTATION, TTS_DEFAULT_LANGUAGE, SANDBOX_MODEL_ID, WORKSPACE_MESSAGES, STUDY_LOG, SCENE_TRANSFER, SHARE_VIEW, VIEWER_RECOVERY } from "@/utils/constants";
import { notifyPrivateWorkspaceModel } from "@/utils/workspaceNotifications";
import { parseAuthoredSeconds } from "@/lib/audio/utils/timeline-utils";
import { isCardInActiveScene } from "@/lib/audio/utils/mute-solo";
import { getCameraFrontSpiralPosition } from "@/lib/three/spiral-placement";
import type { SoundGenerationConfig } from "@/types";
import type { SoundscapeData } from "@/types/soundscape";
import { useShareLinkActivation } from "@/hooks/useShareLinkActivation";
import type { ListenerExpandRequest } from "@/types/receiver";
import { gridPointOf, parseGridPointId } from "@/utils/gridListenerPoints";
import { arrowDirection, listenerInDirection, type ListenerArrow, type PlacedListener } from "@/utils/listenerNavigation";

const LISTENER_ARROWS: ReadonlySet<string> = new Set<ListenerArrow>(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
import { isPendingActiveGridPoint } from "@/utils/gridPointAudio";
import { deselectActiveScene } from "@/utils/sceneSelection";
import { captureHomeElements, mergeHomeElements, type HomeElementsSnapshot } from "@/utils/home-elements-import";
import type { AcousticSimulationMode, ActiveIRSimulation, ResonanceRoomSpec, SourceReceiverIRMapping } from "@/types/audio";
import type { AudioAnalysisConfig, AnalysisConfig } from "@/types/analysis";
import { CARD_TYPE_LABELS } from "@/types/card";
import type { SelectedGeometry, AcousticMaterial } from "@/types/materials";
import type { AudioRenderingMode } from "@/components/audio/AudioRenderingModeSelector";
import { buildSoundscapeSavePayload, restoreSoundscapeState, getBlobUrlSounds, buildAnalysisStateSave, restoreAnalysisState } from "@/utils/soundscape-serializer";
import { urlToBlob } from "@/utils/dataUrl";
import { getStoredJobs } from "@/lib/job-tracker";
import { ImportSandboxModal } from "@/components/scene/ImportSandboxModal";
import { SendScenesModal } from "@/components/scene/SendScenesModal";
import { homeStageHasWork } from "@/hooks/useHomeStageHasWork";
import { HomeProjectModal } from "@/components/scene/HomeProjectModal";
import { WorkspaceJoinDialog } from "@/components/ui/WorkspaceJoinDialog";

/**
 * Build a map from applicationId (Rhino GUID) → current Speckle tree ID.
 * Walks the raw WorldTree nodes recursively. Used to remap entity links
 * from saved soundscapes (Speckle IDs change on every commit, but
 * applicationId stays stable).
 */
function buildAppIdMap(node: any, map: Map<string, string> = new Map()): Map<string, string> {
  if (!node) return map;
  const raw = node?.raw || node?.model?.raw;
  const treeId: string | undefined = node?.model?.id || raw?.id;
  const appId: string | undefined = raw?.applicationId;
  if (appId && treeId) {
    map.set(appId, treeId);
  }
  const children = node?.model?.children || node?.children || [];
  for (const child of children) {
    buildAppIdMap(child, map);
  }
  return map;
}

/** Saved "Homepage project" (no-model soundscape) id for a user-given name. */
function homeProjectIdFromName(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
  return `home-${slug}`;
}

/** Page URL that reopens a saved Homepage project (read by the URL bootstrap). */
function homeProjectUrl(modelId: string): string {
  return `/?home=${encodeURIComponent(modelId)}`;
}

/**
 * Collapse every floating panel — Settings, Object Explorer, and the DAW
 * timeline. Applied on every model open and every page load/refresh so the
 * stage always starts reduced, overriding any persisted open state.
 */
function collapseFloatingPanels() {
  const ui = useUIStore.getState();
  ui.setShowAdvancedSettings(false);
  ui.setShowObjectExplorer(false);
  ui.setShowTimeline(false);
  // Collapse every simulation card in the right sidebar too.
  ui.setExpandedSimulationTabIndex(null);
  // Panels holding their open state locally (bubble pop-ups, DAW auto-open latch).
  ui.requestFloatingPanelsCollapse();
}

/**
 * Deterministic JSON stringify with recursively sorted object keys. Used to
 * fingerprint the persisted soundscape content so autosave can skip a save when
 * nothing actually changed (key order / object identity must not matter).
 */
function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, val) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(val as Record<string, unknown>).sort()) {
        sorted[k] = (val as Record<string, unknown>)[k];
      }
      return sorted;
    }
    return val;
  });
}

/**
 * A project / model was (re)loaded or reset: nothing before this point may be
 * undone (Ctrl+Z must never "undo the load"). Cleared again one macrotask later
 * so the load's follow-up effects (material / entity syncs) don't become steps.
 */
function resetUndoAfterLoad() {
  clearUndoHistory();
  setTimeout(clearUndoHistory, 0);
}

/** Record the workspace revision of the soundscape now shown (drives "Load latest"). */
function markSoundscapeLoaded(revision: number | undefined) {
  if (typeof revision === 'number') useWorkspaceStore.getState().setLoadedRevision(revision);
}

/** Point the viewer at the Speckle model a saved soundscape was made on. */
function applySavedSpeckleModel(data: SoundscapeData, setModelName: (name: string) => void) {
  if (!data.project_id) return;
  const speckleData = {
    model_id: data.model_id,
    version_id: data.version_id || '',
    file_id: '',
    url: `https://app.speckle.systems/projects/${data.project_id}/models/${data.model_id}`,
    object_id: '',
    display_name: data.model_name || data.model_id,
    auth_token: data.auth_token || undefined,
  };
  useUIStore.getState().setGlobalSpeckleData(speckleData);
  useUIStore.getState().setSpeckleModelUrl(speckleData.url);
  if (speckleData.display_name) setModelName(speckleData.display_name);
}

/** Upload scenario cards' reference images not saved yet and record their server filename. */
async function persistSceneReferenceImages(modelId: string): Promise<void> {
  const configs = useAnalysisStore.getState().analysisConfigs;
  for (let i = 0; i < configs.length; i++) {
    const cfg = configs[i];
    const dataUrl = cfg?.type === 'scenario' ? cfg.referenceImages?.[0] : undefined;
    if (!dataUrl || cfg.type !== 'scenario' || cfg.referenceImageFilename) continue;
    try {
      const { filename } = await apiService.uploadSceneImage(modelId, await urlToBlob(dataUrl));
      // Match the card by its image: indices may shift while the upload runs.
      const live = useAnalysisStore.getState().analysisConfigs;
      const idx = live.findIndex((c) => c.type === 'scenario' && c.referenceImages?.[0] === dataUrl);
      if (idx < 0) continue;
      runWithoutUndo(() =>
        useAnalysisStore.getState().handleUpdateConfig(idx, { referenceImageFilename: filename } as Partial<AnalysisConfig>),
      );
    } catch (err) {
      console.warn(`[page:save] Failed to save the reference image of scene ${i}:`, err);
    }
  }
}

function applyRestoredSoundscapePayload(
  data: SoundscapeData,
  audioBaseUrl: string,
  irBaseUrl: string | undefined,
  suppressOrchestrateBakeRef: { current: boolean },
) {
  const restored = restoreSoundscapeState(data, audioBaseUrl, irBaseUrl);
  useShareConfigStore.getState().restore(data.share_config);
  const soundGen = useSoundscapeStore.getState();
  if (restored.soundEvents.length > 0) {
    suppressOrchestrateBakeRef.current = true;
  }
  soundGen.restoreSoundscape(restored.soundConfigs, restored.soundEvents, {
    duration: restored.globalSettings.duration,
    steps: restored.globalSettings.steps,
    negativePrompt: restored.globalSettings.negativePrompt,
    audioModel: restored.globalSettings.audioModel,
    ttsModel: restored.globalSettings.ttsModel,
    orchestrateSoundsEnabled: restored.globalSettings.orchestrateSoundsEnabled,
  });
  void soundGen.rehydrateSampleAudioConfigs();
  useAudioControlsStore.getState().restoreVolumes(restored.soundVolumes);
  useAudioControlsStore.getState().restoreSoundTimestamps(restored.soundTimestamps);

  let maxEndSec = 0;
  for (const timestamps of Object.values(restored.soundTimestamps)) {
    for (const ts of timestamps) maxEndSec = Math.max(maxEndSec, ts + 10);
  }
  if (maxEndSec > 0) {
    const audioDurMs = Math.ceil((maxEndSec + 10) / 30) * 30 * 1000;
    const currentDurMs = useAudioControlsStore.getState().timelineDurationMs;
    if (audioDurMs > currentDurMs) {
      useAudioControlsStore.getState().setTimelineDurationMs(audioDurMs);
    }
  }

  useAudioControlsStore.getState().restoreIterationLinks(restored.iterationLinks);
  useAudioControlsStore.getState().restoreIterationTrims(restored.iterationTrims);
  useAudioControlsStore.getState().restoreVariations(restored.iterationVariations, restored.soundVariationModes);
  useAudioControlsStore.getState().restoreMuteSolo(restored.mutedSounds, restored.soloedSounds);
  useAudioControlsStore.getState().restoreExclusions(restored.excludedIterations, restored.exclusionReasons);

  if (restored.receivers.length > 0) {
    useReceiversStore.getState().restoreReceivers(restored.receivers, restored.selectedReceiverId);
  }
  if (restored.gridListeners.length > 0) {
    useGridListenersStore.getState().restoreGridListeners(restored.gridListeners);
  }
  if (restored.simulationConfigs.length > 0) {
    restored.simulationConfigs.forEach(config => {
      if (config.type === 'pyroomacoustics' && config.simulationInstanceId) {
        usePyroomAcousticsStore.getState().seedInstance(config.simulationInstanceId, {});
      }
    });
    useAcousticsSimulationStore.getState().restoreSimulationState(
      restored.simulationConfigs,
      restored.activeSimulationIndex,
    );
  }
  if (data.analysis_state) {
    const analysisRestored = restoreAnalysisState(data.analysis_state);
    useAnalysisStore.getState().restoreAnalysisState({
      analysisConfigs: analysisRestored.analysisConfigs,
      analysisResults: analysisRestored.analysisResults,
      activeTab: analysisRestored.activeTab,
    });
    useAreaDrawingStore.getState().hydrateFromConfigs(analysisRestored.analysisConfigs);
    useAnalysisStore.getState().rehydrateAudioContextSources(audioBaseUrl);
    useAnalysisStore.getState().rehydrateSceneImages(audioBaseUrl);
    if (analysisRestored.soundConfigParentIndices.size > 0) {
      const storeState = useSoundscapeStore.getState();
      const configs = storeState.soundConfigs.map((c, i) => {
        const parent = analysisRestored.soundConfigParentIndices.get(i);
        return parent !== undefined ? { ...c, parentUsageOriginalIndex: parent } : c;
      });
      useSoundscapeStore.setState({ soundConfigs: configs });
    }
    if (analysisRestored.cardFlowState) {
      const cf = analysisRestored.cardFlowState;
      useCardFlowStore.setState({
        contextAdvanced: new Set(cf.contextAdvanced),
        usageAdvanced: new Set(cf.usageAdvanced),
        contextToUsageMap: new Map(Object.entries(cf.contextToUsage).map(([k, v]) => [Number(k), v])),
        usageToSoundMap: new Map(Object.entries(cf.usageToSound).map(([k, v]) => [Number(k), v])),
      });
      if (cf.usageAdvanced.length > 0) {
        useUIStore.getState().setActiveSoundParentIndex(cf.usageAdvanced[0]);
      }
    }
  }
  // The domain was reset before this load — re-apply the model's saved region.
  restoreAcousticSelection(restored.acousticRegion);
  // User preferences win over the project's saved generation settings so the
  // person's Advanced Settings follow them across models/workspaces.
  reapplyUserPreferences();
  resetUndoAfterLoad();
}

/**
 * All IR library ids referenced by a simulation config (import-irs card +
 * simulation-imported IRs), combining `importedIRIds` and the mapping metadata.
 */
function collectSimulationIRIds(config: unknown): Set<string> {
  const ids = new Set<string>();
  const cfg = config as {
    importedIRIds?: string[];
    sourceReceiverIRMapping?: Record<string, Record<string, { id?: string }>>;
  } | null | undefined;
  if (!cfg) return ids;
  for (const id of cfg.importedIRIds ?? []) if (id) ids.add(id);
  for (const receiverMap of Object.values(cfg.sourceReceiverIRMapping ?? {})) {
    for (const meta of Object.values(receiverMap ?? {})) {
      if (meta?.id) ids.add(meta.id);
    }
  }
  return ids;
}

function HomeContent() {
  useUndoRedo();
  useGlobalShortcuts();
  // ── Refresh survival ─────────────────────────────────────────────────────
  // Use window.location.search directly (not useSearchParams) because
  // useSearchParams can return empty values during SSR/hydration in Next.js,
  // causing the bootstrap to never fire on a cold page refresh.
  const router = useRouter();
  const bootstrappedRef = useRef(false);

  // True once the mount bootstrap has restored (or ruled out) the saved soundscape.
  // Job recovery waits for it: a result merged before the restore would be
  // overwritten by it, and recovered jobs map onto the restored cards.
  const [domainRestored, setDomainRestored] = useState(false);

  // 2. Job recovery — resume in-flight jobs that survived a page refresh / window
  //    close, and reattach jobs another member of a shared workspace is running
  const { hasInflightJobs, recoveryResolved, recoveredSomething } = useJobRecovery({ domainReady: domainRestored });

  // 3. Model version watcher — offer to switch when a newer version is published
  //    (the switch itself is `handleSwitchToLatestVersion`, next to the autosave refs).
  const modelVersion = useModelVersionSession();

  // Loading the Home stage starts from a clean layout: sidebars collapsed and
  // every floating panel (settings, object explorer, timeline) hidden. Auto-save
  // is disabled on the fresh Home stage (it starts empty on every load).
  const resetHomeLayout = () => {
    const ui = useUIStore.getState();
    collapseFloatingPanels();
    // Home is always conceptually in the Sounds step so restored / new sounds render.
    ui.setIsInSoundsStep(true);
    ui.setIsLeftSidebarExpanded(false);
    ui.setLeftSidebarExpandCommand(false);
    useRightSidebarStore.getState().requestCollapse();
  };

  // Fresh Home stage: an empty domain on a small empty grid. Simple mode opens
  // the new-scene panel over it (SimpleSoundscapes); nothing is pre-seeded.
  const startEmptyHomeStage = () => {
    resetDomainForFreshModel();
    useCardFlowStore.getState().reset();
    const ui = useUIStore.getState();
    ui.setActiveSoundParentIndex(null);
    // Fresh stage → no active No-model project.
    ui.setHomeProject(null);
  };

  useEffect(() => {
    if (bootstrappedRef.current) return;
    // Only read the URL on the client — window is not available during SSR
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const urlModelId = params.get('model_id');
    const homeProjectId = params.get('home');
    // Public share view: anonymous, read-only — only /api/public + Speckle.
    // Must run before the no-model_id Home branch: share URLs carry no model_id.
    const shareId = useShareViewStore.getState().shareId;
    if (shareId) {
      bootstrappedRef.current = true;
      collapseFloatingPanels();
      setIsBootstrappingModel(true);
      resetDomainForFreshModel();
      apiService.loadSharedSoundscape(shareId).then((res) => {
        const data = res.soundscape_data;
        useShareViewStore.getState().setLinks(res.share_config?.links ?? []);
        applySavedSpeckleModel(data, setModelFileName);
        applyRestoredSoundscapePayload(
          data,
          `${API_BASE_URL}${res.audio_base_url}`,
          res.ir_base_url || undefined,
          suppressOrchestrateBakeRef,
        );
        // The player opens idle: no scene powered (simulations and listeners
        // already restore inactive), so the model shows at the reset view.
        const ui = useUIStore.getState();
        ui.setActiveSoundParentIndex(null);
        ui.setIsInSoundsStep(false);
        console.log('[page:bootstrap] Shared soundscape restored:', shareId);
      }).catch((err) => {
        console.error('[page:bootstrap] Failed to load shared soundscape:', err);
        notifyError(err instanceof Error ? err.message : SHARE_VIEW.LOAD_FAILED, 'warning');
      }).finally(() => {
        setIsBootstrappingModel(false);
        setDomainRestored(true);
      });
      return;
    }

    if (!urlModelId) {
      bootstrappedRef.current = true;
      resetHomeLayout();
      // Loading a saved Homepage project onto the sandbox stage (no Speckle
      // geometry). Otherwise the Home stage is rebuilt deterministically.
      if (homeProjectId) {
        setIsBootstrappingModel(true);
        apiService.loadSoundscapeFromSpeckle(homeProjectId).then((loadResponse) => {
          if (loadResponse.found && loadResponse.soundscape_data) {
            const audioBaseUrl = `${API_BASE_URL}${loadResponse.audio_base_url}`;
            const irBaseUrl = loadResponse.ir_base_url || undefined;
            applyRestoredSoundscapePayload(
              loadResponse.soundscape_data,
              audioBaseUrl,
              irBaseUrl,
              suppressOrchestrateBakeRef,
            );
            // A loaded No-model project is the active project → enables the
            // Home button and auto-save.
            useUIStore.getState().setHomeProject({
              modelId: homeProjectId,
              name: loadResponse.soundscape_data.model_name || homeProjectId,
            });
          }
          // Sync the mounted Sidebar to the restored usage parent, then collapse.
          setStepAdvanceTrigger((t) => t + 1);
          useUIStore.getState().setLeftSidebarExpandCommand(false);
          setIsBootstrappingModel(false);
          console.log('[page:bootstrap] Homepage project loaded:', homeProjectId);
        }).catch((err) => {
          console.warn('[page:bootstrap] Failed to load homepage project:', err);
          startEmptyHomeStage();
          setIsBootstrappingModel(false);
        }).finally(() => setDomainRestored(true));
        return;
      }
      // Fresh Home stage — empty on every load.
      setDomainRestored(true);
      startEmptyHomeStage();
      useUIStore.getState().setLeftSidebarExpandCommand(false);
      console.log('[page:bootstrap] Empty Home stage');
      return;
    }

    // An invite token with a model means the invite flow owns navigation: it
    // joins the workspace, then reloads to this model. Don't pre-load here —
    // it would race the join and may show a spurious "requires invite".
    if (params.get('invite')) {
      bootstrappedRef.current = true;
      setIsBootstrappingModel(true);
      return;
    }

    const gsd = useUIStore.getState().globalSpeckleData;
    if (gsd !== null) {
      setDomainRestored(true);
      return; // model already loaded via normal flow
    }
    bootstrappedRef.current = true;
    // Opening a model / refreshing a model page always starts reduced.
    collapseFloatingPanels();
    // Show a loading state (not the Home model browser) while the model loads.
    setIsBootstrappingModel(true);

    // Clean slate — never inherit a previous model's configs/events into this one.
    resetDomainForFreshModel();

    void (async () => {
      // Resolve the active workspace first so the model loads under the
      // workspace the user is currently in (matters when the same model is
      // saved in several workspaces — see the workspace switcher / invite flow).
      if (!useWorkspaceStore.getState().workspace) {
        await useWorkspaceStore.getState().init();
      }
      const activeWorkspaceId = useWorkspaceStore.getState().workspace?.id ?? null;
      console.log('[page:bootstrap] Loading soundscape for model_id from URL:', urlModelId);
      await apiService.loadSoundscapeFromSpeckle(urlModelId, activeWorkspaceId).then(loadResponse => {
      markSoundscapeLoaded(loadResponse.revision);
      if (loadResponse.requires_invite) {
        notifyPrivateWorkspaceModel();
      }
      if (!loadResponse.found || !loadResponse.soundscape_data) {
        console.log('[page:bootstrap] No saved soundscape found for', urlModelId, '- looking up model from Speckle API');
        apiService.getSpeckleModels().then(speckleResponse => {
          const model = speckleResponse.models.find(m => m.id === urlModelId);
          if (!model || !model.latest_version) {
            console.log('[page:bootstrap] Model not found in Speckle project:', urlModelId);
            setIsBootstrappingModel(false);
            return;
          }
          const v = model.latest_version;
          const speckleData = {
            model_id: model.id,
            version_id: v.id,
            file_id: '',
            url: `https://app.speckle.systems/projects/${speckleResponse.project_id}/models/${model.id}`,
            object_id: v.referenced_object ?? v.id,
            display_name: model.display_name ?? model.name,
            auth_token: speckleResponse.auth_token || undefined,
          };
          useUIStore.getState().setGlobalSpeckleData(speckleData);
          useUIStore.getState().setSpeckleModelUrl(speckleData.url);
          if (speckleData.display_name) {
            setModelFileName(speckleData.display_name);
          }
          console.log('[page:bootstrap] Viewer reconstructed from Speckle API for', urlModelId);
        }).catch(err => {
          console.error('[page:bootstrap] Failed to look up model from Speckle API:', err);
          setIsBootstrappingModel(false);
        });
        return;
      }

      const data = loadResponse.soundscape_data;
      const audioBaseUrl = `${API_BASE_URL}${loadResponse.audio_base_url}`;
      const irBaseUrl = loadResponse.ir_base_url || undefined;
      if (loadResponse.missing_audio_filenames?.length) {
        notifyError(
          `${loadResponse.missing_audio_filenames.length} saved sound file(s) could not be found on the server and were skipped.`,
          'warning',
        );
      }

      // Reconstruct SpeckleData from the saved fields so the viewer can load geometry
      applySavedSpeckleModel(data, setModelFileName);

      if (data.model_id) useModelVersionStore.getState().setSessionBaseVersion(data.model_id, data.version_id || null);
      applyRestoredSoundscapePayload(data, audioBaseUrl, irBaseUrl, suppressOrchestrateBakeRef);
      console.log('[page:bootstrap] Soundscape restored from URL param');
      setIsBootstrappingModel(false);
    }).catch(err => {
      console.error('[page:bootstrap] Failed to load soundscape:', err);
      setIsBootstrappingModel(false);
    });
    setDomainRestored(true);
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 4. Autosave — debounced save on domain state mutations
  // Uses a ref for the save handler so it can be called before it's defined
  const saveSoundscapeRef = useRef<((overrides?: { modelId?: string; modelName?: string }) => Promise<void>) | null>(null);
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autosaveEnabledRef = useRef(true);
  const lastSaveSourceRef = useRef<string>('manual');
  // Snapshot of the most recent save payload so a 409 conflict can offer a
  // "download my changes" escape hatch instead of silently discarding edits.
  const lastSavePayloadRef = useRef<{ modelId: string; savedAt: number; payload: unknown } | null>(null);
  // Content fingerprint of the last successfully saved soundscape. The debounced
  // autosave compares against it and skips network saves when nothing changed.
  // `null` forces the next autosave to run (fresh model / after a load).
  const lastSavedSignatureRef = useRef<string | null>(null);
  // Latest signature builder (assigned every render after it is defined). Read
  // from the mount-only autosave effect so it never captures a stale closure.
  const computeSaveSignatureRef = useRef<(() => string) | null>(null);
  // Set when a content change arrives while a save is already in flight, so the
  // debounced save is re-run once the in-flight save finishes.
  const pendingAutosaveRef = useRef(false);
  useEffect(() => {
    const unsubUI = useUIStore.subscribe((_state, _prev) => {
      autosaveEnabledRef.current = _state.enableAutoSave;
    });
    const scheduleAutosave = (_source?: string) => {
      // Read live store state instead of the render closure — this effect only
      // runs once at mount (deps=[]), so a captured `globalSpeckleData` variable
      // would be frozen at its mount-time value (null on a cold refresh) forever.
      // Never autosave on the bare Home page — saving there is manual
      // (Save → Homepage project). A model or a saved Homepage project autosaves.
      if (!selectHasSaveTarget(useUIStore.getState())) return;
      if (!autosaveEnabledRef.current) return;
      // Only the workspace owner's changes are saved: non-owners are view-only
      // (the backend would reject the save). The owner autosaves even while
      // others are present — viewers never write, so nothing can collide.
      if (selectIsReadOnlyWorkspace(useWorkspaceStore.getState())) return;
      // The public share view never saves (it has no identity).
      if (useShareViewStore.getState().isShareView) return;
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = setTimeout(() => {
        // Only save when the persisted content actually changed since the last
        // successful save — otherwise this is a no-op (e.g. transient store
        // ticks like simulation/analysis progress updates).
        const signature = computeSaveSignatureRef.current?.() ?? null;
        if (signature !== null && signature === lastSavedSignatureRef.current) {
          console.log('[autosave] no content change — save skipped');
          return;
        }
        lastSaveSourceRef.current = 'autosave';
        void saveSoundscapeRef.current?.();
      }, 3000);
    };
    // Refresh / tab close: the 3s debounce (and an in-flight save) would drop the
    // last edits. Flush the pending save right away and, while content differs
    // from the last saved fingerprint, ask the browser to confirm leaving (a
    // keepalive/beacon save is not an option: the payload exceeds their 64 KB cap).
    const hasUnsavedChanges = () => {
      if (!selectHasSaveTarget(useUIStore.getState())) return false;
      if (!autosaveEnabledRef.current) return false;
      if (selectIsReadOnlyWorkspace(useWorkspaceStore.getState())) return false;
      if (useShareViewStore.getState().isShareView) return false;
      // Nothing saved yet on this page (fresh load): the pending save only
      // re-writes what was just loaded.
      const baseline = lastSavedSignatureRef.current;
      if (baseline === null) return false;
      const signature = computeSaveSignatureRef.current?.() ?? null;
      return signature !== null && signature !== baseline;
    };
    const flushAutosaveNow = () => {
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      lastSaveSourceRef.current = 'autosave';
      void saveSoundscapeRef.current?.();
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!hasUnsavedChanges()) return;
      flushAutosaveNow();
      e.preventDefault();
      e.returnValue = '';
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && hasUnsavedChanges()) flushAutosaveNow();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibilityChange);
    const unsubSoundscape = useSoundscapeStore.subscribe(() => scheduleAutosave('soundscapeStore'));
    const unsubAudio = useAudioControlsStore.subscribe(() => scheduleAutosave('audioControlsStore'));
    const unsubReceivers = useReceiversStore.subscribe(() => scheduleAutosave('receiversStore'));
    const unsubGridListeners = useGridListenersStore.subscribe(() => scheduleAutosave('gridListenersStore'));
    const unsubSim = useAcousticsSimulationStore.subscribe(() => scheduleAutosave('acousticsSimulationStore'));
    const unsubAnalysis = useAnalysisStore.subscribe(() => scheduleAutosave('analysisStore'));
    // Region edits are saved too; derived ticks (face counts) are no-ops via the signature.
    const unsubAcousticLayer = useAcousticLayerStore.subscribe(() => scheduleAutosave('acousticLayerStore'));
    const unsubShare = useShareConfigStore.subscribe(() => scheduleAutosave('shareConfigStore'));
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      unsubUI();
      unsubSoundscape();
      unsubAudio();
      unsubReceivers();
      unsubGridListeners();
      unsubSim();
      unsubAnalysis();
      unsubAcousticLayer();
      unsubShare();
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Workspace/collaboration state (shared sessions): load the active workspace
  // and start the presence heartbeat. Skipped when an invite token is present —
  // the invite effect below owns init so the join result is not overwritten.
  // On Home (no model open) the user is always in their own workspace, as owner:
  // owner/viewer only matters once a shared model is opened.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("invite")) return;
    if (useShareViewStore.getState().isShareView) return;
    void useWorkspaceStore.getState().init({ preferOwn: !params.get("model_id") });
  }, []);

  // Accept an invite link (?invite=<token>&model_id=<id>): join the shared
  // workspace, then open the model the invite was scoped to. If the recipient
  // already has their own saved soundscape for that model, ask which version to
  // open (they can switch later in Advanced settings → Workspaces). The token is
  // stripped from the URL so it is not bookmarked/reshared accidentally.
  const [workspaceJoinChoice, setWorkspaceJoinChoice] = useState<{
    modelId: string;
    ownWorkspaceId: string | null;
    sharedName: string;
  } | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get("invite");
    if (!token) return;
    const stripInvite = () => {
      params.delete("invite");
      const qs = params.toString();
      window.history.replaceState({}, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
    };
    void (async () => {
      try {
        await useWorkspaceStore.getState().init();
        await useWorkspaceStore.getState().loadWorkspaces();
        const wsState = useWorkspaceStore.getState();
        // "My version" always means the user's personal (owned) workspace.
        const ownWorkspaceId =
          wsState.workspaces.find((w) => w.role === "owner")?.id ??
          wsState.workspace?.id ??
          null;
        const modelId = params.get("model_id");
        // Does the recipient already have their own soundscape for this model?
        let hasOwn = false;
        if (modelId && ownWorkspaceId) {
          const probe = await apiService.soundscapeExists(modelId, ownWorkspaceId);
          hasOwn = probe.found;
        }
        await useWorkspaceStore.getState().join(token);
        const sharedName = useWorkspaceStore.getState().workspace?.name ?? "the shared workspace";
        // Keep model_id so the model can be opened under the joined workspace.
        stripInvite();

        if (modelId && hasOwn) {
          setWorkspaceJoinChoice({ modelId, ownWorkspaceId, sharedName });
          return;
        }
        notifyError(
          selectIsReadOnlyWorkspace(useWorkspaceStore.getState())
            ? WORKSPACE_MESSAGES.JOINED_AS_VIEWER
            : WORKSPACE_MESSAGES.JOINED_AS_OWNER,
          "info",
        );
        if (modelId) {
          window.location.replace(`${window.location.pathname}?model_id=${encodeURIComponent(modelId)}`);
        }
      } catch (err) {
        notifyError(err instanceof Error ? err.message : "Failed to join workspace", "warning");
        stripInvite();
      }
    })();
  }, []);

  const fileUpload = useFileUploadStore();
  const handleApiError = useApiErrorHandler();
  const addError = useErrorsStore((s) => s.addError);
  const soundGen = useSoundscapeStore();

  // Sync generated sounds and configs to audioControlsStore
  const syncGeneratedSounds = useAudioControlsStore((s) => s.syncGeneratedSounds);
  const syncSoundConfigs = useAudioControlsStore((s) => s.syncSoundConfigs);
  const iterationLinks = useAudioControlsStore((s) => s.iterationLinks);
  const soundTimestampsForCount = useAudioControlsStore((s) => s.soundTimestamps);
  useEffect(() => {
    syncGeneratedSounds(soundGen.generatedSounds);
  }, [soundGen.generatedSounds, syncGeneratedSounds]);
  useEffect(() => {
    syncSoundConfigs(soundGen.soundConfigs);
  }, [soundGen.soundConfigs, syncSoundConfigs]);

  // Auto-initialize an explicit schedule for freshly generated sounds that carry
  // authored foley timestamps (MM:SS). Tracks WITHOUT authored timestamps stay
  // "auto" — the timeline derives a default loop from interval_seconds. Tracks
  // that already have a stored schedule (incl. a cleared []) are never touched,
  // so manual DAW edits survive. Runs whenever generatedSounds changes.
  useEffect(() => {
    const audioStore = useAudioControlsStore.getState();
    soundGen.generatedSounds.forEach((sound: any) => {
      if (!sound.timestamps?.length) return;
      if (audioStore.soundTimestamps[sound.id] !== undefined) return;
      const timestampsSec = (sound.timestamps as unknown[]).map(parseAuthoredSeconds);
      console.log('[page:autoInit] materializing authored ts for', sound.id, ':', timestampsSec);
      // Derived from the generated sound — part of the generation, not its own step.
      runWithoutUndo(() => audioStore.handleTimestampsChange(sound.id, timestampsSec));
    });
  }, [soundGen.generatedSounds]);

  // Re-bake orchestrate schedule and iteration links whenever sounds finish generating.
  // Both operations need the generated sound IDs which only exist post-generation.
  // Explicitly sync BOTH _generatedSounds and _soundConfigs before running the bake so that
  // the results are not affected by whether the separate syncGeneratedSounds effect has run yet.
  //
  // When restoring a saved soundscape we already have the exact baked timestamps + iteration
  // links, so a one-shot suppression flag skips the auto-rebake to avoid clobbering them.
  const suppressOrchestrateBakeRef = useRef(false);
  useEffect(() => {
    if (!soundGen.generatedSounds.length) return;
    if (suppressOrchestrateBakeRef.current) {
      suppressOrchestrateBakeRef.current = false;
      return;
    }
    const hasOrchestrate = soundGen.soundConfigs.some((c: SoundGenerationConfig) => c.orchestrateMeta);
    if (hasOrchestrate) {
      const audioStore = useAudioControlsStore.getState();
      audioStore.syncGeneratedSounds(soundGen.generatedSounds);
      audioStore.syncSoundConfigs(soundGen.soundConfigs);
      // During active generation, suppress mid-gen bakes — the final bake runs
      // once when generation completes.
      if (!audioStore._generationInProgress) {
        audioStore.bakeOrchestrateSchedule();
      }
      // Re-derived from the generated configs — never its own undo step. Passive:
      // this effect also fires on unrelated edits (sphere move, rename, FX…) and
      // after a restore, so it only fills missing links and never overwrites a
      // variant the user picked in the DAW (authoritative re-stamps happen in
      // the generation / re-orchestrate pipeline).
      runWithoutUndo(() =>
        audioStore.setOrchestrateIterationLinks(soundGen.soundConfigs, { preserveExisting: true }),
      );
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [soundGen.generatedSounds]);

  const analysis = useAnalysisStore();

  // Speckle store — replaces SpeckleViewerContext + SpeckleSelectionModeContext
  // Values via selectors; actions are stable (getState). A whole-store read here
  // re-rendered this page on every speckleStore write (selection, hide/isolate…).
  const linkedObjectIds = useSpeckleStore((s) => s.linkedObjectIds);
  const worldTreeVersion = useSpeckleStore((s) => s.worldTreeVersion);
  const {
    linkObjectToSound,
    unlinkObjectFromSound,
    setSelectedEntity,
    setModelFileName,
    getViewerRef,
  } = useSpeckleStore.getState();
  // Non-reactive compat shim — .current always returns latest viewer via getter
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const viewerRef = useMemo<{ current: ReturnType<typeof getViewerRef> }>(() => ({
    get current() { return getViewerRef(); }
  }), []);

  // WorldTree readiness: poll until the tree has root children.
  // Used by entity-link effects and analysis entity population.
  const [worldTreeReady, setWorldTreeReady] = useState(false);

  useEffect(() => {
    if (!viewerRef?.current) return;

    const checkInterval = setInterval(() => {
      const worldTree = viewerRef.current?.getWorldTree();
      const worldTreeAny = worldTree as any;
      const children = worldTreeAny?.tree?._root?.children ||
                      worldTreeAny?._root?.children ||
                      worldTreeAny?.root?.children ||
                      worldTreeAny?.children;

      if (children && children.length > 0) {
        console.log('[page.tsx] WorldTree ready with', children.length, 'root nodes');
        setWorldTreeReady(true);
        clearInterval(checkInterval);
      }
    }, 500);

    return () => clearInterval(checkInterval);
    // worldTreeVersion: re-check after each model load. This page no longer
    // re-renders on every speckleStore write, so `viewerRef.current` alone could
    // miss the viewer becoming available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewerRef?.current, worldTreeVersion]);

  // Map applicationId (Rhino GUID) → current Speckle tree ID.
  // Rebuilt when worldTree becomes ready AND on every worldTreeVersion bump (a new
  // model version loaded / in-place reload), so late-arriving nodes are included.
  // Used to remap entity links from saved soundscapes (Speckle object IDs change on
  // every commit, applicationId stays stable).
  const appIdToTreeIdMap = useMemo<Map<string, string>>(() => {
    if (!worldTreeReady || !viewerRef?.current) return new Map();
    const worldTree = viewerRef.current.getWorldTree() as any;
    const root = worldTree?.tree?._root || worldTree?._root || worldTree?.root || worldTree;
    return buildAppIdMap(root);
  }, [worldTreeReady, worldTreeVersion]);

  /**
   * Resolve a persisted entity to a current tree id:
   *  1. applicationId → current tree id (the stable path), else
   *  2. name + layer fallback (object replaced but name/layer still present), else
   *  3. the entity's stored node/id (unchanged model).
   * Returns null when nothing resolves.
   */
  const resolveEntityObjectId = useCallback((ent: any): string | null => {
    let objectId = ent?.nodeId || ent?.id;
    if (ent?.applicationId && appIdToTreeIdMap.size > 0) {
      const mapped = appIdToTreeIdMap.get(ent.applicationId);
      if (mapped) return mapped;
    }
    try {
      const worldTree = viewerRef.current?.getWorldTree();
      if (worldTree && ent?.name) {
        const node = resolveEntityByNameLayer(worldTree, ent.name, ent.layer);
        if (node) {
          const treeId = node?.model?.id || node?.raw?.id || node?.id;
          if (treeId) return treeId;
        }
      }
    } catch { /* ignore */ }
    return objectId || null;
  }, [appIdToTreeIdMap, viewerRef]);

  // ============================================================================
  // Refresh loaded entity links after a model (re)load:
  //  - objects that moved → re-derive bounds and move the sound marker/audio
  //  - objects that were deleted → detach the sound, reverting it to a free sphere
  // ============================================================================
  const refreshEntityLinksAndPositions = useCallback(() => {
    const worldTree = viewerRef.current?.getWorldTree?.();
    if (!worldTree) return;
    const configs = useSoundscapeStore.getState().soundConfigs;
    if (!configs.some((c) => c.entities?.length)) return;

    const mapReady = appIdToTreeIdMap.size > 0;
    let movedCount = 0;
    let detachedCount = 0;
    // Reported in the model-version review panel, and re-based into undo history.
    const followedItems: LinkReconciliationItem[] = [];
    const lostItems: LinkReconciliationItem[] = [];
    // Per-entity outcome (keyed by every identity of the previous entity), replayed
    // onto undo history so Ctrl+Z / Ctrl+Y never restore the previous geometry.
    const reconciliation: EntityReconciliation = new Map();

    configs.forEach((config, index) => {
      if (!config.entities?.length) return;
      let changed = false;
      // entity.index → new center, only for entities whose object actually moved.
      const movedCenters = new Map<number, [number, number, number]>();
      const survivors: any[] = [];
      const lostNames: string[] = [];
      let movedObjectName = '';
      let movedDistance = 0;

      config.entities.forEach((ent: any, entIdx: number) => {
        const resolvedId = resolveEntityObjectId(ent);
        // buildEntityFromObjectId returns null ONLY when the node is absent from the
        // tree (not merely missing a render view), so it is a reliable existence check.
        const fresh = resolvedId ? buildEntityFromObjectId(worldTree, resolvedId, []) : null;

        if (!fresh) {
          // AppId map not populated yet → don't misclassify valid links as deleted.
          if (ent.applicationId && !mapReady) {
            survivors.push(ent);
            return;
          }
          // Object genuinely gone → drop it (changed so the config is rewritten).
          changed = true;
          if (ent.name) lostNames.push(ent.name);
          for (const key of entityIdentities(ent)) reconciliation.set(key, null);
          return;
        }

        const newCenter: number[] | undefined = fresh.bounds?.center || fresh.position;
        if (!newCenter) {
          survivors.push(ent);
          return;
        }
        const oldCenter: number[] | undefined = ent.bounds?.center || ent.position;
        const isZero = newCenter.every((v) => Math.abs(v) < 1e-6);
        if (isZero && !(oldCenter && oldCenter.every((v) => Math.abs(v) < 1e-6))) {
          survivors.push(ent);
          return;
        }
        const moved =
          !oldCenter || oldCenter.some((v, i) => Math.abs(v - (newCenter[i] ?? 0)) > 1e-4);
        const identityChanged =
          (fresh.name && fresh.name !== ent.name) ||
          (fresh.applicationId && fresh.applicationId !== ent.applicationId);
        if (!moved && !identityChanged) {
          survivors.push(ent);
          return;
        }
        changed = true;
        if (moved) {
          movedCenters.set(
            ent.index ?? entIdx,
            [newCenter[0], newCenter[1], newCenter[2]] as [number, number, number],
          );
          const distance = oldCenter
            ? Math.hypot(...newCenter.map((v, i) => v - (oldCenter[i] ?? 0)))
            : 0;
          if (distance >= movedDistance) {
            movedDistance = distance;
            movedObjectName = fresh.name || ent.name || '';
          }
        }
        const reconciled = {
          ...ent,
          name: fresh.name || ent.name,
          layer: fresh.layer || ent.layer,
          position: newCenter,
          bounds: fresh.bounds || ent.bounds,
          applicationId: fresh.applicationId || ent.applicationId,
        };
        survivors.push(reconciled);
        for (const key of entityIdentities(ent)) reconciliation.set(key, reconciled);
      });

      if (!changed) return;
      const soundName = config.display_name || config.prompt || `Sound ${index + 1}`;
      if (survivors.length === 0 || lostNames.length > 0) {
        if (config.config_id) {
          lostItems.push({ configId: config.config_id, configIndex: index, soundName, objectName: lostNames[0] ?? '' });
        }
      }
      if (movedCenters.size > 0 && survivors.length > 0 && config.config_id) {
        followedItems.push({ configId: config.config_id, configIndex: index, soundName, objectName: movedObjectName, movedM: movedDistance });
      }

      const soundsForPrompt = () =>
        useSoundscapeStore
          .getState()
          .generatedSounds.filter(
            (s: any) =>
              s.prompt_index === index ||
              (s.prompt_index >= 10000 && Math.floor(s.prompt_index / 10000) === index),
          );

      if (survivors.length === 0) {
        // Every linked object is gone → revert the sound to a free sphere.
        useSoundscapeStore.getState().handleDetachSoundFromEntity(index);
        soundsForPrompt().forEach((s: any) =>
          useAudioControlsStore.getState().clearAllIterationLinksForSound(s.id),
        );
        detachedCount++;
        return;
      }

      useSoundscapeStore.getState().handleUpdateConfig(index, 'entities', survivors);
      if (movedCenters.size === 0) return;
      movedCount++;
      const fallbackCenter = movedCenters.values().next().value as
        | [number, number, number]
        | undefined;
      soundsForPrompt().forEach((s: any) => {
        const center =
          (s.entity_index !== undefined && movedCenters.get(s.entity_index)) || fallbackCenter;
        if (center) useSoundscapeStore.getState().updateSoundPosition(s.id, center);
      });
    });

    // Refresh per-iteration link positions so the DAW per-entity markers and any
    // persisted snapshots follow the moved object.
    useAudioControlsStore.getState().refreshIterationEntityPositions();

    // Undo/redo must never restore links / positions of the previous geometry.
    rebaseGeometryReconciliation(reconciliation);
    if (followedItems.length > 0 || lostItems.length > 0) {
      useModelVersionStore.getState().setLinkReconciliation({
        versionId: useSpeckleEngineStore.getState().loadedModelVersionId,
        followed: followedItems,
        lost: lostItems,
      });
    }

    if (movedCount > 0 || detachedCount > 0) {
      console.log(
        `[page:entity-refresh] v${worldTreeVersion} map=${appIdToTreeIdMap.size} ` +
          `moved=${movedCount} detached=${detachedCount}`,
      );
    }
  }, [appIdToTreeIdMap, resolveEntityObjectId, viewerRef, worldTreeVersion]);

  useEffect(() => {
    if (!worldTreeReady) return;
    // Reconciling links with the (re)loaded geometry is not a user edit.
    runWithoutUndo(refreshEntityLinksAndPositions);
  }, [worldTreeReady, worldTreeVersion, refreshEntityLinksAndPositions]);

  // Restore the Object Explorer view saved on a scene / simulation when it is powered on.
  // Ready = domain restored AND the viewer's world tree loaded (a new viewer resets
  // the visibility intent, so applying earlier would be wiped).
  useApplySavedObjectVisibility(domainRestored && worldTreeVersion > 0);

  const sed = useSEDStore();

  // MAIN AUDIO SYSTEM: Handles all 6 audio modes (Flat Anechoic, ShoeBox Acoustics, Spatial Anechoic, Mono IR, Stereo IR, Ambisonic IR)
  const audioOrchestrator = useAudioOrchestrator();
  
  // Store orchestrator in ref for stable callback access
  const orchestratorRef = useRef(audioOrchestrator.orchestrator);
  useEffect(() => {
    orchestratorRef.current = audioOrchestrator.orchestrator;
  }, [audioOrchestrator.orchestrator]);

  // Route every speaker-reaching audio path (orchestrator, modal impact, card
  // previews) to the device chosen in Audio settings. Registered targets pick
  // up the current device automatically, so this only fires on user changes.
  const outputDeviceId = useAudioControlsStore((s) => s.outputDeviceId);
  useEffect(() => {
    applyOutputDevice(outputDeviceId);
  }, [outputDeviceId]);

  // Fall back to the system default when the selected device is unplugged.
  useAudioOutputDeviceSync();

  // Multichannel ambisonic send (16-ch AmbiX → Dante / DAW) settings ↔ orchestrator.
  useAmbisonicSendSync(audioOrchestrator.orchestrator);
  // Shared performance monitor sources (meter, crash reporter, emergency guard)
  usePerformanceSources(audioOrchestrator.orchestrator);
  // Silent crash / emergency log to the backend (every view, share view included)
  useCrashReporter();
  // Bottom-bar "applying acoustics" indicator, driven by the orchestrator's IR swaps
  useIRSwapIndicator(audioOrchestrator.orchestrator);
  // Advanced settings → Rendering → IR memory
  useIRCacheBudgetSync(audioOrchestrator.orchestrator);
  // Wave-based free positioning: moved listeners / sources get their IR without re-running
  usePffdtdFreeMovement();

  // Audio feature hooks (modular, integrate with orchestrator)
  const audioNormalization = useAudioNormalization(audioOrchestrator.orchestrator);

  const receivers = useReceiversStore();
  const gridListeners = useGridListenersStore();

  // Trigger AudioOrchestrator update when selected receiver changes (replaces onReceiverSelected callback)
  useEffect(() => {
    if (!receivers.selectedReceiverId || !orchestratorRef.current) return;
    orchestratorRef.current.updateActiveReceiver(receivers.selectedReceiverId).catch(console.error);
  }, [receivers.selectedReceiverId]);

  // Receiver spiral placement tracking — persists last camera-front position and count
  const lastReceiverCameraFrontRef = useRef<[number, number, number] | null>(null);
  const receiversAtCameraFrontRef = useRef<number>(0);
  const acousticsSimulation = useAcousticsSimulationStore();

  // UI state — from uiStore (replaces local useState calls)
  const {
    activeLoadTab, setActiveLoadTab,
    selectedIRId, setSelectedIRId,
    selectedIRMetadata, setSelectedIRMetadata,
    irRefreshTrigger, triggerIRRefresh,
    audioRenderingMode, setAudioRenderingMode,
    setSpeckleModelUrl,
    globalModelFile, setGlobalModelFile,
    globalSpeckleData, setGlobalSpeckleData,
    isUploadingGlobalModel, setIsUploadingGlobalModel,
    isSavingSoundscape, setIsSavingSoundscape,
    homeProject,
    isLeftSidebarExpanded, setIsLeftSidebarExpanded,
    speckleBounds, setSpeckleBounds,
    hoveredIRSourceReceiver, setHoveredIRSourceReceiver,
    showAxesHelper, setShowAxesHelper,
    showLabelSprites, setShowLabelSprites,
    showHoveringHighlight, setShowHoveringHighlight,
    showSoundSpheres, setShowSoundSpheres,
    showPlayingHighlight, setShowPlayingHighlight,
    showSceneListeners, setShowSceneListeners,
    showAdvancedSettings, setShowAdvancedSettings,
    showGroundGrid, setShowGroundGrid,
    groundGridSpacing, setGroundGridSpacing,
    groundGridColor, setGroundGridColor,
    setGlobalSoundSpeed,
    listenerOrientation, setListenerOrientation,
  } = useUIStore();
  const { isExpanded: isRightSidebarExpanded } = useRightSidebarStore();
  // Simple (bubbles) vs Expert (sidebars). In Simple mode no sidebar occupies the edges.
  const uiMode = useUIStore((s) => s.uiMode);
  const sidebarsShown = uiMode === 'expert';

  // Sidebar resize widths — kept in sync via callbacks from each sidebar
  const [leftSidebarContentWidth, setLeftSidebarContentWidth] = useState<number | undefined>(undefined);
  const [rightSidebarWidth, setRightSidebarWidth] = useState<number | undefined>(undefined);

  // True while the ?model_id= URL bootstrap is fetching the saved soundscape /
  // model data. Used to show a loading state instead of the Home model browser
  // on a refresh of an existing model page.
  //
  // Always initialise to `false` — never read `window.location` in a useState
  // initializer. The server has no `window`, so a URL-derived initial value
  // renders `false` on the server but `true` on the client's first render,
  // producing a hydration mismatch (server: no loading overlay; client: overlay).
  // The bootstrap effect below flips it to `true` after mount.
  const [isBootstrappingModel, setIsBootstrappingModel] = useState(false);
  // `?project=`: a project of the local model store (step S2.5 moves this into the bootstrap).
  const { state: projectFromUrl } = useProjectFromUrl();

  // Homepage project save/reload modal.
  const [showHomeProjectModal, setShowHomeProjectModal] = useState(false);
  const [isSavingHomeProject, setIsSavingHomeProject] = useState(false);
  // Model pill "Send scenes to another model…" dialog.
  const [showSendScenesModal, setShowSendScenesModal] = useState(false);

  // Fill Resonance cards that were restored without bounds once the model AABB is known.
  useEffect(() => {
    if (!speckleBounds) return;
    runWithoutUndo(() => {
      useAcousticsSimulationStore.getState().fillNullResonanceBounds(speckleBounds);
    });
  }, [speckleBounds]);

  // Sync powered Resonance rooms → audio engine (rAF-coalesced during gumball drags).
  useEffect(() => {
    const orch = audioOrchestrator.orchestrator;
    if (!orch) return;
    const frame = requestAnimationFrame(() => {
      const { simulationConfigs, activeResonanceIds } = useAcousticsSimulationStore.getState();
      const specs: ResonanceRoomSpec[] = [];
      for (const config of simulationConfigs) {
        if (config.type !== 'resonance' || !activeResonanceIds.includes(config.id) || !config.room.bounds) continue;
        specs.push({
          id: config.id,
          bounds: {
            min: [...config.room.bounds.min] as [number, number, number],
            max: [...config.room.bounds.max] as [number, number, number],
          },
          materials: { ...config.room.materials },
        });
      }
      orch.setResonanceRooms(specs);
    });
    return () => cancelAnimationFrame(frame);
  }, [acousticsSimulation.simulationConfigs, acousticsSimulation.activeResonanceIds, audioOrchestrator.orchestrator]);

  // IR hover handler
  const handleIRHover = useCallback((sourceId: string | null, receiverId: string | null) => {
    setHoveredIRSourceReceiver(sourceId && receiverId ? { sourceId, receiverId } : null);
  }, [setHoveredIRSourceReceiver]);

  // Simulation-time positions from the active (expanded) simulation card.
  // Used by SpeckleScene as the source of truth for IR hover line and position mismatch.
  const activeSimulationPositions = useMemo(() => {
    const idx = acousticsSimulation.activeSimulationIndex;
    if (idx === null) return null;
    const cfg = acousticsSimulation.simulationConfigs[idx] as any;
    return (cfg?.simulationPositions as {
      sources: Record<string, [number, number, number]>;
      receivers: Record<string, [number, number, number]>;
    } | undefined) ?? null;
  }, [acousticsSimulation.activeSimulationIndex, acousticsSimulation.simulationConfigs]);

  // Once the model data is available, the viewer loading overlay takes over
  useEffect(() => {
    if (globalSpeckleData) {
      setIsBootstrappingModel(false);
    }
    // Autosave is effective only with a save target (a model or a saved Homepage
    // project, see `selectHasSaveTarget`) — the bare Home page never autosaves.
    // The preference itself is never switched off here: it is restored later
    // from localStorage / server preferences, and writing `false` on Home would
    // be synced back as the user's choice. Opening a target turns it on by itself.
    if (globalSpeckleData || homeProject) useUIStore.getState().setEnableAutoSave(true);
  }, [globalSpeckleData, homeProject]);

  // Callback when Speckle viewer is loaded — always frame the model exactly like
  // the "Reset camera view" button (no camera POV is persisted across loads).
  const handleSpeckleViewerLoaded = useCallback((viewer: import('@speckle/viewer').Viewer) => {
    // Sandbox has no Speckle worldBox — the placeholder hook frames the room.
    if (!useUIStore.getState().globalSpeckleData) {
      return;
    }
    setTimeout(() => {
      const cc = useSpeckleEngineStore.getState().cameraController;
      if (cc?.setCameraView) {
        cc.setCameraView([], true);
        viewer.requestRender(8);
      } else {
        console.warn('[page:camera] CameraController not available for initial fit');
      }
    }, 800);
  }, []);
   
  // Sync audioRenderingMode with orchestrator only when IR state changes
  useEffect(() => {
    if (!audioOrchestrator.status) return;

    const isIRActive = audioOrchestrator.status.isIRActive;

    // When IR becomes active, force to 'precise' mode
    if (isIRActive && audioRenderingMode !== 'precise') {
      setAudioRenderingMode('precise');
    }
    // Note: Don't override user's selection of 'precise' when no IR is loaded
    // They may be about to upload an IR
  }, [audioOrchestrator.status?.isIRActive]);

  // Helper: check if a simulation config has a source-receiver IR mapping (completed simulation)
  const getSimIRMapping = useCallback((index: number | null) => {
    if (index === null) return null;
    const config = acousticsSimulation.simulationConfigs[index];
    if (!config || (!isEngineSimulation(config) && config.type !== 'import-irs')) return null;
    const mapping = (config as any).sourceReceiverIRMapping || null;
    return mapping && Object.keys(mapping).length > 0 ? mapping : null;
  }, [acousticsSimulation.simulationConfigs]);

  // Push the active simulation's IR mapping to the orchestrator. Keyed on the
  // mapping OBJECT and the receiver ids — not on the whole simulationConfigs array,
  // whose unrelated writes (material re-assignments on card remount) used to re-fire
  // this effect and start a second, overlapping IR swap on every switch.
  const activeSimConfig = acousticsSimulation.activeSimulationIndex !== null
    ? acousticsSimulation.simulationConfigs[acousticsSimulation.activeSimulationIndex]
    : undefined;
  const activeIRSim = activeSimConfig && (isEngineSimulation(activeSimConfig) || activeSimConfig.type === 'import-irs')
    ? (activeSimConfig as ActiveIRSimulation)
    : null;
  const activeIRMapping = activeIRSim?.sourceReceiverIRMapping ?? null;
  const activeIRSimRef = useRef(activeIRSim);
  activeIRSimRef.current = activeIRSim;
  const receiverIdsKey = receivers.receivers.map((r) => r.id).join('|');
  // Mapping pushed last; null after a card without IRs (then the next one is a fresh set, not a hot-swap).
  const prevIRMappingRef = useRef<SourceReceiverIRMapping | null>(null);

  useEffect(() => {
    const orchestrator = audioOrchestrator.orchestrator;
    if (!orchestrator) return;
    const sim = activeIRSimRef.current;
    if (!sim || !activeIRMapping) {
      prevIRMappingRef.current = null;
      return;
    }
    const simulationMode: AcousticSimulationMode =
      sim.type === 'import-irs' ? 'pyroomacoustics' : sim.type === 'hybrid' ? 'pffdtd' : (sim.type as AcousticSimulationMode);

    // Keep the listener being heard (chosen before or after activation, or a moved
    // receiver re-pushing the mapping). Falling back to receivers[0] only when none
    // is chosen — otherwise activation would silently switch listeners.
    const receiverList = useReceiversStore.getState().receivers;
    const heardReceiverId = orchestrator.getActiveReceiverId();
    // a grid point is a listener too (its IRs may have just been rendered on demand and imported)
    const heardExists = !!heardReceiverId && (receiverList.some((r) => r.id === heardReceiverId) || !!gridPointOf(heardReceiverId));
    const listenerReceiverId = heardExists ? heardReceiverId : receiverList[0]?.id;
    // Actual simulation-time source coordinates — lets the orchestrator resolve a new
    // sound's IR by distance to the recorded position, not grid-cell equality.
    const positions = sim.simulationPositions;

    // Hot-swap (no stop) when already in IR mode and the previous card had IRs too.
    const canHotSwap = prevIRMappingRef.current !== null && orchestrator.getCurrentMode() === 'ambisonic_ir';
    prevIRMappingRef.current = activeIRMapping;

    // Progress / the "applying IRs" indicator come from orchestrator.onIRSwapState
    // (useIRSwapIndicator), so listener switches and every caller are covered.
    const apply = canHotSwap
      ? orchestrator.hotSwapSourceReceiverIRMapping(activeIRMapping, simulationMode, listenerReceiverId, positions?.sources, positions?.soundToPosKey)
      : orchestrator.setSourceReceiverIRMapping(activeIRMapping, simulationMode, listenerReceiverId, positions?.sources, positions?.soundToPosKey);
    apply.catch((error) => console.error('[Page] ❌ Failed to apply the simulation IR mapping:', error));
  }, [audioOrchestrator.orchestrator, activeIRMapping, receiverIdsKey]);

  // Log simulation-tab switches. Playback is intentionally NOT stopped here:
  // switching cards changes the acoustic rendering, which is handed over
  // seamlessly by the AudioOrchestrator graph-changed event (Transport re-dispatch).
  const prevActiveIndexRef = useRef<number | null>(acousticsSimulation.activeSimulationIndex);

  useEffect(() => {
    const prevIndex = prevActiveIndexRef.current;
    const currentIndex = acousticsSimulation.activeSimulationIndex;

    if (prevIndex !== null && prevIndex !== currentIndex) {
      const prevMapping = getSimIRMapping(prevIndex);
      const currentMapping = getSimIRMapping(currentIndex);

      if (prevMapping && currentMapping) {
        console.log(`[Page] Switching simulation tabs: ${prevIndex} → ${currentIndex}, hot-swapping IRs (no stop)`);
      } else {
        console.log(`[Page] Switching simulation tabs: ${prevIndex} → ${currentIndex}, seamless mode handover`);
      }
    }

    // Update ref for next comparison
    prevActiveIndexRef.current = currentIndex;
  }, [acousticsSimulation.activeSimulationIndex, acousticsSimulation.simulationConfigs, getSimIRMapping]);
  
  // Entity linking state
  const [isLinkingEntity, setIsLinkingEntity] = useState(false);
  const [linkingConfigIndex, setLinkingConfigIndex] = useState<number | null>(null);

  // Material assignment state (NEW)
  const [selectedGeometry, setSelectedGeometry] = useState<SelectedGeometry | null>(null);
  const [, setHoveredGeometry] = useState<SelectedGeometry | null>(null);
  const [modelType, setModelType] = useState<'3dm' | 'obj' | 'ifc' | null>(null);

  // Go to receiver state (triggers first-person view at specific receiver)
  const [goToReceiverId, setGoToReceiverId] = useState<string | null>(null);
  // Go to a grid listener point directly by position (when no receiver mesh exists)
  const [goToPosition, setGoToPosition] = useState<[number, number, number] | null>(null);
  // Receiver ID paired with goToPosition — needed to load the correct IRs
  const [goToPositionReceiverId, setGoToPositionReceiverId] = useState<string | null>(null);

  // FPS mode tracking (true while inside first-person view)
  const [isFPSModeActive, setIsFPSModeActive] = useState(false);

  // Active IR group to highlight/scroll in the simulation card
  const [activeIRGroupId, setActiveIRGroupId] = useState<string | null>(null);

  // Step advance trigger for left sidebar (increment to advance to Sounds step)
  const [stepAdvanceTrigger, setStepAdvanceTrigger] = useState(0);

  // FPS mode programmatic exit trigger (increment to exit first-person mode)
  const [exitFPSTrigger, setExitFPSTrigger] = useState(0);

  // Powered single listener (its card's power button is on) — derived from the
  // active go-to target (single listeners only)
  const poweredListenerId = useMemo(() => {
    if (!activeIRGroupId) return null;
    return receivers.receivers.some((r) => r.id === activeIRGroupId) ? activeIRGroupId : null;
  }, [activeIRGroupId, receivers.receivers]);

  // Persist the FPS camera orientation to the powered listener, or the grid point
  // stood on (independent of whether its card is expanded or reduced)
  const activeGridPointId = activeIRGroupId && gridPointOf(activeIRGroupId) ? activeIRGroupId : null;
  useListenerOrientationAutosave(poweredListenerId ?? activeGridPointId);

  // Incremented on every FPS exit (clears the highlighted IR group in acoustics)
  const [fpsExitCount, setFpsExitCount] = useState(0);

  // Powered grid listener ID (controls which grid's points are rendered in 3D)
  const [activeGridListenerId, setActiveGridListenerId] = useState<string | null>(null);

  // Request to expand a listener / grid card from outside its section
  const [listenerExpandRequest, setListenerExpandRequest] = useState<ListenerExpandRequest | null>(null);

  // FPS listener orientation lives in uiStore (persisted + synced to the user's
  // preferences) so it survives refresh.

  // Detect model type from file extension and set model filename in context
  useEffect(() => {
    const modelFile = fileUpload.modelFile || globalModelFile;
    if (modelFile) {
      const fileName = modelFile.name.toLowerCase();
      console.log('[page.tsx] Setting model filename in context:', modelFile.name);
      if (fileName.endsWith('.3dm')) {
        setModelType('3dm');
      } else if (fileName.endsWith('.obj')) {
        setModelType('obj');
      } else if (fileName.endsWith('.ifc')) {
        setModelType('ifc');
      } else {
        setModelType(null);
      }
      // Update model filename in Speckle viewer context
      setModelFileName(modelFile.name);
    } else {
      console.log('[page.tsx] Clearing model filename from context');
      setModelType(null);
      setModelFileName(null);
    }
  }, [fileUpload.modelFile, globalModelFile, setModelFileName]);

  // ============================================================================
  // Effect - Register Entity-Sound Links When Sounds Are Generated
  // This ensures filtering colors are applied for entity-linked sounds from Analysis
  // ============================================================================
  useEffect(() => {
    if (!soundGen.generatedSounds || soundGen.generatedSounds.length === 0) {
      return;
    }

    // For each generated sound, check if its config has entity data
    soundGen.generatedSounds.forEach((sound: any) => {
      const promptIndex = sound.prompt_index;
      if (promptIndex === undefined) return;

      // Verify the sound still exists in soundscapeData (source of truth).
      // generatedSounds syncs from soundscapeData asynchronously, so after a reset
      // it may still contain stale entries that would incorrectly re-register as generated.
      const stillInSoundscape = soundGen.soundscapeData?.some(
        (s: any) => s.prompt_index === promptIndex
      );
      if (!stillInSoundscape) return;

      // Link state is card-level: speech lines encode prompt_index as
      // cardIndex * 10000 + lineIdx, so resolve the owning card first. Storing
      // the CARD index keeps objectSoundLinks consistent with the card-indexed
      // consumers (click-to-expand, auto-unlink, colors).
      const cardIndex = promptIndex >= 10000 ? Math.floor(promptIndex / 10000) : promptIndex;
      const config = soundGen.soundConfigs[cardIndex];
      if (!config?.entities?.length) return;

      // Resolve and register each entity in the config
      for (const ent of config.entities) {
        // Resolve the stable object ID to the current Speckle tree ID (appId, then
        // name+layer fallback). Speckle content hashes change on every commit.
        const objectId = resolveEntityObjectId(ent);
        if (!objectId) continue;

        // Register the entity-sound link in SpeckleSelectionModeContext
        // Pass hasGeneratedSound=true since this effect runs for generated sounds
        linkObjectToSound(objectId, cardIndex, true);
      }
    });
  }, [soundGen.generatedSounds, soundGen.soundConfigs, soundGen.soundscapeData, linkObjectToSound, resolveEntityObjectId]);

  // ============================================================================
  // Effect - Apply Pre-Gen Entity Selection After Generation
  // When the user selected a non-default entity in pre-gen mode, correct
  // entity_index on the generated sound to match the selection.
  // ============================================================================
  useEffect(() => {
    if (!soundGen.generatedSounds || soundGen.generatedSounds.length === 0) return;
    const pending = { ...preGenActiveEntityRef.current };
    if (Object.keys(pending).length === 0) return;

    for (const [configIdxStr, entityArrIdx] of Object.entries(pending)) {
      const configIdx = Number(configIdxStr);
      const config = soundGen.soundConfigs[configIdx];
      const entity = config?.entities?.[entityArrIdx];
      if (!entity) continue;
      const pos: [number, number, number] = entity.bounds?.center
        ? [entity.bounds.center[0], entity.bounds.center[1], entity.bounds.center[2]]
        : entity.position && entity.position.length >= 3
          ? [entity.position[0], entity.position[1], entity.position[2]]
          : [0, 0, 0];
      const genSound = soundGen.generatedSounds.find(s =>
        s.prompt_index === configIdx ||
        (s.prompt_index >= 10000 && Math.floor(s.prompt_index / 10000) === configIdx)
      );
      if (genSound) {
        soundGen.selectLinkedEntity(genSound.id, entity.index ?? entityArrIdx, pos);
      }
      delete preGenActiveEntityRef.current[configIdx];
    }
  }, [soundGen.generatedSounds, soundGen.soundConfigs]);

  // ============================================================================
  // Effect - Register Pending Entity Links for Sound Configs (light pink)
  // When configs arrive with pre-attached entity data (e.g. from Analysis tab),
  // register them as pending links so the entity gets light pink coloring.
  // ============================================================================
  useEffect(() => {
    soundGen.soundConfigs.forEach((config, index) => {
      if (!config.entities?.length) return;
      for (const ent of config.entities) {
        // Resolve the stable id to the current Speckle tree ID (appId → tree id,
        // then name+layer fallback).
        const objectId = resolveEntityObjectId(ent);
        if (!objectId || linkedObjectIds.has(objectId)) continue;
        // Register as pending (no generated sound yet) → light pink
        linkObjectToSound(objectId, index);
      }
    });
  }, [soundGen.soundConfigs, linkedObjectIds, linkObjectToSound, resolveEntityObjectId]);

  // ============================================================================
  // Effect - Unlink objects that no longer have an entity in their sound config
  // This fires after undo/redo so the pink coloring is removed when a card's
  // entity link is reverted or the card itself disappears.
  // ============================================================================
  useEffect(() => {
    // Check every card linked to each object (several cards can link one object):
    // a card whose config is gone or no longer has the entity drops its link; the
    // object is unlinked once no card links it.
    const { getObjectLinkCards, unlinkObjectFromCard } = useSpeckleStore.getState();
    getObjectLinkCards().forEach((cards, objectId) => {
      cards.forEach((tabIndex) => {
        const config = soundGen.soundConfigs[tabIndex];
        const hasMatchingEntity = config?.entities?.some((ent: any) => {
          return resolveEntityObjectId(ent) === objectId;
        });
        if (!config || !hasMatchingEntity) {
          unlinkObjectFromCard(objectId, tabIndex);
        }
      });
    });
  }, [soundGen.soundConfigs, resolveEntityObjectId]);

  // Active parent filter from UIStore (set by Sidebar when Sounds step is active)
  const activeSoundParentIndex = useUIStore((s) => s.activeSoundParentIndex);
  const isInSoundsStep = useUIStore((s) => s.isInSoundsStep);

  // Re-apply Speckle entity highlight colors when the Sounds step is entered or exited.
  // applyFilterColors internally reads activeSoundParentIndex from UIStore to decide
  // whether to show entity link colors.
  useEffect(() => {
    useSpeckleStore.getState().applyFilterColors();
  }, [activeSoundParentIndex, isInSoundsStep]);

  // ── Active-scenario → DAW timeline binding ─────────────────────────────────────
  // Each scenario card owns its sound-scene timeline length (scenario.timelineDurationMs,
  // set via the Duration slider on the scenario card). While that scenario is the active
  // sound section, its duration drives the single DAW timeline store value. Switching to
  // another scenario section therefore re-bounds the DAW to that section's own duration.
  // Non-scenario sections (or "all sounds") keep the global store value. Writes from the
  // DAW (inline edit, bake auto-extend) are persisted back to the scenario by
  // setTimelineDurationMs, so this effect never fights user edits.
  const timelineDurationMs = useAudioControlsStore((s) => s.timelineDurationMs);
  const setTimelineDurationMs = useAudioControlsStore((s) => s.setTimelineDurationMs);
  const activeScenarioDurationMs = useMemo(() => {
    if (activeSoundParentIndex === null || activeSoundParentIndex === undefined) return null;
    const cfg = analysis.analysisConfigs[activeSoundParentIndex];
    if (!cfg || cfg.type !== 'scenario') return null;
    return cfg.timelineDurationMs;
  }, [activeSoundParentIndex, analysis.analysisConfigs]);
  useEffect(() => {
    if (activeScenarioDurationMs === null) return;
    if (activeScenarioDurationMs === timelineDurationMs) return;
    setTimelineDurationMs(activeScenarioDurationMs);
  }, [activeScenarioDurationMs, timelineDurationMs, setTimelineDurationMs]);

  // ── Unified soundscape data ────────────────────────────────────────────────────
  // One entry per visible sound config for the active parent.
  // Before generation: lightweight isPending placeholder (light-colored sphere).
  // After generation: the real SoundEvent from the server.
  // Returns [] when not in the Sounds step so the scene shows no sound spheres
  // outside the Sounds step. When in Sounds step with no parent (skipped flow),
  // shows sounds with parentUsageOriginalIndex === undefined.
  const unifiedSoundscapeData = useMemo(() => {
    if (!isInSoundsStep) return [];

    // Collect ALL generated events per prompt (all variants), not just the last one.
    // Previously a plain Map.set() kept only the last event (last-wins), so the
    // SoundSphereManager only ever received one variant per prompt and could not
    // register the others.  This caused playAll to target a source ID that was
    // never loaded in the orchestrator.
    const generatedByPrompt = new Map<number, any[]>();
    (soundGen.generatedSounds ?? []).forEach((s: any) => {
      if (s.prompt_index !== undefined) {
        if (!generatedByPrompt.has(s.prompt_index)) generatedByPrompt.set(s.prompt_index, []);
        generatedByPrompt.get(s.prompt_index)!.push(s);

        // For speech-line TTS sounds (prompt_index = cardIndex * 10000 + lineIdx),
        // also index by card index so the card-level lookup finds them.
        if (s.prompt_index >= 10000) {
          const cardIdx = Math.floor(s.prompt_index / 10000);
          if (!generatedByPrompt.has(cardIdx)) generatedByPrompt.set(cardIdx, []);
          generatedByPrompt.get(cardIdx)!.push(s);
        }
      }
    });

    // flatMap so that prompts with multiple variants expand to N entries while
    // prompts still pending produce exactly one placeholder entry.
    return soundGen.soundConfigs
      .flatMap((config, index) => {
        // When activeSoundParentIndex is set, only show sounds matching that parent.
        // When null (e.g., after auto-advance from restore), show all sounds
        // including parented ones — otherwise restored soundscapes lose their 3D spheres.
        // Same scene predicate as useMuteSolo, so mute/solo is resolved over the same sounds.
        if (!isCardInActiveScene(config, activeSoundParentIndex)) return [];

        if (generatedByPrompt.has(index)) {
          const events = generatedByPrompt.get(index)!;
          const extraEntries: any[] = [];
          let extraLabelCounter = 0;
          for (const event of events) {
            const linkedIterEntries = Object.entries(iterationLinks)
              .filter(([k, v]) => k.startsWith(`${event.id}-`) && v.entityPosition);

            const seenPositions = new Set<string>();
            const defaultPosKey = event.position
              ? `${event.position[0]},${event.position[1]},${event.position[2]}`
              : '';

            for (const [iterKey, link] of linkedIterEntries) {
              if (!link.entityPosition) continue;
              const posKey = `${link.entityPosition![0]},${link.entityPosition![1]},${link.entityPosition![2]}`;
              if (seenPositions.has(posKey)) continue;
              seenPositions.add(posKey);

              extraEntries.push({
                ...event,
                id: `${event.id}_iter_${(link.entityNodeId || iterKey).slice(0, 8)}`,
                position: link.entityPosition,
                entity_index: link.entityIndex !== undefined
                  ? link.entityIndex
                  : -(10000 + index * 100 + extraLabelCounter++),
              });
            }

            // If iterations are linked, determine if there are unlinked ones.
            // Only add default .pos1 when unlinked iterations exist.
            if (linkedIterEntries.length > 0 && defaultPosKey && !seenPositions.has(defaultPosKey)) {
              const timestampsCount = soundTimestampsForCount[event.id]?.length;
              const totalIters = timestampsCount != null && timestampsCount > 0
                ? timestampsCount
                : linkedIterEntries.length;
              if (linkedIterEntries.length < totalIters) {
                seenPositions.add(defaultPosKey);
                extraEntries.push({
                  ...event,
                  id: `${event.id}_iter_default`,
                  position: event.position,
                  entity_index: 0,
                });
              }
            }
          }

          return [...events, ...extraEntries];
        }

        // Pending placeholder — resolve position:
        //   1. Explicit config.position (set by user entity selection)  2. Entity bounding-box center  3. [0,0,0]
        let position: [number, number, number] = [0, 0, 0];
        if (config.position) {
          position = config.position as [number, number, number];
        } else if (config.entities?.length) {
          const ec = config.entities[0];
          if (ec.bounds?.center) {
            position = [ec.bounds.center[0], ec.bounds.center[1], ec.bounds.center[2]];
          } else if (ec.position && ec.position.length >= 3) {
            position = [ec.position[0], ec.position[1], ec.position[2]] as [number, number, number];
          }
        }

        // entity_index: non-undefined routes sphere manager to label-only branch (no mesh).
        // Use -(index+1) as a sentinel for foley entities with no numeric index.
        const entity_index: number | undefined = config.entities?.length
          ? (config.entities[0].index ?? -(index + 1))
          : undefined;

        return [{
          id: `pending_${index}`,
          url: '',
          position,
          geometry: { vertices: [] as number[][], faces: [] as number[][] },
          display_name: config.display_name || config.prompt || `Sound ${index + 1}`,
          prompt_index: index,
          isPending: true,
          entity_index,
        }];
      });
  }, [soundGen.soundConfigs, soundGen.generatedSounds, soundGen.soundscapeData, activeSoundParentIndex, isInSoundsStep, iterationLinks, soundTimestampsForCount]);

  // Handler: Extract SED audio segments and inject them as upload-type sound cards
  const handleAudioExtract = useCallback(async (config: AudioAnalysisConfig, originalIndex: number) => {
    if (!config.audioFile) return;
    const result = analysis.analysisResults.find((r) => r.configIndex === originalIndex);
    if (!result) return;
    const selectedPrompts = result.prompts.filter((p) => p.selected);
    if (selectedPrompts.length === 0) return;

    const segmentsList = selectedPrompts
      .map((p) => ({ name: p.text, detection_segments: p.metadata?.detection_segments ?? [] }))
      .filter((s) => s.detection_segments.length > 0);
    if (segmentsList.length === 0) return;

    const formData = new FormData();
    formData.append('file', config.audioFile);
    formData.append('segments_json', JSON.stringify(segmentsList));
    formData.append('apply_noise_reduction', String(config.applyNoiseReduction ?? false));
    // Calibrate the segments to the global anchor; each sound's own level (dbfs
    // below) is applied at playback, so baking it in would apply it twice.
    formData.append('target_dbfs', String(useAudioControlsStore.getState().globalBaseDbfs));

    const res = await fetch(`${API_BASE_URL}/api/extract-sed-segments`, { method: 'POST', body: formData });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error((err as any).detail || 'Extraction failed');
    }
    const data = await res.json();
    const sounds = (data.sounds as any[]).map((s: any, si: number) => ({
      name: s.name,
      dbfs: selectedPrompts[si]?.metadata?.dbfs,
      interval_seconds: selectedPrompts[si]?.metadata?.interval_seconds,
      variants: s.variants,
    }));
    // Link extracted sounds to a real placeholder usage card parented to the
    // audio context (instead of the old negative-namespace bypass key). The
    // placeholder inherits the audio context card's own title.
    const usageIdx = analysis.ensureUsageCardForContext(
      originalIndex,
      config.display_name || CARD_TYPE_LABELS['audio'],
    );
    soundGen.injectExtractedSEDSounds(sounds, usageIdx);
    console.log(`[handleAudioExtract] Injected ${sounds.length} sounds from audio card ${originalIndex} (usageCard=${usageIdx})`);
  }, [analysis.analysisResults, analysis.ensureUsageCardForContext, soundGen]);
  const handleSendAnalysisToGeneration = useCallback((parentUsageIndex?: number) => {
    analysis.handleSendToSoundGeneration((prompts) => {
      // Resolve a full entity object from a Speckle tree ID by searching the world tree.
      // objectsInvolved from the foley LLM contains Speckle tree IDs, so we can search directly.
      const resolveEntityFromTreeId = (treeId: string, fallbackPosition?: [number, number, number]): any => {
        const viewer = viewerRef.current;
        if (!viewer) return { id: treeId, nodeId: treeId };
        let worldTree: any;
        try { worldTree = viewer.getWorldTree(); } catch { /* ignore */ }
        if (!worldTree) return { id: treeId, nodeId: treeId };

        // Depth-first search through the world tree for the node matching treeId
        const checkNode = (node: any): any => {
          const nodeId = node?.raw?.id || node?.model?.id || node?.id;
          if (nodeId === treeId) return node;
          const children = node?.model?.children || node?.children;
          if (children) {
            for (const child of children) {
              const found = checkNode(child);
              if (found) return found;
            }
          }
          return null;
        };
        const rootChildren =
          worldTree.tree?._root?.children ||
          worldTree._root?.children ||
          worldTree.root?.children ||
          worldTree.children;
        let objectData: any = null;
        if (rootChildren) {
          for (const child of rootChildren) {
            objectData = checkNode(child);
            if (objectData) break;
          }
        }

        const objectName: string | undefined =
          objectData?.model?.name || objectData?.raw?.name || undefined;
        const speckleType: string | undefined =
          objectData?.raw?.speckle_type || undefined;
        const applicationId: string | undefined =
          objectData?.raw?.applicationId || undefined;

        let position: [number, number, number] = [0, 0, 0];
        let entityBounds: any;
        try {
          const renderView = objectData?.model?.renderView || objectData?.renderView;
          if (renderView?.aabb) {
            const aabb = renderView.aabb as any;
            const cx = (aabb.min.x + aabb.max.x) / 2;
            const cy = (aabb.min.y + aabb.max.y) / 2;
            const cz = (aabb.min.z + aabb.max.z) / 2;
            position = [cx, cy, cz];
            entityBounds = {
              min: [aabb.min.x, aabb.min.y, aabb.min.z] as [number, number, number],
              max: [aabb.max.x, aabb.max.y, aabb.max.z] as [number, number, number],
              center: position,
            };
          }
        } catch { /* ignore */ }

        // If the viewer couldn't provide bounds, use the foley position as fallback
        if (!entityBounds && fallbackPosition) {
          position = fallbackPosition;
          entityBounds = {
            min: [fallbackPosition[0] - 0.5, fallbackPosition[1] - 0.5, fallbackPosition[2] - 0.5] as [number, number, number],
            max: [fallbackPosition[0] + 0.5, fallbackPosition[1] + 0.5, fallbackPosition[2] + 0.5] as [number, number, number],
            center: fallbackPosition,
          };
        }

        return {
          id: treeId,
          nodeId: treeId,
          applicationId,
          name: objectName,
          type: speckleType,
          position,
          bounds: entityBounds,
        };
      };

      // Convert text prompts to sound configs
      const newConfigs = prompts.map(p => {
        const normalizedCategory = (p.metadata?.category || '').toLowerCase().replace(/[\s-]+/g, '_');
        const isBackground = normalizedCategory === 'background' || normalizedCategory === 'background_sound';
        const orchestrateMeta = p.metadata?.orchestrateMeta;
        const scenarioSource = p.metadata?.scenarioSource;
        const isSpeech = orchestrateMeta?.isSpeech
          || scenarioSource?.isSpeech
          || normalizedCategory === 'speech';
        const variantCount = orchestrateMeta?.variants?.length
          ? Math.max(...orchestrateMeta.variants, 1)
          : (scenarioSource?.copyCount ?? 1);
        const catalogSound = p.metadata?.catalogSound;

        // Resolve entities: orchestrateMeta.allObjectIds, or scenarioSource.objectsInvolved,
        // or the prompt's resolved analysis group(s) — each group expands to ALL its object ids.
        const resolvedEntities = (() => {
          const allIds = orchestrateMeta?.allObjectIds?.length
            ? orchestrateMeta.allObjectIds
            : (scenarioSource?.objectsInvolved?.length ? scenarioSource.objectsInvolved : null);
          if (allIds && allIds.length) {
            return allIds.map((objId: string) => {
              const primaryRaw = { id: objId, foleyPosition: p.position };
              return resolveEntityFromTreeId(objId, primaryRaw.foleyPosition);
            }).filter(Boolean);
          }

          const groupEntities = (p.entities ?? (p.entity ? [p.entity] : [])).filter(Boolean);
          if (groupEntities.length === 0) return undefined;

          const expanded: any[] = [];
          for (const ent of groupEntities) {
            const ids: string[] = Array.isArray(ent.object_ids) && ent.object_ids.length
              ? ent.object_ids
              : (ent.id ? [ent.id] : []);
            if (ids.length === 0) continue;
            const groupBounds = ent.bounds;
            const fallbackPos: [number, number, number] | undefined = groupBounds?.center
              ? [groupBounds.center[0], groupBounds.center[1], groupBounds.center[2]]
              : (Array.isArray(ent.position) && ent.position.length >= 3
                  ? [ent.position[0], ent.position[1], ent.position[2]]
                  : p.position);
            for (const objId of ids) {
              const resolved = resolveEntityFromTreeId(objId, fallbackPos);
              if (!resolved) continue;
              expanded.push({
                ...resolved,
                groupName: ent.name,
                sourceGroupIndex: ent.index,
                bounds: resolved.bounds ?? groupBounds,
                position: resolved.position
                  ?? (groupBounds?.center
                      ? [groupBounds.center[0], groupBounds.center[1], groupBounds.center[2]]
                      : fallbackPos),
              });
            }
          }
          return expanded.length ? expanded : undefined;
        })();

        const config: SoundGenerationConfig = {
          prompt: isSpeech
            ? (orchestrateMeta?.speechLines?.[0] || scenarioSource?.speechLines?.[0] || scenarioSource?.script || p.text)
            : p.text,
          duration: isBackground ? DEFAULT_BACKGROUND_DURATION_SECONDS : (p.metadata?.duration_seconds ?? 10),
          guidance_scale: 0.9,
          negative_prompt: '',
          seed_copies: variantCount,
          steps: useSoundscapeStore.getState().globalSteps,
          dbfs: p.metadata?.dbfs ?? DEFAULT_DBFS,
          interval_seconds: isBackground ? 0 : (p.metadata?.interval_seconds ?? 5),
          display_name: p.displayName || (p.text.length > 50 ? p.text.substring(0, 47) + '...' : p.text),
          entities: resolvedEntities,
          entity: resolvedEntities?.[0], // backward compat
          type: isSpeech ? 'text-to-speech' : catalogSound ? 'catalog' : undefined,
          // Crowd bed picked from the catalogue: plays the recording, no generation.
          ...(catalogSound && !isSpeech ? {
            selectedCatalogSound: catalogSound,
            catalogSelectedCategory: { id: catalogSound.category, name: catalogSound.category },
          } : {}),
          voice_name: isSpeech ? (orchestrateMeta?.voiceName || scenarioSource?.voiceName || 'Kore') : undefined,
          ...(isSpeech && (orchestrateMeta?.voiceStyle || scenarioSource?.voiceStyle)
            ? { voice_style: orchestrateMeta?.voiceStyle || scenarioSource?.voiceStyle }
            : {}),
          ...(p.position && !resolvedEntities?.length ? { position: p.position } : {}),
          ...(!isBackground && p.metadata?.timestamps?.length ? { timestamps: p.metadata.timestamps } : {}),
          ...(p.metadata?.category ? { category: p.metadata.category } : {}),
          // A background bed with a location (window, wall, vent…) stays background but plays
          // positioned: its Global toggle starts off.
          ...(isBackground && p.metadata?.spatial ? { global_playback: false } : {}),
          // Short one-shot (impact, knock): generated at auto length + trimmed.
          ...(!isBackground && p.metadata?.one_shot ? { one_shot: true } : {}),
          ...(parentUsageIndex !== undefined ? { parentUsageOriginalIndex: parentUsageIndex } : {}),
          ...(orchestrateMeta ? {
            orchestrateMeta: {
              orchestrateId: orchestrateMeta.orchestrateId,
              entryId: orchestrateMeta.entryId,
              trigger: orchestrateMeta.trigger,
              variants: orchestrateMeta.variants,
              allObjectIds: orchestrateMeta.allObjectIds,
              speechLines: orchestrateMeta.speechLines,
              isSpeech: orchestrateMeta.isSpeech,
              voiceName: orchestrateMeta.voiceName,
              timestamps: orchestrateMeta.timestamps,
            },
          } : {}),
          ...(scenarioSource ? { scenarioSource } : {}),
        };
        return config;
      });

      console.log('[Analysis→SoundGen] Converted configs with metadata:', 
        newConfigs.map(c => ({ prompt: c.prompt.substring(0, 30), duration: c.duration, dbfs: c.dbfs, interval_seconds: c.interval_seconds, hasEntities: !!c.entities?.length })));

      // Add to sound generation
      soundGen.setSoundConfigsFromPrompts(newConfigs);

      // Scenario-derived cards default the "orchestrate sounds" toggle ON, so a
      // freshly-created scenario sound section orchestrates on its first generate.
      if (newConfigs.some((c) => c.scenarioSource)) {
        soundGen.setOrchestrateSoundsEnabled(true);
      }
      
      // Set up orchestrate iteration links and initial schedule bake
      const hasOrchestrateMeta = newConfigs.some(c => c.orchestrateMeta);
      if (hasOrchestrateMeta) {
        const audioStore = useAudioControlsStore.getState();
        audioStore.syncSoundConfigs(newConfigs);
        audioStore.setOrchestrateIterationLinks(newConfigs);
        audioStore.bakeOrchestrateSchedule();
      }
      
      // Advance to Sounds step in sidebar
      setStepAdvanceTrigger(t => t + 1);

      console.log(`Loaded ${newConfigs.length} prompts from analysis to sound generation`);
    }, parentUsageIndex);
  }, [analysis, soundGen]);

  // The Simple-mode scene workflow needs this handler (it resolves foley object ids
  // through the live viewer) for its "send to sounds" step.
  useEffect(() => {
    registerSendToSoundGeneration(handleSendAnalysisToGeneration);
    return () => registerSendToSoundGeneration(null);
  }, [handleSendAnalysisToGeneration]);

  // Handler: Add analysis config with global model inheritance
  const handleAddAnalysisConfig = useCallback((type: import('@/types/card').CardType) => {
    // For model-analysis configs, pass globalSpeckleData so a new card inherits the loaded model
    if (type === 'model-analysis' && globalSpeckleData) {
      analysis.handleAddConfig(type, globalSpeckleData);
    } else {
      analysis.handleAddConfig(type);
    }
  }, [analysis, globalSpeckleData]);

  // Handler: Add acoustics simulation config. On the Home stage (no model) a new
  // ShoeBox room is fitted to the pending/generated sounds instead of the fixed
  // placeholder room (which is the fallback when there are no sounds).
  const handleAddSimulationConfig = useCallback((mode: SimulationCardMode) => {
    const resonanceBounds = mode === 'resonance' && !useUIStore.getState().globalSpeckleData
      ? getSandboxResonanceBoundsFromScene()
      : undefined;
    useAcousticsSimulationStore.getState().handleAddConfig(mode, resonanceBounds);
  }, []);

  // Handler: Analyze sound events when audio file is uploaded
  const handleAnalyzeSoundEvents = useCallback(async () => {
    if (!fileUpload.audioFile) return;

    try {
      // Use numSounds from text generation settings
      await sed.analyzeSoundEvents(fileUpload.audioFile, DEFAULT_NUM_SOUNDS);
      console.log('✓ Sound event analysis complete');
    } catch (error) {
      console.error('Failed to analyze sound events:', error);
    }
  }, [fileUpload.audioFile, sed]);

  // Handler: Load detected sounds to sound generation tab
  const handleLoadSoundsFromSED = useCallback(() => {
    // Format SED results as sound configs
    const newConfigs = sed.formatForSoundGeneration(soundGen.globalSteps);

    // Add the sound configs (appends to existing configs)
    soundGen.setSoundConfigsFromPrompts(newConfigs);

    // Advance to Sounds step in sidebar
    setStepAdvanceTrigger(t => t + 1);

    console.log(`Loaded ${newConfigs.length} sounds from SED analysis`);
  }, [sed, soundGen]);

  // ============================================================================
  // Home stage → model transition
  // ============================================================================
  type SpeckleModelSelectPayload = {
    model_id: string;
    version_id: string;
    file_id: string;
    url: string;
    object_id: string;
    auth_token?: string;
    display_name?: string;
  };

  // Pending model switch awaiting the user's import / start-fresh choice.
  const [pendingModelSwitch, setPendingModelSwitch] = useState<{
    speckleData: SpeckleModelSelectPayload;
    home: HomeElementsSnapshot;
    isUpload: boolean;
  } | null>(null);
  const [isApplyingModelSwitch, setIsApplyingModelSwitch] = useState(false);

  /** True when the Home stage holds any work (it starts empty on every load). */
  const homeHasImportableWork = homeStageHasWork;

  /** True when a real Speckle model (not the Home sandbox) is the open project. */
  const hasOpenSpeckleModel = () => {
    const modelId = useUIStore.getState().globalSpeckleData?.model_id;
    return !!modelId && modelId !== SANDBOX_MODEL_ID;
  };

  /**
   * Save the open soundscape right away (skipping the 3 s debounce) before it is
   * swapped out by a model switch or a page reload. Best-effort.
   */
  const flushPendingAutosave = async (context: string) => {
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    if (!autosaveEnabledRef.current || !selectHasSaveTarget(useUIStore.getState())) return;
    if (selectIsReadOnlyWorkspace(useWorkspaceStore.getState())) return;
    if (useShareViewStore.getState().isShareView) return;
    lastSaveSourceRef.current = 'autosave';
    try {
      await saveSoundscapeRef.current?.();
    } catch (err) {
      console.warn(`[page.tsx] Could not save before ${context}:`, err);
    }
  };

  /** Empty every domain store so a model opens without the Home elements. */
  const resetDomainForFreshModel = () => {
    // Swapping models invalidates the autosave fingerprint — force the next save.
    lastSavedSignatureRef.current = null;
    pendingAutosaveRef.current = false;
    useSoundscapeStore.getState().restoreSoundscape([], [], {});
    useReceiversStore.getState().clearReceivers();
    useGridListenersStore.getState().restoreGridListeners([]);
    useAcousticsSimulationStore.getState().restoreSimulationState([], null);
    useAnalysisStore.getState().restoreAnalysisState({
      analysisConfigs: [],
      analysisResults: [],
      activeTab: 0,
    });
    const audio = useAudioControlsStore.getState();
    audio.stopAll();
    audio.restoreVolumes({});
    audio.restoreSoundTimestamps({});
    audio.restoreIterationLinks({});
    audio.restoreIterationTrims({});
    audio.restoreExclusions({}, {});
    audio.restoreMuteSolo([], []);
    useAcousticLayerStore.getState().clearAcousticLayer();
    resetUndoAfterLoad();
  };

  // Viewer of a shared workspace: pull the owner's last saved soundscape on demand
  // (never automatically — the viewer may be exploring their own local edits).
  const [isLoadingLatest, setIsLoadingLatest] = useState(false);
  const handleLoadLatestSoundscape = useCallback(async () => {
    const ui = useUIStore.getState();
    const modelId = ui.globalSpeckleData?.model_id ?? ui.homeProject?.modelId;
    if (!modelId || isLoadingLatest) return;
    setIsLoadingLatest(true);
    try {
      const loadResponse = await apiService.loadSoundscapeFromSpeckle(
        modelId,
        useWorkspaceStore.getState().workspace?.id,
      );
      if (loadResponse.found && loadResponse.soundscape_data) {
        // Same domain swap as opening the model (stops playback); viewer, camera and panels stay.
        resetDomainForFreshModel();
        applyRestoredSoundscapePayload(
          loadResponse.soundscape_data,
          `${API_BASE_URL}${loadResponse.audio_base_url}`,
          loadResponse.ir_base_url || undefined,
          suppressOrchestrateBakeRef,
        );
        setStepAdvanceTrigger((t) => t + 1);
      }
      markSoundscapeLoaded(loadResponse.revision);
      // Jobs the owner started since this page loaded show up as generating too.
      await discoverRunningWorkspaceJobs();
      // The reload replaced the cards: re-apply results that finished meanwhile.
      await reconcileFinishedSimulations();
    } catch (err) {
      console.error('[page:loadLatest] Failed to load the latest soundscape:', err);
      notifyError(WORKSPACE_MESSAGES.LOAD_LATEST_FAILED, 'warning');
    } finally {
      setIsLoadingLatest(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoadingLatest]);

  // Handler: Upload model file from right sidebar (direct Speckle upload, bypasses useAnalysis)
  const handleRightSidebarModelUpload = useCallback(async (file: File) => {
    console.log('[page.tsx] Model file dropped in right sidebar:', file.name);

    if (isUploadingGlobalModel) {
      console.log('[page.tsx] Global upload already in progress');
      return;
    }

    setIsUploadingGlobalModel(true);
    const { setGlobalModelUploadProgress } = useUIStore.getState();
    // Study: baseline acoustic intent for a newly imported design.
    if (STUDY_LOG.ASK_INTENT_ON_IMPORT) {
      useStudyStore.getState().requestIntentPrompt({
        kind: 'initial', fromVersionId: null, toVersionId: null, modelId: null, startedAt: Date.now(),
      });
    }
    logStudyEvent('model.import.start', { file_name: file.name });

    try {
      // Upload directly to backend for Speckle conversion; ingestion polls stream
      // live stage / % into the scene loading overlay.
      const uploadResponse = await apiService.uploadFile(file, setGlobalModelUploadProgress);

      // Extract speckle data from response
      // (`apiService.uploadFile` already waited for Speckle ingestion, so version_id
      // / object_id are resolved by the time we get here.)
      const speckleData = 'speckle' in uploadResponse ? uploadResponse.speckle : undefined;

      if (speckleData) {
        console.log('[page.tsx] Model uploaded to Speckle:', speckleData.url);
        setGlobalModelFile(file);
        setGlobalModelUploadProgress({ stage: 'loading', message: null, progress: null, phase: null, attempt: null });
        // Route through the shared select flow so the Home import prompt applies.
        // The upload response carries no display name — label it with the file name
        // (otherwise the import prompt falls back to the raw model id).
        await handleSpeckleModelSelect(
          { ...speckleData, display_name: file.name },
          true,
        );
      } else {
        console.warn('[page.tsx] No Speckle data in upload response');
        setGlobalModelFile(null);
      }
    } catch (error) {
      console.error('[page.tsx] Failed to upload model:', error);
      logStudyEvent('model.import.failed', { file_name: file.name, error: error instanceof Error ? error.message : String(error) });
      useStudyStore.getState().clearIntentPrompt(); // the typed draft stays in localStorage
      handleApiError(error, 'Failed to upload model');
      setGlobalModelFile(null);
    } finally {
      setIsUploadingGlobalModel(false);
      setGlobalModelUploadProgress(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isUploadingGlobalModel, handleApiError]);

  /**
   * Make `speckleData` the active project: viewer target, save target and URL.
   * Leaves the domain stores untouched — callers decide whether to reset them.
   */
  const switchToModelTarget = (speckleData: SpeckleModelSelectPayload) => {
    // Opening a model always starts with the floating panels reduced.
    collapseFloatingPanels();
    // A persisted Acoustic view would auto-open the Object Explorer to define the
    // acoustic region as soon as the model's tree loads — start in Default view.
    if (useUIStore.getState().viewMode === 'acoustic') {
      useUIStore.getState().setViewMode('default');
    }
    setGlobalSpeckleData(speckleData);
    setSpeckleModelUrl(speckleData.url);
    // New model target — invalidate the autosave fingerprint so its content is
    // saved even if it happens to resemble the previous model's.
    lastSavedSignatureRef.current = null;
    // A Speckle model is now the active project.
    useUIStore.getState().setHomeProject(null);
    if (speckleData.display_name) {
      setModelFileName(speckleData.display_name);
    }
    // Persist model_id in URL so a page refresh can restore this session
    router.replace(`/?model_id=${encodeURIComponent(speckleData.model_id)}`, { scroll: false });
  };

  // Load an existing Speckle model directly (no upload needed)
  const handleSpeckleModelSelect = useCallback(async (speckleData: SpeckleModelSelectPayload, isUpload = false) => {
    console.log('[page.tsx] Speckle model selected:', speckleData.url);
    if (hasOpenSpeckleModel()) {
      // Model → model: the current elements belong to the open model's own
      // soundscape (saved with it), so there is nothing to import — save it and
      // open the new model on its own soundscape, without the import prompt.
      await flushPendingAutosave('opening another model');
    } else if (homeHasImportableWork()) {
      // Attaching a model to a saved No-model project whose model has no soundscape
      // yet: move the whole soundscape onto the model as-is (scenes, cards, events,
      // DAW state, listeners). No reset, no merge — ids and parent links stay intact.
      if (useUIStore.getState().homeProject) {
        const { found } = await apiService.soundscapeExists(
          speckleData.model_id,
          useWorkspaceStore.getState().workspace?.id,
        );
        if (!found) {
          console.log('[page.tsx] Attaching model to the No-model project in place:', speckleData.model_id);
          switchToModelTarget(speckleData);
          lastSaveSourceRef.current = 'autosave';
          await saveSoundscapeRef.current?.();
          return;
        }
      }
      // Home stage (or a model with its own soundscape): ask before switching.
      setPendingModelSwitch({ speckleData, home: captureHomeElements(), isUpload });
      return;
    }
    // Always start from a clean domain before opening a model. Without this, a
    // model whose saved soundscape is missing (or has fewer entries) inherits
    // the previous model's configs/events — fresh cards then render as "already
    // generated" because they reuse a stale prompt_index.
    resetDomainForFreshModel();
    switchToModelTarget(speckleData);

    // Auto-load the saved soundscape for this model
    try {
      const loadResponse = await apiService.loadSoundscapeFromSpeckle(speckleData.model_id, useWorkspaceStore.getState().workspace?.id);
      markSoundscapeLoaded(loadResponse.revision);
      if (loadResponse.requires_invite) {
        notifyPrivateWorkspaceModel();
      }
      if (loadResponse.found && loadResponse.soundscape_data) {
        console.log('[page.tsx] Restoring saved soundscape:', loadResponse.soundscape_data);
        const audioBaseUrl = `${API_BASE_URL}${loadResponse.audio_base_url}`;
        // IR base URL is kept as a relative path (e.g. "/soundscapes/{model_id}/ir_files")
        // because AudioOrchestrator prepends the host when fetching IR files
        const irBaseUrl = loadResponse.ir_base_url || undefined;
        useModelVersionStore.getState().setSessionBaseVersion(speckleData.model_id, loadResponse.soundscape_data.version_id || null);
        const restored = restoreSoundscapeState(loadResponse.soundscape_data, audioBaseUrl, irBaseUrl);
        useShareConfigStore.getState().restore(loadResponse.soundscape_data.share_config);
        if (loadResponse.missing_audio_filenames?.length) {
          notifyError(
            `${loadResponse.missing_audio_filenames.length} saved sound file(s) could not be found on the server and were skipped.`,
            'warning',
          );
        }

        // We restore the exact baked timestamps + iteration links below, so suppress the
        // one-shot auto-rebake that the generatedSounds change would otherwise trigger.
        // Only arm it when there are events to restore, so the bake effect is guaranteed
        // to run (and consume the flag) instead of leaving it armed for a later generation.
        if (restored.soundEvents.length > 0) {
          suppressOrchestrateBakeRef.current = true;
        }

        // Atomically restore all soundscape state (configs + events + settings)
        soundGen.restoreSoundscape(
          restored.soundConfigs,
          restored.soundEvents,
          {
            duration: restored.globalSettings.duration,
            steps: restored.globalSettings.steps,
            negativePrompt: restored.globalSettings.negativePrompt,
            audioModel: restored.globalSettings.audioModel,
            ttsModel: restored.globalSettings.ttsModel,
            orchestrateSoundsEnabled: restored.globalSettings.orchestrateSoundsEnabled,
          }
        );

        // sample-audio cards lost their (blob) clip on refresh — reload the bundled sample.
        void soundGen.rehydrateSampleAudioConfigs();

        // Restore user-adjusted volume values
        useAudioControlsStore.getState().restoreVolumes(restored.soundVolumes);

        // Restore stored per-track schedules. Only baked/edited tracks have an
        // entry — the rest stay "auto" and re-derive a default loop from
        // interval_seconds.
        useAudioControlsStore.getState().restoreSoundTimestamps(restored.soundTimestamps);

        // Extend timeline duration to accommodate all restored timestamps
        // (bakeOrchestrateSchedule is suppressed during load, so auto-extend
        //  doesn't fire — we must do it here so iterations beyond the default
        //  60 s are not filtered out by extractTimelineSoundsFromData.)
        let maxEndSec = 0;
        for (const timestamps of Object.values(restored.soundTimestamps)) {
          for (const ts of timestamps) {
            maxEndSec = Math.max(maxEndSec, ts + 10); // 10 s default per-sound duration
          }
        }
        if (maxEndSec > 0) {
          const audioDurMs = Math.ceil((maxEndSec + 10) / 30) * 30 * 1000;
          const currentDurMs = useAudioControlsStore.getState().timelineDurationMs;
          console.log('[page:load] timeline — maxEndSec:', maxEndSec.toFixed(1),
            'computedDurMs:', audioDurMs, 'currentDurMs:', currentDurMs);
          if (audioDurMs > currentDurMs) {
            useAudioControlsStore.getState().setTimelineDurationMs(audioDurMs);
            console.log('[page:load] extended timeline from', currentDurMs, 'to', audioDurMs);
          }
        }

        // Restore the parametric per-iteration variant/entity links between sounds.
        useAudioControlsStore.getState().restoreIterationLinks(
          restored.iterationLinks,
        );
        // Restore per-clip DAW trims (same keys as the iteration links).
        useAudioControlsStore.getState().restoreIterationTrims(
          restored.iterationTrims,
        );
        // Restore hand-set per-occurrence variations and per-sound ranges.
        useAudioControlsStore.getState().restoreVariations(
          restored.iterationVariations,
          restored.soundVariationModes,
        );

        // Restore DAW mute/solo states
        useAudioControlsStore.getState().restoreMuteSolo(
          restored.mutedSounds,
          restored.soloedSounds,
        );

        // Restore persisted solver exclusions (marks in the DAW timeline).
        useAudioControlsStore.getState().restoreExclusions(
          restored.excludedIterations,
          restored.exclusionReasons,
        );

        // Restore receivers (authoritative — the domain was reset above)
        receivers.restoreReceivers(restored.receivers, restored.selectedReceiverId);
        if (restored.receivers.length > 0) {
          console.log(`[page.tsx] Restored ${restored.receivers.length} receivers`);
        }

        // Restore grid listeners
        gridListeners.restoreGridListeners(restored.gridListeners);
        if (restored.gridListeners.length > 0) {
          console.log(`[page.tsx] Restored ${restored.gridListeners.length} grid listeners`);
        }

        // Restore simulation state (authoritative — the domain was reset above)
        // Seed pyroom persistent states BEFORE restoring configs
        // so that when hooks mount they find the correct saved state
        restored.simulationConfigs.forEach(config => {
          if (config.type === 'pyroomacoustics' && config.simulationInstanceId) {
            const pyConfig = config as any;
            usePyroomAcousticsStore.getState().seedInstance(config.simulationInstanceId, {
              simulationSettings: pyConfig.settings,
              simulationResults: pyConfig.simulationResults,
              currentSimulationId: pyConfig.currentSimulationId,
              importedIRIds: pyConfig.importedIRIds,
              sourceReceiverIRMapping: pyConfig.sourceReceiverIRMapping,
              irImported: !!(pyConfig.importedIRIds?.length),
            });
          }
        });

        acousticsSimulation.restoreSimulationState(
          restored.simulationConfigs,
          restored.activeSimulationIndex,
        );
        if (restored.simulationConfigs.length > 0) {
          console.log(
            `[page.tsx] Restored ${restored.simulationConfigs.length} simulations, ` +
            `active index: ${restored.activeSimulationIndex}`
          );
        }

        // Legacy resonance_audio_config may still carry ambisonic order.
        if (restored.resonanceAudioConfig?.ambisonicOrder) {
          await audioOrchestrator.setAmbisonicOrder(
            restored.resonanceAudioConfig.ambisonicOrder as 1 | 2 | 3,
          );
        }

        // Restore the acoustic region (reset with the domain above)
        restoreAcousticSelection(restored.acousticRegion);

        console.log(
          `[page.tsx] Restored ${restored.soundConfigs.length} configs, ` +
          `${restored.soundEvents.length} events`
        );

        // Restore analysis state (cards, results)
        if (loadResponse.soundscape_data.analysis_state) {
          const analysisRestored = restoreAnalysisState(loadResponse.soundscape_data.analysis_state);
          analysis.restoreAnalysisState({
            analysisConfigs: analysisRestored.analysisConfigs,
            analysisResults: analysisRestored.analysisResults,
            activeTab: analysisRestored.activeTab,
          });
          useAreaDrawingStore.getState().hydrateFromConfigs(analysisRestored.analysisConfigs);
          // Rebuild persisted audio-context source Files so the SED waveform/results
          // render after a model reload (the original File object is not JSON-serializable).
          analysis.rehydrateAudioContextSources(audioBaseUrl);
          analysis.rehydrateSceneImages(audioBaseUrl);
          // Rebuild parentUsageOriginalIndex on sound configs from hierarchical save data
          if (analysisRestored.soundConfigParentIndices.size > 0) {
            const storeState = useSoundscapeStore.getState();
            const configs = storeState.soundConfigs.map((c, i) => {
              const parent = analysisRestored.soundConfigParentIndices.get(i);
              return parent !== undefined ? { ...c, parentUsageOriginalIndex: parent } as typeof c : c;
            });
            useSoundscapeStore.setState({ soundConfigs: configs });
          }
          // Restore breadcrumb navigation state and auto-navigate to the first
          // context→usage→sounds chain so only relevant child cards are shown.
          if (analysisRestored.cardFlowState) {
            const cf = analysisRestored.cardFlowState;
            useCardFlowStore.setState({
              contextAdvanced: new Set(cf.contextAdvanced),
              usageAdvanced: new Set(cf.usageAdvanced),
              contextToUsageMap: new Map(Object.entries(cf.contextToUsage).map(([k, v]) => [Number(k), v])),
              usageToSoundMap: new Map(Object.entries(cf.usageToSound).map(([k, v]) => [Number(k), v])),
            });
            // Find the first usage card that has child sounds and pre-set it
            // as the active sound parent so the sidebar filters to only its children.
            // usageAdvanced holds usage card indices, which match parentUsageOriginalIndex
            // on sound configs (contextAdvanced holds context card indices, which don't match).
            if (cf.usageAdvanced.length > 0) {
              useUIStore.getState().setActiveSoundParentIndex(cf.usageAdvanced[0]);
            }
            // Auto-advance to Sounds step — sidebar will pick up activeSoundParentIndex
            setStepAdvanceTrigger(t => t + 1);
          }
          console.log(`[page.tsx] Restored analysis state: ${analysisRestored.analysisConfigs.length} cards, active tab ${analysisRestored.activeTab}`);
        }
        resetUndoAfterLoad();
      }
    } catch (err) {
      console.warn('[page.tsx] Failed to auto-load soundscape:', err);
    }
  }, [
    soundGen.restoreSoundscape,
    receivers.restoreReceivers,
    acousticsSimulation.restoreSimulationState,
    analysis.restoreAnalysisState,
    audioOrchestrator.setAmbisonicOrder,
    audioOrchestrator.setNoIRPreference,
  ]);

  // Model browser selection. With a model already open ("Open another model…"),
  // handleSpeckleModelSelect flushes its autosave and skips the Home import prompt.
  const handleOpenSpeckleModel = useCallback(async (speckleData: SpeckleModelSelectPayload) => {
    await handleSpeckleModelSelect(speckleData);
  }, [handleSpeckleModelSelect]);

  // Refresh button / "vN was published" → Load: wait until the latest version is
  // loadable by the viewer, flush the pending autosave, then reload the page so
  // the viewer, world tree and version store all start clean on the new version.
  const { reloadToLatest } = modelVersion;
  const handleSwitchToLatestVersion = useCallback(async () => {
    try {
      await reloadToLatest(() => flushPendingAutosave('loading the new model version'));
    } catch (error) {
      handleApiError(error, 'Failed to load the new model version');
    }
    // flushPendingAutosave only touches refs and live stores.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadToLatest, handleApiError]);

  // Model pill "Upload new version…": add the file to the OPEN model (whatever its
  // file name), then load the new latest in place — the banner reports its impact.
  const handleUploadNewVersion = useCallback(async (file: File) => {
    const modelId = useUIStore.getState().globalSpeckleData?.model_id;
    const versionsStore = useModelVersionStore.getState();
    if (!modelId || versionsStore.isUploadingVersion) return;
    const fromVersionId = useSpeckleEngineStore.getState().loadedModelVersionId;
    // Study: ask what changed in this version while the shared loading overlay is up.
    useStudyStore.getState().requestIntentPrompt({
      kind: 'version', fromVersionId, toVersionId: null, modelId, startedAt: Date.now(),
    });
    logStudyEvent('model.version_upload.start', { model_id: modelId, from_version_id: fromVersionId, file_name: file.name });
    versionsStore.setUploadingVersion(true);
    const { setGlobalModelUploadProgress } = useUIStore.getState();
    try {
      await apiService.uploadFile(file, setGlobalModelUploadProgress, modelId);
      await useModelVersionStore.getState().fetchVersions();
      const latest = useModelVersionStore.getState().versions[0];
      if (latest) {
        useStudyStore.getState().setIntentTargetVersion(latest.id);
        logStudyEvent('model.version_upload.done', { model_id: modelId, from_version_id: fromVersionId, to_version_id: latest.id });
        useModelVersionStore.getState().switchToVersion(latest.id, useSpeckleEngineStore.getState().loadedModelVersionId);
      }
    } catch (error) {
      logStudyEvent('model.version_upload.failed', { model_id: modelId, error: error instanceof Error ? error.message : String(error) });
      useStudyStore.getState().clearIntentPrompt(); // the typed draft stays in localStorage
      handleApiError(error, 'Failed to upload the new model version');
    } finally {
      useModelVersionStore.getState().setUploadingVersion(false);
      setGlobalModelUploadProgress(null);
    }
  }, [handleApiError]);

  // Resolve the Home import prompt: import / save as a Homepage project / start fresh / cancel.
  const handleImportDecision = useCallback(async (
    choice: 'import' | 'save' | 'fresh' | 'cancel',
    projectName?: string,
  ) => {
    const pending = pendingModelSwitch;
    if (!pending) return;
    if (choice === 'cancel') {
      setPendingModelSwitch(null);
      return;
    }
    setIsApplyingModelSwitch(true);
    setPendingModelSwitch(null);
    try {
      if (choice === 'import') {
        // Persist the Home stage first so nothing is lost, then load the model
        // base and append the Home elements on top.
        lastSaveSourceRef.current = 'autosave';
        await saveSoundscapeRef.current?.();
        const home = pending.home;
        resetDomainForFreshModel();
        await handleSpeckleModelSelect(pending.speckleData, pending.isUpload);
        mergeHomeElements(home, suppressOrchestrateBakeRef);
        // Sync the mounted Sidebar to the imported scene.
        setStepAdvanceTrigger((t) => t + 1);
        // The imported Home elements are part of opening the model.
        resetUndoAfterLoad();
        lastSaveSourceRef.current = 'autosave';
        saveSoundscapeRef.current?.();
      } else if (choice === 'save') {
        // Keep the Home work as a Homepage project (the active one, or a new
        // one named by the user), then open the model on its own soundscape.
        const active = useUIStore.getState().homeProject;
        const name = active?.name ?? (projectName?.trim() || 'Homepage project');
        const modelId = active?.modelId ?? homeProjectIdFromName(name);
        await saveSoundscapeRef.current?.({ modelId, modelName: name });
        resetDomainForFreshModel();
        await handleSpeckleModelSelect(pending.speckleData, pending.isUpload);
      } else {
        resetDomainForFreshModel();
        await handleSpeckleModelSelect(pending.speckleData, pending.isUpload);
      }
    } finally {
      setIsApplyingModelSwitch(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingModelSwitch, handleSpeckleModelSelect]);

  // Resolve the target model for a save from live store state. Autosave calls
  // this without overrides; manual/Home-project saves pass an override.
  const resolveSaveTarget = useCallback((overrides?: { modelId?: string; modelName?: string }) => {
    const uiState = useUIStore.getState();
    const activeHomeProject = uiState.homeProject;
    const overrideModelId =
      overrides?.modelId ?? (uiState.globalSpeckleData ? undefined : activeHomeProject?.modelId);
    const modelId = overrideModelId ?? uiState.globalSpeckleData?.model_id ?? SANDBOX_MODEL_ID;
    const modelName =
      overrides?.modelName ??
      (uiState.globalSpeckleData ? modelId : activeHomeProject?.name ?? modelId);
    return {
      modelId,
      modelName,
      hasTarget: !!overrideModelId || !!uiState.globalSpeckleData,
    };
  }, []);

  // Build the full save payload. Shared by the real save and by the change
  // detector so the fingerprint covers exactly what gets persisted. Reads LIVE
  // store state (never render snapshots): saves run right after imperative store
  // writes (model attach, Home import), before React has re-rendered.
  const buildSavePayload = useCallback(
    (modelId: string, modelName: string, uploadedFilenames: Record<string, string>) => {
      const cardFlowState = useCardFlowStore.getState();
      const liveAnalysis = useAnalysisStore.getState();
      const liveSound = useSoundscapeStore.getState();
      const liveReceivers = useReceiversStore.getState();
      const liveSims = useAcousticsSimulationStore.getState();
      const analysisStateData = buildAnalysisStateSave(
        liveAnalysis.analysisConfigs,
        liveAnalysis.analysisResults,
        liveAnalysis.activeAnalysisTab,
        liveSound.soundConfigs.map(c => ({ parentUsageOriginalIndex: (c as any).parentUsageOriginalIndex })),
        {
          contextAdvanced: [...cardFlowState.contextAdvanced],
          usageAdvanced: [...cardFlowState.usageAdvanced],
          contextToUsage: Object.fromEntries(cardFlowState.contextToUsageMap),
          usageToSound: Object.fromEntries(cardFlowState.usageToSoundMap),
        },
      );

      const payload = buildSoundscapeSavePayload(
        modelId,
        modelName,
        liveSound.soundConfigs,
        liveSound.soundscapeData ?? [],
        {
          duration: liveSound.globalDuration,
          steps: liveSound.globalSteps,
          negativePrompt: liveSound.globalNegativePrompt,
          audioModel: liveSound.audioModel,
          ttsModel: liveSound.ttsModel,
          orchestrateSoundsEnabled: liveSound.orchestrateSoundsEnabled,
        },
        useAudioControlsStore.getState().soundVolumes,
        uploadedFilenames,
        liveReceivers.receivers,
        useGridListenersStore.getState().gridListeners,
        liveReceivers.selectedReceiverId,
        liveSims.simulationConfigs,
        liveSims.activeSimulationIndex,
        undefined,
        useAudioControlsStore.getState().soundTimestamps,
        useAudioControlsStore.getState().iterationLinks,
        [...useAudioControlsStore.getState().mutedSounds],
        [...useAudioControlsStore.getState().soloedSounds],
        useAudioControlsStore.getState().excludedIterations,
        useAudioControlsStore.getState().exclusionReasons,
        useAudioControlsStore.getState().iterationTrims,
        getAcousticSelectionForSave(),
      );

      // Embed analysis state in the soundscape data
      payload.soundscape_data.analysis_state = analysisStateData.analysis_state;

      // Per-occurrence variation (clip-variation.ts): only hand-set values are stored.
      const { iterationVariations, soundVariationModes } = useAudioControlsStore.getState();
      payload.soundscape_data.iteration_variations =
        Object.keys(iterationVariations).length > 0 ? iterationVariations : undefined;
      payload.soundscape_data.sound_variation_modes =
        Object.keys(soundVariationModes).length > 0 ? soundVariationModes : undefined;

      // Public share selection, pruned of deleted scenes / simulations / listeners.
      const shareConfig = pruneShareConfig(selectShareConfig(useShareConfigStore.getState()), {
        scene: new Set(liveAnalysis.analysisConfigs.map((c) => c.scene_id).filter((id): id is string => !!id)),
        simulation: new Set(liveSims.simulationConfigs.map((c) => c.id)),
        listener: new Set([
          ...liveReceivers.receivers.map((r) => r.id),
          ...useGridListenersStore.getState().gridListeners.map((g) => g.id),
        ]),
      });
      const hasShareSelection =
        shareConfig.sceneIds.length + shareConfig.simulationIds.length + shareConfig.listenerIds.length > 0 ||
        shareConfig.links.length > 0 ||
        !!shareConfig.linksInEditor;
      if (hasShareSelection) payload.soundscape_data.share_config = shareConfig;

      // Persist project_id and version_id so the URL bootstrap can reconstruct the viewer
      const speckle = useUIStore.getState().globalSpeckleData;
      if (speckle?.url) {
        const urlMatch = speckle.url.match(/\/projects\/([^/]+)\/models\/([^/@]+)(?:@([^/?]+))?/);
        if (urlMatch) {
          payload.soundscape_data.project_id = urlMatch[1] || '';
          // The version actually loaded (latest or the one chosen in the model menu) —
          // the next open compares the latest with it (model-version banner).
          payload.soundscape_data.version_id =
            useSpeckleEngineStore.getState().loadedModelVersionId || speckle.version_id || urlMatch[3] || '';
        }
      }
      // Persist auth_token for non-public Speckle streams
      if (speckle?.auth_token) {
        payload.soundscape_data.auth_token = speckle.auth_token;
      }

      // Attach analysis/scenario IDs for backend file persistence
      payload.analysis_ids = analysisStateData.analysis_ids.length > 0 ? analysisStateData.analysis_ids : undefined;
      payload.scenario_ids = analysisStateData.scenario_ids.length > 0 ? analysisStateData.scenario_ids : undefined;

      return payload;
    },
    [],
  );

  // Fingerprint of everything that gets persisted. Excludes volatile fields
  // (`base_revision`, derived audio/ir URL lists, and `created_at`, which the
  // serializer stamps with the current time on every build — keeping it would
  // make two fingerprints never match). Blob audio URLs are stable within a
  // session, so uploaded sounds do not cause save churn.
  const computeSaveSignature = useCallback((): string => {
    const { modelId, modelName } = resolveSaveTarget();
    const payload = buildSavePayload(modelId, modelName, {});
    const { created_at: _createdAt, ...stableData } = payload.soundscape_data;
    return stableStringify({
      data: stableData,
      analysis_ids: payload.analysis_ids ?? null,
      scenario_ids: payload.scenario_ids ?? null,
    });
  }, [buildSavePayload, resolveSaveTarget]);

  // Save current soundscape state to Speckle + local storage
  const handleSaveSoundscape = useCallback(async (overrides?: { modelId?: string; modelName?: string }) => {
    // A loaded Speckle model always wins; the No-model project only applies when
    // no model is open.
    const { modelId, modelName, hasTarget } = resolveSaveTarget(overrides);
    // Nothing to save on the fresh Home sandbox (no model, no No-model project).
    if (!hasTarget) return;
    // The public share view never saves.
    if (useShareViewStore.getState().isShareView) return;
    // View-only member of someone else's workspace: never save (manual or shortcut).
    if (selectIsReadOnlyWorkspace(useWorkspaceStore.getState())) return;
    const saveSource = lastSaveSourceRef.current;
    lastSaveSourceRef.current = 'manual';
    if (useUIStore.getState().isSavingSoundscape) {
      // Don't drop a change that arrives mid-save: queue a single follow-up run.
      if (saveSource === 'autosave') pendingAutosaveRef.current = true;
      return;
    }
    setIsSavingSoundscape(true);
    try {
      // 1. Upload blob-URL audio files (library/uploaded sounds) to the server
      const blobSounds = getBlobUrlSounds(useSoundscapeStore.getState().soundscapeData ?? []);
      const uploadedFilenames: Record<string, string> = {};

      if (blobSounds.length > 0) {
        console.log(`[page.tsx] Uploading ${blobSounds.length} blob audio file(s) to server...`);
        const uploadPromises = blobSounds.map(async (event) => {
          try {
            const response = await fetch(event.url);
            const blob = await response.blob();
            const result = await apiService.uploadSoundscapeAudio(modelId, event.id, blob);
            uploadedFilenames[event.id] = result.filename;
            console.log(`[page.tsx] Uploaded blob audio: ${event.display_name} -> ${result.filename}`);
          } catch (err) {
            console.warn(`[page.tsx] Failed to upload blob audio for ${event.id}:`, err);
          }
        });
        await Promise.all(uploadPromises);
      }

      // 2. Persist audio-context source files that don't have a persisted copy yet, so the
      // SED waveform + detected-sounds results can be rebuilt after a refresh. This covers
      // cards whose audio was loaded before persistence existed and never re-saved.
      const liveAnalysis = useAnalysisStore.getState();
      for (let i = 0; i < liveAnalysis.analysisConfigs.length; i++) {
        const cfg = liveAnalysis.analysisConfigs[i] as AudioAnalysisConfig;
        if (cfg?.type !== 'audio' || !cfg.audioFile || cfg.persistedAudioFilename) continue;
        try {
          const { filename } = await apiService.uploadSoundscapeAudio(
            modelId,
            `ctx-audio-${i}-${Date.now()}`,
            cfg.audioFile,
          );
          useAnalysisStore
            .getState()
            .handleUpdateConfig(i, { persistedAudioFilename: filename } as Partial<AnalysisConfig>);
        } catch (err) {
          console.warn(`[page:save] Failed to persist audio context source for config ${i}:`, err);
        }
      }

      // 2b. Save each scene's composer reference image once (data URI → model media dir),
      // so the Scene settings preview and a regenerated scenario survive a reload.
      await persistSceneReferenceImages(modelId);

      // 3. Build save payload (with server filenames for blob sounds + simulation state).
      // Reads live store state, so the freshly-persisted analysis audio filenames
      // from step 2 are included.
      const payload = buildSavePayload(modelId, modelName, uploadedFilenames);
      // Fingerprint of exactly what this save sends (built from the same live
      // state, same moment). Edits made while the request is in flight must NOT
      // be baselined as saved — otherwise the pending autosave sees "no change"
      // and the edit never reaches disk.
      const sentSignature = computeSaveSignatureRef.current?.() ?? null;

      // Optimistic-concurrency token for shared workspaces. The backend rejects
      // the save with 409 if another member has written since we last loaded.
      payload.base_revision = useWorkspaceStore.getState().revision;

      // 4. Save Soundscape
      lastSavePayloadRef.current = { modelId, savedAt: Date.now(), payload };
      const result = await apiService.saveSoundscapeToSpeckle(payload);
      if (typeof result.revision === 'number') {
        // Our own save is what is shown now.
        markSoundscapeLoaded(result.revision);
      }
      // Re-baseline to what was actually sent (after step-2 side effects) so the
      // next autosave skips identical content but still saves mid-flight edits.
      lastSavedSignatureRef.current = sentSignature;
      console.log('[page.tsx] Soundscape saved:', result.message);
    } catch (err) {
      const conflictRevision = (err as { conflictRevision?: number }).conflictRevision;
      if (conflictRevision !== undefined) {
        useWorkspaceStore.setState({ conflictRevision });
        console.warn('[page.tsx] Save rejected (workspace changed); refreshing.', conflictRevision);
        notifyError(
          'This shared workspace changed while you were editing. Your changes were not saved \u2014 reload to get the latest version.',
          'warning',
          {
            label: 'Download my changes',
            onClick: () => {
              const snap = lastSavePayloadRef.current;
              if (!snap) return;
              const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `soundscape-unsaved-${snap.modelId}.json`;
              a.click();
              URL.revokeObjectURL(url);
            },
          },
        );
        void useWorkspaceStore.getState().refresh();
        return;
      }
      console.error('[page.tsx] Failed to save soundscape:', err);
      handleApiError(err, 'Failed to save soundscape');
    } finally {
      setIsSavingSoundscape(false);
      // A content change arrived while this save was running — run one follow-up
      // autosave (next tick, so `isSavingSoundscape` is false and the latest save
      // handler is used) unless the content is now identical to what we saved.
      if (pendingAutosaveRef.current) {
        pendingAutosaveRef.current = false;
        setTimeout(() => {
          const signature = computeSaveSignatureRef.current?.() ?? null;
          if (signature !== null && signature === lastSavedSignatureRef.current) return;
          lastSaveSourceRef.current = 'autosave';
          void saveSoundscapeRef.current?.();
        }, 0);
      }
    }
  }, [
    resolveSaveTarget,
    buildSavePayload,
    handleApiError,
  ]);

  // Keep the autosave refs in sync with the latest builders/handlers
  saveSoundscapeRef.current = handleSaveSoundscape;
  computeSaveSignatureRef.current = computeSaveSignature;

  // Research-study interaction logging — inert unless the backend enables it.
  // Snapshots reuse exactly what autosave persists (credentials are dropped).
  useStudyLogging({
    orchestrator: audioOrchestrator.orchestrator,
    buildSnapshot: () => {
      const { modelId, modelName } = resolveSaveTarget();
      const payload = buildSavePayload(modelId, modelName, {});
      return {
        data: payload.soundscape_data,
        analysis_ids: payload.analysis_ids ?? null,
        scenario_ids: payload.scenario_ids ?? null,
      };
    },
    listener: { fpsActive: isFPSModeActive, activeListenerId: activeIRGroupId },
    activeGridListenerId,
  });

  // Save the Home sandbox as a named local "Homepage project" (home-<slug>).
  const handleSaveHomeProject = useCallback(async (name: string) => {
    const modelId = homeProjectIdFromName(name);
    setIsSavingHomeProject(true);
    try {
      await handleSaveSoundscape({ modelId, modelName: name });
      // The saved project becomes the active one → Home button + auto-save on,
      // and the URL points at it so a refresh reopens the project directly.
      useUIStore.getState().setHomeProject({ modelId, name });
      window.history.replaceState(null, '', homeProjectUrl(modelId));
      // Re-baseline against the now-active project so the first autosave does
      // not re-save content identical to what was just written.
      lastSavedSignatureRef.current = computeSaveSignatureRef.current?.() ?? null;
    } finally {
      setIsSavingHomeProject(false);
      setShowHomeProjectModal(false);
    }
  }, [handleSaveSoundscape]);

  // Reload a saved Homepage project onto the sandbox stage via the URL bootstrap.
  const handleOpenHomeProject = useCallback((modelId: string) => {
    setShowHomeProjectModal(false);
    window.location.href = homeProjectUrl(modelId);
  }, []);

  // Make the saved soundscape.json match what is on screen (Send scenes reads the
  // source from disk). Waits for an in-flight save, then saves only when the
  // content differs from the last save. Resolves false when the save failed —
  // a successful save re-baselines `lastSavedSignatureRef` to the live content.
  const flushSoundscapeSave = useCallback(async (): Promise<boolean> => {
    const isSaved = () => {
      const signature = computeSaveSignatureRef.current?.() ?? null;
      return signature !== null && signature === lastSavedSignatureRef.current;
    };
    for (let attempt = 0; attempt < SCENE_TRANSFER.SAVE_MAX_ATTEMPTS; attempt++) {
      const waitStart = Date.now();
      while (useUIStore.getState().isSavingSoundscape) {
        if (Date.now() - waitStart > SCENE_TRANSFER.SAVE_WAIT_TIMEOUT_MS) return false;
        await new Promise((resolve) => setTimeout(resolve, SCENE_TRANSFER.SAVE_POLL_MS));
      }
      if (isSaved()) return true;
      lastSaveSourceRef.current = 'manual';
      await saveSoundscapeRef.current?.();
      if (isSaved()) return true;
    }
    return false;
  }, []);

  // Wrapped file change handler to clear SED results and load audio info
  const handleFileChangeWithSEDClear = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    fileUpload.handleFileChange(e);

    // Only clear SED results if it's an audio file (to replace previous audio)
    const selectedFile = e.target.files?.[0];
    if (selectedFile) {
      // Check if it's an audio file by extension
      const isAudio = /\.(wav|mp3|flac|ogg|m4a|aac)$/i.test(selectedFile.name);
      if (isAudio) {
        sed.clearSEDResults();
        await sed.loadAudioInfo(selectedFile);
      }
    }
  }, [fileUpload, sed]);

  // Note: model upload for context cards is handled at load time (global Speckle data).

  // Handle sound config removal — unlinks entity color before deleting the card
  const handleRemoveSoundConfig = useCallback((index: number) => {
    // Unlink all entities from Speckle filtering before removing the config
    const config = soundGen.soundConfigs[index];
    for (const ent of config?.entities || []) {
      const objectId = resolveEntityObjectId(ent);
      if (objectId) unlinkObjectFromSound(objectId);
    }
    soundGen.handleRemoveConfig(index);
  }, [soundGen.soundConfigs, soundGen.handleRemoveConfig, unlinkObjectFromSound, resolveEntityObjectId]);

  // Explicit "reveal sound" (scene right-click menu, review panel): focus the
  // sound with `reveal` so the Simple-mode scene panel opens on it. Plain sphere /
  // DAW / linked-object clicks only call uiStore.focusSound and never open panels.
  const handleSelectSoundCard = useCallback((promptIndex: number) => {
    useUIStore.getState().focusSound(promptIndex, 'scene', true);

    // Expand the left sidebar and reveal the Sounds step so the clicked
    // sound's card is actually visible (the mounted Sidebar reacts to the
    // soundsNavTrigger, not to setIsLeftSidebarExpanded alone).
    setIsLeftSidebarExpanded(true);
    useUIStore.getState().triggerSoundsNav();

    // Set selectedEntity with objectType 'Sound' → triggers right sidebar expansion
    const sound = soundGen.generatedSounds.find(s => s.prompt_index === promptIndex);
    const soundName = sound?.display_name || sound?.prompt || `Sound #${promptIndex + 1}`;

    setSelectedEntity({
      objectId: `sound_prompt_${promptIndex}`,
      objectName: soundName,
      objectType: 'Sound',
      soundData: { promptIndex },
    });
  }, [soundGen.generatedSounds, setSelectedEntity]);

  // Review panel → a sound: activate the card's sound scene (its usage card),
  // open that scene in the sidebar, then expand the sound card itself.
  const handleRevealSoundInScene = useCallback((configIndex: number) => {
    const config = useSoundscapeStore.getState().soundConfigs[configIndex];
    if (!config) return;
    const usageIndex = config.parentUsageOriginalIndex ?? null;
    const contextIndex = usageIndex !== null
      ? useAnalysisStore.getState().analysisConfigs[usageIndex]?.parentContextOriginalIndex ?? null
      : null;
    useUIStore.getState().setIsLeftSidebarExpanded(true);
    syncExpertNavigation(2, contextIndex, usageIndex);
    // Focus the card once the scene's sounds are shown (a new focus version
    // re-expands it even when it was the last focused one).
    requestAnimationFrame(() => handleSelectSoundCard(configIndex));
  }, [handleSelectSoundCard]);

  // Entity linking handlers
  const handleStartLinkingEntity = useCallback((configIndex: number) => {
    setIsLinkingEntity(true);
    setLinkingConfigIndex(configIndex);
    delete preGenActiveEntityRef.current[configIndex];
    // Start with a clean slate — never commit a stale selection from a previous interaction.
    useSpeckleStore.getState().clearViewerSelection();
  }, []);

  const handleCancelLinkingEntity = useCallback(() => {
    setIsLinkingEntity(false);
    setLinkingConfigIndex(null);
    useSpeckleStore.getState().clearViewerSelection();
  }, []);

  const handleFinishLinkingEntity = useCallback(() => {
    const configIndex = linkingConfigIndex;
    setIsLinkingEntity(false);
    setLinkingConfigIndex(null);
    // Exit linking BEFORE reading the selection so the whole commit is one atomic
    // "Done" — the clicked selection already accumulated in selectedObjectIds.
    const selectedIds = useSpeckleStore.getState().selectedObjectIds;
    useSpeckleStore.getState().clearViewerSelection();
    if (configIndex === null || selectedIds.length === 0) return;

    // Resolve the selected Speckle ids → full sound entities (position/bounds from
    // the world tree), reusing the shared builder.
    let worldTree: any = null;
    try { worldTree = viewerRef.current?.getWorldTree() ?? null; } catch { /* ignore */ }

    const currentConfig = soundGen.soundConfigs[configIndex];
    const existingEntities: any[] = currentConfig?.entities || [];
    // Dedupe by stable identity (applicationId) AND current tree id, so clicking a
    // display mesh whose host is already linked does not create a duplicate.
    const existingIds = new Set<string>();
    existingEntities.forEach((e: any) => {
      if (e.applicationId) existingIds.add(e.applicationId);
      const current = resolveEntityObjectId(e);
      if (current) existingIds.add(current);
      if (e.nodeId) existingIds.add(e.nodeId);
      if (e.id) existingIds.add(e.id);
    });

    // Dedupe against already-linked entities, then append each new one.
    const newEntities: any[] = [];
    for (const id of selectedIds) {
      if (existingIds.has(id)) continue;
      const entity = worldTree
        ? buildEntityFromObjectId(worldTree, id, [...existingEntities, ...newEntities])
        : null;
      if (!entity) continue;
      const stableKey = entity.applicationId || entity.nodeId || entity.id;
      if (stableKey && existingIds.has(stableKey)) continue;
      if (stableKey) existingIds.add(stableKey);
      newEntities.push(entity);
    }
    if (newEntities.length === 0) return;

    // Append all new entities (first position unchanged → generated sound position stays).
    for (const entity of newEntities) {
      soundGen.handleAttachSoundToEntity(configIndex, entity, true);
    }
    // Link in Speckle context so object↔sound highlight + icon state update.
    for (const entity of newEntities) {
      const objectId = resolveEntityObjectId(entity);
      if (objectId) linkObjectToSound(objectId, configIndex);
    }
  }, [
    linkingConfigIndex,
    soundGen,
    linkObjectToSound,
    resolveEntityObjectId,
  ]);

  // Enter commits the multi-selection, Escape cancels (grid-listener behaviour).
  // Typing-sensitive: a focused prompt textarea must not trigger Enter-commit.
  useObjectSelectionPhase({
    active: isLinkingEntity && linkingConfigIndex !== null,
    hasConfirmedSelection: false,
    onCommit: () => { handleFinishLinkingEntity(); return true; },
    onEscape: () => handleCancelLinkingEntity(),
    ignoreTyping: true,
    deps: [handleFinishLinkingEntity, handleCancelLinkingEntity, linkingConfigIndex],
  });

  // Track pre-gen entity selections to preserve after generation
  const preGenActiveEntityRef = useRef<Record<number, number>>({});

  const handleSelectLinkedEntity = useCallback((configIndex: number, entityArrayIdx: number) => {
    const config = soundGen.soundConfigs[configIndex];
    if (!config?.entities || entityArrayIdx >= config.entities.length) return;
    const entity = config.entities[entityArrayIdx];
    if (!entity) return;
    const pos: [number, number, number] = entity.bounds?.center
      ? [entity.bounds.center[0], entity.bounds.center[1], entity.bounds.center[2]]
      : entity.position && entity.position.length >= 3
        ? [entity.position[0], entity.position[1], entity.position[2]]
        : [0, 0, 0];
    const generatedSound = soundGen.generatedSounds.find(s =>
      s.prompt_index === configIndex ||
      (s.prompt_index >= 10000 && Math.floor(s.prompt_index / 10000) === configIndex)
    );
    if (generatedSound) {
      soundGen.selectLinkedEntity(generatedSound.id, entity.index ?? entityArrayIdx, pos);
    } else {
      soundGen.handleUpdateConfig(configIndex, 'position', pos);
      preGenActiveEntityRef.current[configIndex] = entityArrayIdx;
    }
  }, [soundGen]);

  const handleClearLinkedEntities = useCallback((configIndex: number) => {
    const config = soundGen.soundConfigs[configIndex];
    // A card is "linked" if either the config carries entities OR one of its
    // generated variants carries an entity_index. These can drift (TTS mapping,
    // undo/redo, partial detaches), so never gate the whole handler on one side —
    // otherwise clicking Unlink silently does nothing.
    const hasConfigEntities = !!config?.entities?.length;
    const hasLinkedVariant = soundGen.generatedSounds.some(
      (s: any) =>
        (s.prompt_index === configIndex ||
          (s.prompt_index >= 10000 && Math.floor(s.prompt_index / 10000) === configIndex)) &&
        s.entity_index !== undefined,
    );
    if (!hasConfigEntities && !hasLinkedVariant) return;

    // Clears config.entities, strips entity_index from ALL variants and removes
    // every object link for the card.
    soundGen.handleDetachSoundFromEntity(configIndex);
    delete preGenActiveEntityRef.current[configIndex];
    // Also clear iteration links so link icons disappear from timeline
    const genSound = soundGen.generatedSounds.find(s =>
      s.prompt_index === configIndex ||
      (s.prompt_index >= 10000 && Math.floor(s.prompt_index / 10000) === configIndex)
    );
    if (genSound) {
      useAudioControlsStore.getState().clearAllIterationLinksForSound(genSound.id);
    }
  }, [soundGen]);

  /**
   * Wrapper for handleUpdateConfig (kept for prop compatibility)
   */
  const handleUpdateSoundConfig = useCallback((index: number, field: keyof SoundGenerationConfig, value: any) => {
    soundGen.handleUpdateConfig(index, field, value);
  }, [soundGen]);

  /**
   * Handle selection of IR from server library
   * Downloads the IR and loads it into auralization AND audio orchestrator
   */
  const handleSelectIRFromLibrary = useCallback(async (irMetadata: any) => {
    try {
      // Build full URL (irMetadata.url is relative like "/static/impulse_responses/file.wav")
      const fullUrl = `${API_BASE_URL}${irMetadata.url}`;

      // Download the IR file from the server
      const response = await fetch(fullUrl);
      if (!response.ok) {
        throw new Error(`Failed to download IR: ${response.statusText}`);
      }

      const blob = await response.blob();
      const file = new File([blob], irMetadata.name, { type: 'audio/wav' });

      // Load into AudioOrchestrator (handles all IR processing)
      await audioOrchestrator.loadImpulseResponse(file);

      // Select the IR to activate it (triggers mode switch)
      await audioOrchestrator.selectImpulseResponse();

      // Update selected IR ID and store full metadata for reload
      setSelectedIRId(irMetadata.id);
      setSelectedIRMetadata(irMetadata);
    } catch (error) {
      console.error('[Auralization Page] Error loading IR from library:', error);
      throw error;
    }
  }, [audioOrchestrator]);

  /**
  * Handle IR imported from a simulation
   * Triggers a refresh of the IR library list
   */
  const handleIRImported = useCallback(() => {
    // Increment trigger to force ImpulseResponseUpload to reload its list
    triggerIRRefresh();
    console.log('[Page] IR imported from simulation, triggering IR library refresh');
  }, []);

  /**
   * Clear/deselect the current IR (disable auralization)
   */
  const handleClearIR = useCallback(() => {
    audioOrchestrator.clearImpulseResponse();
    setSelectedIRId(null);
    setSelectedIRMetadata(null);
  }, [audioOrchestrator]);

  /**
   * Handle IR gain (linear peak-offset) changes from import-irs advanced settings.
   */
  const handleIRGainChange = useCallback((_index: number, gainOffset: number) => {
    const orchestrator = orchestratorRef.current;
    if (orchestrator && typeof (orchestrator as any).setIRGain === 'function') {
      (orchestrator as any).setIRGain(gainOffset);
    }
  }, []);

  const handleIRNormalizeChange = useCallback((_index: number, enabled: boolean) => {
    const orchestrator = orchestratorRef.current;
    if (orchestrator && typeof (orchestrator as any).setNormalize === 'function') {
      (orchestrator as any).setNormalize(enabled);
    }
  }, []);

  // Re-apply the active card's persisted IR gain/normalize whenever the active card
  // or its config changes — otherwise the values only take effect while dragging.
  //
  // The IR peak-offset gain is a GLOBAL control on the mode, but its value is
  // per-card. Applying a leftover import-irs offset (e.g. -0.87) to a   pyroom/pffdtd
  // IR with a different natural peak drives (peak + offset)/peak to <= 0, i.e. the
  // gain node mutes and the convolution goes silent. So always re-apply the ACTIVE
  // card's values, defaulting to 0/off when the card does not define them.
  useEffect(() => {
    const idx = acousticsSimulation.activeSimulationIndex;
    if (idx === null) return;
    const cfg = acousticsSimulation.simulationConfigs[idx] as {
      type?: string;
      irGain?: number;
      irNormalizeEnabled?: boolean;
    } | undefined;
    if (!cfg) return;
    const orchestrator = audioOrchestrator.orchestrator;
    if (!orchestrator) return;
    if (typeof (orchestrator as any).setNormalize === 'function') {
      (orchestrator as any).setNormalize(!!cfg.irNormalizeEnabled);
    }
    if (typeof (orchestrator as any).setIRGain === 'function') {
      (orchestrator as any).setIRGain(cfg.irGain ?? 0);
    }
  }, [audioOrchestrator.orchestrator, acousticsSimulation.activeSimulationIndex, acousticsSimulation.simulationConfigs]);

  /**
   * Toggle IR normalization
   */
  const handleToggleNormalize = useCallback((enabled: boolean) => {
    audioNormalization.toggleNormalize(enabled);
  }, [audioNormalization]);

  const handleResetAdvancedSettings = useCallback(() => {
    // Models go back to following the constants.ts defaults (no longer persisted).
    clearChosenModels();
    soundGen.handleResetToDefaults();
    audioNormalization.reset();
    setShowAxesHelper(false);
    setListenerOrientation({ ...DEFAULT_LISTENER_ORIENTATION });
    setShowLabelSprites(true);
    setShowHoveringHighlight(true);
    setShowSoundSpheres(true);
    setShowSceneListeners(true);
    useUIStore.getState().setShowScenarioParcours(false);
    setGlobalSoundSpeed(343);
    const audio = useAudioControlsStore.getState();
    audio.resetGlobalBaseDbfs();
    audio.setTtsLanguage(TTS_DEFAULT_LANGUAGE);
    audio.resetTimelineDurationMs();
    useUIStore.getState().setEnableAutoSave(true);
    setShowGroundGrid(false);
    setGroundGridSpacing(2);
    setGroundGridColor('');
    useUIStore.getState().setShowGroundGridLabels(true);
  }, [soundGen.handleResetToDefaults, audioNormalization.reset,
      setShowLabelSprites, setShowHoveringHighlight, setShowSoundSpheres, setShowSceneListeners,
      setGlobalSoundSpeed,
      setShowGroundGrid, setGroundGridSpacing, setGroundGridColor]);

  const handleDeleteHistory = useCallback(async () => {
    // Fall back to the reserved sandbox id so Home-stage history can be deleted
    // too (autosave/stats already use this fallback).
    const modelId =
      useUIStore.getState().globalSpeckleData?.model_id ?? SANDBOX_MODEL_ID;
    if (!modelId) return;
    try {
      await apiService.deleteSoundscapeHistory(modelId);
    } catch {
      // proceed with reload even if API fails
    }
    // The acoustic region lives in the deleted soundscape.json — nothing else to reset.
    window.location.reload();
  }, []);

  /**
   * Remove a simulation card, then delete the IRs it exclusively owned from the
   * backend library. Scoped to 'import-irs' cards and reference-counted against
   * the configs alive at deletion time so IRs still used elsewhere are never
   * removed. The removal is undoable, so the backend deletion is deferred until
   * it can no longer be undone (undo-safe-deletion) — an undone removal keeps
   * its IRs.
   */
  const handleRemoveSimulationConfig = useCallback((index: number) => {
    const store = useAcousticsSimulationStore.getState();
    const target = store.simulationConfigs[index];
    const ids = target && target.type === 'import-irs' ? collectSimulationIRIds(target) : new Set<string>();

    store.handleRemoveConfig(index);

    const isReferenced = (irId: string) =>
      useAcousticsSimulationStore.getState().simulationConfigs.some((cfg) => collectSimulationIRIds(cfg).has(irId));
    for (const id of ids) {
      scheduleUndoSafeDeletion(`ir:${id}`, {
        isReferenced: () => isReferenced(id),
        run: () => apiService.deleteImpulseResponse(id).then(() => useUIStore.getState().triggerIRRefresh()),
      });
    }
  }, []);

  // Handler: Material assignment selection (NEW)
  const handleSelectGeometry = useCallback((selection: SelectedGeometry | null) => {
    setSelectedGeometry(selection);
  }, []);

  // Handler: Geometry hover (NEW - for hover highlighting)
  const handleHoverGeometry = useCallback((selection: SelectedGeometry | null) => {
    setHoveredGeometry(selection);
  }, []);

  // Handler: Material assignment (NEW)
  const handleAssignMaterial = useCallback((selection: SelectedGeometry, material: AcousticMaterial | null) => {
    console.log('[Page] Material assigned:', { selection, material });

    // Update the active simulation's faceToMaterialMap for immediate 3D coloring
    if (acousticsSimulation.activeSimulationIndex !== null) {
      const activeConfig = acousticsSimulation.simulationConfigs[acousticsSimulation.activeSimulationIndex];

      if (activeConfig && (activeConfig as any).faceToMaterialMap) {
        const updatedMap = new Map((activeConfig as any).faceToMaterialMap);

        // Get the geometry data to find all faces affected by this assignment
        const geometryData = fileUpload.geometryData;

        // Strip prefix from material ID (pyroom_) to match backend format
        const materialId = material ? (
          material.id.startsWith('pyroom_') ? material.id.substring(7) :
          material.id
        ) : null;

        if (selection.type === 'face' && selection.faceIndex !== undefined) {
          // Single face assignment
          if (materialId) {
            updatedMap.set(selection.faceIndex, materialId);
          } else {
            updatedMap.delete(selection.faceIndex);
          }
        } else if (selection.type === 'entity' && selection.entityIndex !== undefined && geometryData?.face_entity_map) {
          // Entity-level assignment: update all faces of this entity
          geometryData.face_entity_map.forEach((entityIndex, faceIndex) => {
            if (entityIndex === selection.entityIndex) {
              if (materialId) {
                updatedMap.set(faceIndex, materialId);
              } else {
                updatedMap.delete(faceIndex);
              }
            }
          });
        } else if (selection.type === 'layer' && selection.layerId && geometryData?.face_entity_map) {
          // Layer-level assignment: update all faces of entities in this layer
          geometryData.face_entity_map.forEach((entityIndex, faceIndex) => {
            const entity = fileUpload.modelEntities.find(e => e.index === entityIndex);
            if (entity && entity.layer === selection.layerId) {
              if (materialId) {
                updatedMap.set(faceIndex, materialId);
              } else {
                updatedMap.delete(faceIndex);
              }
            }
          });
        } else if (selection.type === 'global' && geometryData?.faces) {
          // Global assignment: update all faces
          if (materialId) {
            for (let i = 0; i < geometryData.faces.length; i++) {
              updatedMap.set(i, materialId);
            }
          } else {
            updatedMap.clear();
          }
        }

        // Update the simulation config with the new faceToMaterialMap
        acousticsSimulation.handleUpdateConfig(acousticsSimulation.activeSimulationIndex, {
          faceToMaterialMap: updatedMap
        } as any);

        console.log('[Page] Updated active simulation faceToMaterialMap:', {
          simulationIndex: acousticsSimulation.activeSimulationIndex,
          mapSize: updatedMap.size,
          selection,
          material: material?.name,
          materialId: materialId,
          originalId: material?.id
        });
      }
    }
  }, [acousticsSimulation, fileUpload.geometryData, fileUpload.modelEntities]);

  // Handler: Audio Rendering Mode Change (unified handler for all 3 modes)
  const handleAudioRenderingModeChange = useCallback(async (mode: AudioRenderingMode) => {
    // Playback is intentionally NOT stopped here: acoustic-rendering changes are
    // handed over seamlessly by the AudioOrchestrator graph-changed event, which
    // re-dispatches the Transport onto the new mode. Stopping was what made audio
    // cut out when expanding/collapsing cards or switching simulations.
    setAudioRenderingMode(mode);
    console.log('[Page] Audio rendering mode changed to:', mode);

    // When switching away from 'precise' mode, clear the loaded IR (but keep metadata for reload)
    if (mode !== 'precise' && audioOrchestrator.status?.isIRActive) {
      audioOrchestrator.clearImpulseResponse();
      // NOTE: We keep selectedIRId and selectedIRMetadata for reload when returning to precise mode
    }

    // Update AudioOrchestrator's no-IR preference (only for non-IR modes)
    if (mode === 'anechoic' || mode === 'resonance') {
      audioOrchestrator.setNoIRPreference(mode);
    }

    // When switching TO 'precise' mode with a previously selected IR, reload it
    if (mode === 'precise' && selectedIRMetadata && !audioOrchestrator.status?.isIRActive) {
      try {
        console.log('[Page] Reloading previously selected IR:', selectedIRMetadata.name);
        await handleSelectIRFromLibrary(selectedIRMetadata);
      } catch (error) {
        console.error('[Page] Failed to reload IR:', error);
      }
    }
  }, [audioOrchestrator, selectedIRMetadata, handleSelectIRFromLibrary]);

  // Create compatibility config objects for components that still expect them
  const irState = audioOrchestrator.getIRState();
  const auralizationConfig = {
    enabled: audioOrchestrator.status?.isIRActive || false,
    impulseResponseUrl: null,
    impulseResponseBuffer: irState.buffer || null,
    impulseResponseFilename: irState.filename || null,
    normalize: audioNormalization.normalize
  };

  // Handler: Receiver Mode Change (from ThreeScene)
  const handleReceiverModeChange = useCallback((isActive: boolean, receiverId: string | null) => {
    const hasReceivers = receivers.receivers.length > 0;
    console.log('[Page] Receiver mode changed:', { isActive, receiverId, hasReceivers });
    audioOrchestrator.setReceiverMode(isActive, receiverId || undefined, hasReceivers);
  }, [audioOrchestrator, receivers.receivers.length]);

  // Exit go-to-listener / FPS mode. A single listener powers off; a grid stays
  // powered (its points remain shown) — grid power-off is handleToggleGridListenerPower.
  const exitGoToListenerMode = useCallback(() => {
    setActiveIRGroupId(null);
    setIsFPSModeActive(false);
    setGoToReceiverId(null);
    setGoToPosition(null);
    setGoToPositionReceiverId(null);
    setExitFPSTrigger((t) => t + 1);
    setFpsExitCount((t) => t + 1);
    audioOrchestrator.setReceiverMode(false, undefined, receivers.receivers.length > 0);
  }, [audioOrchestrator, receivers.receivers.length]);

  // Grid listener power button: show / hide its points. One powered listener
  // at a time — powering a grid leaves any FPS view first.
  const handleToggleGridListenerPower = useCallback((gridId: string) => {
    if (activeGridListenerId === gridId) {
      if (isFPSModeActive) exitGoToListenerMode();
      setActiveGridListenerId(null);
      return;
    }
    if (isFPSModeActive || activeIRGroupId) exitGoToListenerMode();
    setActiveGridListenerId(gridId);
  }, [activeGridListenerId, isFPSModeActive, activeIRGroupId, exitGoToListenerMode]);

  // Expand the card of a listener; a grid point leaves its grid's card as it is
  const requestListenerCardExpand = useCallback((listenerOrPointId: string) => {
    const isReceiver = receivers.receivers.some((r) => r.id === listenerOrPointId);
    if (!isReceiver && gridPointOf(listenerOrPointId)) return;
    setListenerExpandRequest((prev) => ({ id: listenerOrPointId, seq: (prev?.seq ?? 0) + 1 }));
  }, [receivers.receivers]);

  // Handler: Go To Receiver (activates first-person view at receiver position)
  const handleGoToReceiver = useCallback((receiverId: string) => {
    if (activeIRGroupId === receiverId) {
      exitGoToListenerMode();
      return;
    }

    setActiveIRGroupId(receiverId);

    // Only the import-irs card leaves source–listener pairs unassigned on purpose.
    // Engine sims (pyroom / pffdtd / hybrid) already wrote their mapping when the
    // card completed; missing entries there mean this listener was not simulated
    // (or a partial import), and the orchestrator mutes those sources — do not
    // toast the import-irs warning for them. Share-link activation can power a
    // linked listener in the same tick as sim power-on, which made that toast
    // look like a load race on heavy models.
    const activeSimulation = acousticsSimulation.activeSimulationIndex !== null
      ? acousticsSimulation.simulationConfigs[acousticsSimulation.activeSimulationIndex]
      : null;
    if (activeSimulation?.type === 'import-irs') {
      const activeMapping = (activeSimulation as { sourceReceiverIRMapping?: Record<string, Record<string, unknown>> })
        .sourceReceiverIRMapping;
      if (activeMapping && Object.keys(activeMapping).length > 0) {
        const hasMissingIR = Object.keys(activeMapping).some(
          (sourceId) => !activeMapping[sourceId]?.[receiverId],
        );
        if (hasMissingIR) {
          addError(
            'Some source–listener pairs still need an IR. Auralization stays muted for those sources.',
            'warning',
          );
        }
      }
    }

    // Try regular receivers first
    const receiver = receivers.receivers.find(r => r.id === receiverId);
    if (receiver) {
      setGoToReceiverId(receiverId);
      setIsFPSModeActive(true);
      audioOrchestrator.setReceiverMode(true, receiverId, true);
      setActiveGridListenerId(null);
      return;
    }

    // Try grid listener points: ID format is `${gridListenerId}-${index}`
    const gridPoint = parseGridPointId(receiverId);
    if (gridPoint) {
      const gridListener = gridListeners.gridListeners.find(g => g.id === gridPoint.gridId);
      const point = gridListener?.points[gridPoint.index];
      if (point) {
        // a grid run's point renders its IRs on demand: keep hearing the current ones until they arrive
        if (isPendingActiveGridPoint(receiverId)) {
          audioOrchestrator.orchestrator?.markListenerPending(receiverId);
        }
        setGoToPosition(point);
        setGoToPositionReceiverId(receiverId);
        setIsFPSModeActive(true);
        audioOrchestrator.setReceiverMode(true, receiverId, true);
        setActiveGridListenerId(gridPoint.gridId);
        return;
      }
    }

    console.warn('[Page] handleGoToReceiver: Receiver not found:', receiverId);
  }, [activeIRGroupId, exitGoToListenerMode, receivers.receivers, gridListeners.gridListeners, audioOrchestrator, acousticsSimulation.activeSimulationIndex, acousticsSimulation.simulationConfigs, addError]);

  // Handler: Receiver mesh / grid point double-clicked in 3D scene → power on (FPS) + expand its card
  // (Simple mode: power on only — the floating card stays closed.)
  const handleReceiverDoubleClickedInScene = useCallback((receiverId: string) => {
    handleGoToReceiver(receiverId);
    if (uiMode === 'expert') requestListenerCardExpand(receiverId);
  }, [handleGoToReceiver, requestListenerCardExpand, uiMode]);

  // Share view (and the editor, when Settings → Share opts in): activating one
  // item of a link group activates the others.
  const isShareView = useShareViewStore((s) => s.isShareView);
  const shareActiveListenerId = activeIRGroupId
    ? receivers.receivers.some((r) => r.id === activeIRGroupId)
      ? activeIRGroupId
      : parseGridPointId(activeIRGroupId)?.gridId ?? null
    : activeGridListenerId;
  const activateShareListener = useCallback((listenerId: string) => {
    if (receivers.receivers.some((r) => r.id === listenerId)) {
      if (activeIRGroupId !== listenerId) handleGoToReceiver(listenerId);
    } else if (activeGridListenerId !== listenerId && gridListeners.gridListeners.some((g) => g.id === listenerId)) {
      handleToggleGridListenerPower(listenerId);
    }
  }, [receivers.receivers, gridListeners.gridListeners, activeIRGroupId, activeGridListenerId, handleGoToReceiver, handleToggleGridListenerPower]);
  useShareLinkActivation({
    activeListenerId: shareActiveListenerId,
    activateListener: activateShareListener,
  });

  // Share view: "Reset camera view" also turns every bubble off — the sound
  // scene (stops playback), the acoustic simulation / Resonance rooms and the
  // listener (FPS is already left by SpeckleScene, a grid's points are hidden).
  const handleShareResetView = useCallback(() => {
    deselectActiveScene();
    const sims = useAcousticsSimulationStore.getState();
    if (sims.activeSimulationIndex !== null) sims.handleSetActiveSimulation(null);
    [...sims.activeResonanceIds].forEach((id) => sims.toggleResonanceActive(id));
    if (isFPSModeActive || activeIRGroupId) exitGoToListenerMode();
    setActiveGridListenerId(null);
  }, [isFPSModeActive, activeIRGroupId, exitGoToListenerMode]);

  // Keyboard navigation between listeners while in FPS mode (Shift+arrows): to the nearest listener
  // in the arrow's direction, relative to the view (utils/listenerNavigation.ts), not by list order
  useEffect(() => {
    if (!isFPSModeActive) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!e.shiftKey || !LISTENER_ARROWS.has(e.key)) return;
      e.preventDefault();
      e.stopPropagation();

      // Eligible: single receivers + the shown grids' points (both non-hidden)
      const placed: PlacedListener[] = [
        ...receivers.receivers
          .filter(r => !r.hiddenForSimulation)
          .map(r => ({ id: r.id, position: r.position })),
        ...gridListeners.gridListeners
          .filter(g => !g.hiddenForSimulation && g.showListeners && g.points.length > 0)
          .flatMap(g => g.points.map((position, i) => ({ id: `${g.id}-${i}`, position }))),
      ];
      const { yaw } = useSpeckleEngineStore.getState().currentCameraOrientation;
      const nextId = listenerInDirection(placed, activeIRGroupId ?? '', arrowDirection(e.key as ListenerArrow, yaw));
      if (!nextId) return;

      handleGoToReceiver(nextId);
      requestListenerCardExpand(nextId);
    };

    // Capture phase so Speckle's camera controls (which stopPropagation on arrow keys) can't block this
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isFPSModeActive, activeIRGroupId, receivers.receivers, gridListeners.gridListeners, handleGoToReceiver, requestListenerCardExpand]);

  /**
   * Add a receiver in front of the current camera.
   * When multiple receivers are added without moving the camera, they are placed
   * in a spiral pattern around the first camera-front position.
   * Falls back to the hook's default position if the camera is unavailable.
   */
  const handleAddReceiver = useCallback((type: string) => {
    let position: [number, number, number] | undefined;
    const viewer = viewerRef?.current;
    if (viewer) {
      try {
        // Access the active THREE.Camera from the Speckle renderer
        const camera = (viewer as any).getRenderer().renderingCamera;
        if (camera?.matrixWorld && camera?.position) {
          // Camera looks down its -Z axis; column 2 of matrixWorld is the backward vector
          const mx: number[] = camera.matrixWorld.elements;
          const dx = -mx[8], dy = -mx[9], dz = -mx[10];
          const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
          const d = RECEIVER_CONFIG.CAMERA_PLACEMENT_DISTANCE_M;
          const cameraFront: [number, number, number] = [
            camera.position.x + (dx / len) * d,
            camera.position.y + (dy / len) * d,
            camera.position.z + (dz / len) * d,
          ];

          // Check if camera moved significantly since last receiver placement
          const lastFront = lastReceiverCameraFrontRef.current;
          const distSq = lastFront
            ? (cameraFront[0] - lastFront[0]) ** 2 +
              (cameraFront[1] - lastFront[1]) ** 2 +
              (cameraFront[2] - lastFront[2]) ** 2
            : Infinity;
          const cameraMoved = distSq > SPIRAL_PLACEMENT.CAMERA_MOVE_THRESHOLD ** 2;

          if (cameraMoved) {
            // Reset spiral — camera is at a new position
            lastReceiverCameraFrontRef.current = cameraFront;
            receiversAtCameraFrontRef.current = 0;
          }

          // Place this receiver at the next spiral slot around the anchor point
          const anchor = lastReceiverCameraFrontRef.current!;
          const idx = receiversAtCameraFrontRef.current;
          position = getCameraFrontSpiralPosition(anchor, idx);
          receiversAtCameraFrontRef.current += 1;
        }
      } catch {
        // Camera not ready — fall through to hook default
      }
    }

    // Derive yaw from the current listenerOrientation (look-at direction vector).
    // listenerOrientation.{x,y,z} = look-at offset from receiver position.
    const { x: lx, y: ly, z: lz } = listenerOrientation;
    const dirLen = Math.sqrt(lx * lx + ly * ly + lz * lz) || 1;
    const yaw = Math.atan2(-lx / dirLen, -ly / dirLen);

    receivers.addReceiver(type, position, yaw);
  }, [viewerRef, receivers.addReceiver, listenerOrientation]);

  // Reset go-to triggers after being processed (allows re-triggering same receiver)
  useEffect(() => {
    if (goToReceiverId) {
      const timer = setTimeout(() => setGoToReceiverId(null), 100);
      return () => clearTimeout(timer);
    }
  }, [goToReceiverId]);
  useEffect(() => {
    if (goToPosition) {
      const timer = setTimeout(() => setGoToPosition(null), 100);
      return () => clearTimeout(timer);
    }
  }, [goToPosition]);
  useEffect(() => {
    if (goToPositionReceiverId) {
      const timer = setTimeout(() => setGoToPositionReceiverId(null), 100);
      return () => clearTimeout(timer);
    }
  }, [goToPositionReceiverId]);

  // Compute bounding box for a list of Speckle object IDs using the renderer's
  // native resolution (world-tree lookup + render-view AABB union). A manual
  // walk of batch renderViews cannot match these ids — renderView.renderData.id
  // is a different hash space than the selected object ids.
  const computeBoundsForObjectIds = useCallback(
    (objectIds: string[]): { min: [number, number, number]; max: [number, number, number] } | null => {
      const viewer = viewerRef?.current;
      if (!viewer || objectIds.length === 0) return null;
      try {
        const r = (viewer as any).getRenderer();
        if (typeof r?.boxFromObjects !== 'function') return null;
        const box: THREE.Box3 = r.boxFromObjects(objectIds);
        if (!box || box.isEmpty?.()) return null;
        return {
          min: [box.min.x, box.min.y, box.min.z],
          max: [box.max.x, box.max.y, box.max.z],
        };
      } catch (e) {
        console.error('[computeBoundsForObjectIds]', e);
        return null;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Visible grid listener points: ALL grids with showListeners=true (collapse only hides gradient map)
  const visibleGridListenerPoints = useMemo<[number, number, number][]>(() => {
    const all: [number, number, number][] = [];
    for (const grid of gridListeners.gridListeners) {
      if (grid.showListeners && grid.points.length > 0) {
        all.push(...grid.points);
      }
    }
    return all;
  }, [gridListeners.gridListeners]);

  // Point IDs parallel to visibleGridListenerPoints for double-click routing
  const visibleGridListenerPointIds = useMemo<string[]>(() => {
    const all: string[] = [];
    for (const grid of gridListeners.gridListeners) {
      if (grid.showListeners && grid.points.length > 0) {
        grid.points.forEach((_, i) => all.push(`${grid.id}-${i}`));
      }
    }
    return all;
  }, [gridListeners.gridListeners]);

  // Sync receiver count with AudioOrchestrator when receivers are added/removed
  useEffect(() => {
    if (!audioOrchestrator.isInitialized || !audioOrchestrator.status) return;

    const hasReceivers = receivers.receivers.length > 0;
    const isReceiverModeActive = audioOrchestrator.status.isReceiverModeActive;

    // Update orchestrator about receiver existence (preserving current active state)
    // This ensures warning messages update when receivers are created/deleted
    audioOrchestrator.setReceiverMode(isReceiverModeActive, undefined, hasReceivers);
  }, [receivers.receivers.length, audioOrchestrator.isInitialized]);

  // Cleanup on mount — skip destructive cleanup while jobs are being recovered,
  // after a soundscape restore, or if anything was recovered this session. The
  // backend job discovery must resolve first (`recoveryResolved`) so a job that
  // completed while the window was closed is not deleted before it is fetched.
  const cleanupDoneRef = useRef(false);
  useEffect(() => {
    if (!recoveryResolved || cleanupDoneRef.current) return;
    cleanupDoneRef.current = true;
    if (hasInflightJobs || recoveredSomething) {
      console.log('[page:cleanup] Skipping cleanup — in-flight/recovered jobs present');
      return;
    }
    if (bootstrappedRef.current) {
      console.log('[page:cleanup] Skipping cleanup — soundscape restored from URL');
      return;
    }
    apiService.cleanupGeneratedSounds();
    // Also cleanup impulse responses on page load/refresh
    fetch(`${API_BASE_URL}/api/impulse-responses`).then(async (response) => {
      if (response.ok) {
        const data = await response.json();
        // Delete all IRs on startup for clean state
        for (const ir of data.impulse_responses) {
          try {
            await apiService.deleteImpulseResponse(ir.id);
          } catch (error) {
            console.warn('Failed to cleanup IR:', ir.id, error);
          }
        }
      }
    }).catch(() => {
      // Ignore errors during cleanup
    });
    
    return () => {
      // Unmount-time cleanup must be guarded: if a soundscape was restored from
      // URL (bootstrap) the load endpoint just copied files back into temp/, and
      // the beacon would delete them again before they are re-saved. Also skip
      // while in-flight jobs are being recovered (read live, not the stale
      // closure value). Only clean when no restore happened and no jobs remain.
      if (bootstrappedRef.current) {
        console.log('[page:cleanup] Skipping unmount cleanup — soundscape restored from URL');
        return;
      }
      if (getStoredJobs().length > 0) {
        console.log('[page:cleanup] Skipping unmount cleanup — in-flight jobs present');
        return;
      }
      navigator.sendBeacon(`${API_BASE_URL}/api/cleanup-generated-sounds`);
    };
  }, [recoveryResolved, hasInflightJobs, recoveredSomething]);

  // Props shared by the expert Sidebar and the Simple-mode scene panel
  // (which renders the same SoundGenerationSection for one scene).
  const sidebarProps: SidebarProps = {
    // File upload props
    audioFile: fileUpload.audioFile,
    uploadError: fileUpload.uploadError,
    isUploading: fileUpload.isUploading,
    isDragging: fileUpload.isDragging,
    modelEntities: fileUpload.modelEntities,
    isAnalyzingModel: fileUpload.isAnalyzingModel,
    analysisProgress: fileUpload.analysisProgress,
    onFileChange: handleFileChangeWithSEDClear,
    onDragOver: fileUpload.handleDragOver,
    onDragLeave: fileUpload.handleDragLeave,
    onDrop: fileUpload.handleDrop,
    onUploadModel: fileUpload.handleUploadModel,
    onLoadSampleIfc: () => {},
    activeLoadTab: activeLoadTab,
    setActiveLoadTab: setActiveLoadTab,
    onWidthChange: setLeftSidebarContentWidth,
    // SED props
    isSEDAnalyzing: sed.isSEDAnalyzing,
    sedAudioInfo: sed.sedAudioInfo,
    sedAudioBuffer: sed.sedAudioBuffer,
    sedDetectedSounds: sed.sedDetectedSounds,
    sedError: sed.sedError,
    sedAnalysisOptions: sed.sedAnalysisOptions,
    onAnalyzeSoundEvents: handleAnalyzeSoundEvents,
    onToggleSEDOption: sed.toggleSEDOption,
    onLoadSoundsFromSED: handleLoadSoundsFromSED,
    // Sound generation props
    soundConfigs: soundGen.soundConfigs,
    activeSoundConfigTab: soundGen.activeSoundConfigTab,
    isSoundGenerating: soundGen.isSoundGenerating,
    generatedSounds: soundGen.generatedSounds,
    globalDuration: soundGen.globalDuration,
    globalSteps: soundGen.globalSteps,
    globalNegativePrompt: soundGen.globalNegativePrompt,
    applyDenoising: soundGen.applyDenoising,
    trimSilence: soundGen.trimSilence,
    applyNoiseReduction: soundGen.applyNoiseReduction,
    audioModel: soundGen.audioModel,
    llmModel: soundGen.llmModel,
    setActiveSoundConfigTab: soundGen.setActiveSoundConfigTab,
    onAddSoundConfig: soundGen.handleAddConfig,
    onBatchAddSoundConfigs: soundGen.handleBatchAddConfigs,
    onRemoveSoundConfig: handleRemoveSoundConfig,
    onUpdateSoundConfig: handleUpdateSoundConfig,
    onSoundTypeChange: soundGen.handleTypeChange,
    onGenerateSounds: soundGen.handleGenerate,
    onGenerateSingleSound: soundGen.handleGenerateSingle,
    onGenerateFilteredSounds: soundGen.handleGenerateFiltered,
    onStopSoundGeneration: soundGen.handleStopGeneration,
    onGlobalDurationChange: soundGen.handleGlobalDurationChange,
    onGlobalStepsChange: soundGen.handleGlobalStepsChange,
    onGlobalNegativePromptChange: soundGen.setGlobalNegativePrompt,
    onApplyDenoisingChange: soundGen.setApplyDenoising,
    onTrimSilenceChange: soundGen.setTrimSilence,
    onApplyNoiseReductionChange: soundGen.setApplyNoiseReduction,
    onAudioModelChange: soundGen.setAudioModel,
    onLlmModelChange: soundGen.setLlmModel,
    onReprocessSounds: soundGen.handleReprocessSounds,
    onUploadAudio: soundGen.handleUploadAudio,
    onClearUploadedAudio: soundGen.handleClearUploadedAudio,
    onLibrarySearch: soundGen.handleLibrarySearch,
    onLibrarySoundSelect: soundGen.handleLibrarySoundSelect,
    onCatalogSoundSelect: soundGen.handleCatalogSoundSelect,
    onStartLinkingEntity: handleStartLinkingEntity,
    onCancelLinkingEntity: handleCancelLinkingEntity,
    onFinishLinkingEntity: handleFinishLinkingEntity,
    onSelectLinkedEntity: handleSelectLinkedEntity,
    onClearLinkedEntities: handleClearLinkedEntities,
    isLinkingEntity: isLinkingEntity,
    linkingConfigIndex: linkingConfigIndex,
    onDuplicateConfig: soundGen.handleDuplicateConfig,
    onRegenerateSingle: soundGen.handleRegenerateSingle,
    onDeleteVariant: soundGen.handleDeleteVariant,
    // Analysis props
    analysisConfigs: analysis.analysisConfigs,
    stepAdvanceTrigger: stepAdvanceTrigger,
    isAnalyzing: analysis.isAnalyzing,
    analysisResult: analysis.analysisResults,
    hasGlobalModelLoaded: globalSpeckleData !== null,
    onAddAnalysisConfig: handleAddAnalysisConfig,
    onRemoveAnalysisConfig: analysis.handleRemoveConfig,
    onUpdateAnalysisConfig: analysis.handleUpdateConfig,
    onAnalyze: analysis.handleAnalyze,
    onStop: analysis.handleStopAnalysis,
    onTogglePromptSelection: analysis.handleTogglePromptSelection,
    onSendToSoundGeneration: handleSendAnalysisToGeneration,
    onAudioExtract: handleAudioExtract,
    // Advanced settings props
    normalizeImpulseResponses: auralizationConfig.normalize,
    showAxesHelper: showAxesHelper,
    onNormalizeImpulseResponsesChange: handleToggleNormalize,
    onShowAxesHelperChange: setShowAxesHelper,
    showLabelSprites: showLabelSprites,
    onShowLabelSpritesChange: setShowLabelSprites,
    showHoveringHighlight: showHoveringHighlight,
    onShowHoveringHighlightChange: setShowHoveringHighlight,
    showSoundSpheres: showSoundSpheres,
    onShowSoundSpheresChange: setShowSoundSpheres,
    showPlayingHighlight: showPlayingHighlight,
    onShowPlayingHighlightChange: setShowPlayingHighlight,
    showSceneListeners: showSceneListeners,
    onShowSceneListenersChange: setShowSceneListeners,
    showGroundGrid: showGroundGrid,
    onShowGroundGridChange: setShowGroundGrid,
    groundGridSpacing: groundGridSpacing,
    onGroundGridSpacingChange: setGroundGridSpacing,
    groundGridColor: groundGridColor,
    onGroundGridColorChange: setGroundGridColor,
    onResetAdvancedSettings: handleResetAdvancedSettings,
    listenerOrientation: listenerOrientation,
    onListenerOrientationChange: setListenerOrientation,
  };

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-background">
      {/* Home stage → model import prompt */}
      <ImportSandboxModal
        open={pendingModelSwitch !== null}
        modelName={
          pendingModelSwitch?.speckleData.display_name ||
          pendingModelSwitch?.speckleData.model_id ||
          'this model'
        }
        summary={{
          sounds: pendingModelSwitch?.home.configs.length ?? 0,
          listeners: pendingModelSwitch?.home.receivers.length ?? 0,
          gridListeners: pendingModelSwitch?.home.gridListeners.length ?? 0,
        }}
        busy={isApplyingModelSwitch}
        activeProjectName={homeProject?.name}
        onImport={() => { void handleImportDecision('import'); }}
        onSaveAndOpen={(name) => { void handleImportDecision('save', name); }}
        onStartFresh={() => { void handleImportDecision('fresh'); }}
        onCancel={() => { void handleImportDecision('cancel'); }}
      />

      {/* Save / reload the Home sandbox as a named Homepage project */}
      <HomeProjectModal
        open={showHomeProjectModal}
        onClose={() => setShowHomeProjectModal(false)}
        onSave={(name) => { void handleSaveHomeProject(name); }}
        onLoad={handleOpenHomeProject}
        busy={isSavingHomeProject}
      />

      {/* Model pill → copy sound scenes into another model of this workspace */}
      <SendScenesModal
        open={showSendScenesModal}
        sourceModelId={globalSpeckleData?.model_id ?? homeProject?.modelId ?? null}
        sourceIsHome={!globalSpeckleData && !!homeProject}
        flushSave={flushSoundscapeSave}
        onClose={() => setShowSendScenesModal(false)}
        onOpenSpeckleModel={(speckleData) => { void handleOpenSpeckleModel(speckleData); }}
        onOpenHomeProject={handleOpenHomeProject}
      />

      {/* Joined a model invite while already having a saved soundscape for it */}
      <WorkspaceJoinDialog
        open={workspaceJoinChoice !== null}
        workspaceName={workspaceJoinChoice?.sharedName}
        modelName={
          globalSpeckleData?.display_name ||
          workspaceJoinChoice?.modelId
        }
        onOpenShared={() => {
          // Session is already bound to the shared workspace after join.
          window.location.reload();
        }}
        onOpenMine={() => {
          const own = workspaceJoinChoice?.ownWorkspaceId;
          if (own) {
            void useWorkspaceStore.getState().switchTo(own);
          } else {
            window.location.reload();
          }
        }}
      />

      {/* Main 3D Scene - Fixed at screen center, full size, lowest z-index */}
      <main className="absolute inset-0">
        {/* A render error in the scene shows a recovery panel instead of blanking the
            app; "Reload 3D view" re-mounts the scene and re-creates the viewer. */}
          <ErrorBoundary
            onError={reportSceneRenderError}
            fallback={(_error, reset) => (
              <ViewerRecoveryPanel
                title={VIEWER_RECOVERY.RENDER_ERROR_TITLE}
                message={VIEWER_RECOVERY.RENDER_ERROR_MESSAGE}
                onReload={() => {
                  useModelVersionStore.getState().reloadViewer();
                  reset();
                }}
              />
            )}
          >
          <SpeckleScene
            speckleData={globalSpeckleData}
            onViewerLoaded={handleSpeckleViewerLoaded}
            isBootstrappingModel={isBootstrappingModel || projectFromUrl.isOpening}
            hasNewModelVersion={modelVersion.hasUpdate}
            onSwitchToLatest={handleSwitchToLatestVersion}
            onUploadNewVersion={handleUploadNewVersion}
            onSendScenes={() => setShowSendScenesModal(true)}
            onStartLinkingEntity={handleStartLinkingEntity}
            onRevealSoundInScene={handleRevealSoundInScene}
            // Audio system props
            audioOrchestrator={audioOrchestrator.orchestrator}
            audioContext={audioOrchestrator.audioContext}
            audioRenderingMode={audioRenderingMode}
            selectedIRId={selectedIRId}
            auralizationConfig={auralizationConfig}
            // Soundscape data (filtered to active parent when Sounds step is active)
            soundscapeData={unifiedSoundscapeData}
            scaleForSounds={fileUpload.scaleForSounds}
            // Receivers
            receivers={receivers.receivers}
            selectedReceiverId={receivers.selectedReceiverId}
            onUpdateReceiverPosition={receivers.updateReceiverPosition}
            onReceiverSelected={receivers.selectReceiver}
            onReceiverModeChange={handleReceiverModeChange}
            goToReceiverId={goToReceiverId}
            goToPosition={goToPosition}
            goToPositionReceiverId={goToPositionReceiverId}
            gridListenerPoints={visibleGridListenerPoints}
            gridListenerPointIds={visibleGridListenerPointIds}
            expandedGridListenerId={activeGridListenerId}
            listenerOrientation={listenerOrientation}
            // Sound sphere position update (for simulation sync when dragging)
            onUpdateSoundPosition={(soundId, position) => {
              if (soundId.startsWith('pending_')) {
                const idx = parseInt(soundId.slice('pending_'.length), 10);
                if (!isNaN(idx)) soundGen.handleUpdateConfig(idx, 'position', position);
              } else {
                soundGen.updateSoundPosition(soundId, position);
              }
            }}
            // Explicit "reveal sound" (scene right-click menu)
            onSelectSoundCard={handleSelectSoundCard}
            // Entity linking (sound-to-Speckle-object linking)
            isLinkingEntity={isLinkingEntity}
            linkingConfigIndex={linkingConfigIndex}
            // Callback when Speckle viewer computes model bounds (for sound sphere placement)
            onBoundsComputed={setSpeckleBounds}
            // Sidebar states for control button and timeline positioning
            isLeftSidebarExpanded={sidebarsShown && isLeftSidebarExpanded}
            isRightSidebarExpanded={sidebarsShown && isRightSidebarExpanded}
            leftSidebarContentWidth={leftSidebarContentWidth}
            rightSidebarWidth={rightSidebarWidth}
            // IR hover line (source-receiver pair)
            hoveredIRSourceReceiver={hoveredIRSourceReceiver}
            // Simulation-time positions (source of truth for IR hover line and mismatch coloring)
            activeSimulationPositions={activeSimulationPositions}
            // Model file upload (for empty state in scene)
            modelFile={globalModelFile}
            onModelFileChange={handleRightSidebarModelUpload}
            isUploadingModel={isUploadingGlobalModel}
            // Load existing Speckle model (for empty state model browser)
            onSpeckleModelSelect={handleOpenSpeckleModel}
            // Soundscape persistence
            // Model or an open Homepage project → save in place (resolveSaveTarget);
            // fresh Home stage → name a new Homepage project.
            onSaveSoundscape={
              globalSpeckleData || homeProject
                ? () => { void handleSaveSoundscape(); }
                : () => setShowHomeProjectModal(true)
            }
            isSavingSoundscape={isSavingSoundscape}
            // Shared workspace viewer: pull the owner's latest save on demand
            onLoadLatestSoundscape={() => { void handleLoadLatestSoundscape(); }}
            isLoadingLatestSoundscape={isLoadingLatest}
            // FPS mode programmatic exit
            exitFPSTrigger={exitFPSTrigger}
            // Receiver mesh double-click → expand listener card + enter FPS mode
            onReceiverDoubleClicked={handleReceiverDoubleClickedInScene}
            // Listener / grid point single-click → expand its card
            onListenerClicked={requestListenerCardExpand}
            // FPS exit via Escape → power the listener off
            onFPSExited={exitGoToListenerMode}
            onResetView={isShareView ? handleShareResetView : undefined}
            className="w-full h-full"
          />
          </ErrorBoundary>
        {/* Left side (overlays the scene) — expert wizard sidebar, or Simple-mode scene bubbles */}
        {uiMode === 'expert' ? (
          <Sidebar {...sidebarProps} />
        ) : (
          <SimpleSoundscapes sidebarProps={sidebarProps} />
        )}
        {/* Home new-scene panel — stays open across a Simple ↔ Expert switch */}
        {!isShareView && <HomeSceneComposer />}
        {/* Share view: first-load mini tutorial (turn a scene on → play → switch simulations / listeners) */}
        {isShareView && <ShareTutorial activeListenerId={shareActiveListenerId} />}

      {/* Advanced Settings floating panel */}
      <AdvancedSettingsPanel
        isVisible={showAdvancedSettings}
        onClose={() => setShowAdvancedSettings(false)}
        globalSteps={soundGen.globalSteps}
        globalNegativePrompt={soundGen.globalNegativePrompt}
        applyDenoising={soundGen.applyDenoising}
        trimSilence={soundGen.trimSilence}
        applyNoiseReduction={soundGen.applyNoiseReduction}
        normalizeImpulseResponses={auralizationConfig.normalize}
        audioModel={soundGen.audioModel}
        llmModel={soundGen.llmModel}
        onGlobalStepsChange={soundGen.handleGlobalStepsChange}
        onGlobalNegativePromptChange={soundGen.setGlobalNegativePrompt}
        onApplyDenoisingChange={soundGen.setApplyDenoising}
        onTrimSilenceChange={soundGen.setTrimSilence}
        onApplyNoiseReductionChange={soundGen.setApplyNoiseReduction}
        onNormalizeImpulseResponsesChange={handleToggleNormalize}
        onAudioModelChange={soundGen.setAudioModel}
        onLlmModelChange={soundGen.setLlmModel}
        onResetToDefaults={handleResetAdvancedSettings}
        showAxesHelper={showAxesHelper}
        onShowAxesHelperChange={setShowAxesHelper}
        showLabelSprites={showLabelSprites}
        onShowLabelSpritesChange={setShowLabelSprites}
        showHoveringHighlight={showHoveringHighlight}
        onShowHoveringHighlightChange={setShowHoveringHighlight}
        showSoundSpheres={showSoundSpheres}
        onShowSoundSpheresChange={setShowSoundSpheres}
        showPlayingHighlight={showPlayingHighlight}
        onShowPlayingHighlightChange={setShowPlayingHighlight}
        showSceneListeners={showSceneListeners}
        onShowSceneListenersChange={setShowSceneListeners}
        showGroundGrid={showGroundGrid}
        onShowGroundGridChange={setShowGroundGrid}
        groundGridSpacing={groundGridSpacing}
        onGroundGridSpacingChange={setGroundGridSpacing}
        groundGridColor={groundGridColor}
        onGroundGridColorChange={setGroundGridColor}
        listenerOrientation={listenerOrientation}
        onListenerOrientationChange={setListenerOrientation}
        onDeleteHistory={handleDeleteHistory}
      />

      <SoundEditorWindow />

      {/* Right Sidebar - Acoustics + Listeners */}
      <RightSidebar
        uiMode={uiMode}
        onWidthChange={setRightSidebarWidth}
        // IR Library props
        onSelectIRFromLibrary={handleSelectIRFromLibrary}
        onClearIR={handleClearIR}
        selectedIRId={selectedIRId}
        auralizationConfig={auralizationConfig}
        // Receiver props
        receivers={receivers.receivers}
        onAddReceiver={handleAddReceiver}
        onDeleteReceiver={receivers.removeReceiver}
        onUpdateReceiverName={receivers.updateReceiverName}
        onUpdateReceiverPosition={receivers.updateReceiverPosition}
        onGoToReceiver={handleGoToReceiver}
        onToggleReceiverHiddenForSimulation={receivers.toggleReceiverHiddenForSimulation}
        onExitFPS={exitGoToListenerMode}
        isFPSModeActive={isFPSModeActive}
        forcedActiveGroupId={activeIRGroupId}
        poweredListenerId={poweredListenerId}
        listenerExpandRequest={listenerExpandRequest}
        // Grid listener props
        gridListeners={gridListeners.gridListeners}
        onAddGridListener={() => gridListeners.addGridListener()}
        onDeleteGridListener={gridListeners.removeGridListener}
        onComputeBounds={computeBoundsForObjectIds}
        activeGridListenerId={activeGridListenerId}
        onToggleGridListenerPower={handleToggleGridListenerPower}
        // Audio Orchestrator props
        audioRenderingMode={audioRenderingMode}
        onAudioRenderingModeChange={handleAudioRenderingModeChange}
        // Material assignment props
        modelType={modelType}
        modelEntities={fileUpload.modelEntities}
        geometryData={fileUpload.geometryData}
        selectedGeometry={selectedGeometry}
        onSelectGeometry={handleSelectGeometry}
        onHoverGeometry={handleHoverGeometry}
        onAssignMaterial={handleAssignMaterial}
        modelFile={fileUpload.modelFile}
        speckleData={globalSpeckleData}
        soundscapeData={soundGen.soundscapeData}
        onIRImported={handleIRImported}
        irRefreshTrigger={irRefreshTrigger}
        // Acoustics simulation state
        simulationConfigs={acousticsSimulation.simulationConfigs}
        activeSimulationIndex={acousticsSimulation.activeSimulationIndex}
        onAddSimulationConfig={handleAddSimulationConfig}
        onRemoveSimulationConfig={handleRemoveSimulationConfig}
        onUpdateSimulationConfig={acousticsSimulation.handleUpdateConfig}
        onSetActiveSimulation={acousticsSimulation.handleSetActiveSimulation}
        onUpdateSimulationName={acousticsSimulation.handleUpdateSimulationName}
        onIRHover={handleIRHover}
        fpsExitTrigger={fpsExitCount}
        onIRGainChange={handleIRGainChange}
        onIRNormalizeChange={handleIRNormalizeChange}
      />
      </main>
    </div>
  );
}

export default function Home() {
  // Track the CSS-pixel viewport once at the app root (outside Suspense, before
  // child mount effects that read fluid panel sizes). Updates utils/scale.ts and
  // the --ui-vw / --ui-vh / --ui-dvh CSS vars for the whole UI.
  useViewportScale();

  // Zustand persist rehydration — must run OUTSIDE Suspense so it fires
  // BEFORE child mount effects (Sidebar, Timeline, Explorer on mount read
  // the store and expect rehydration to have completed).
  useEffect(() => {
    (useUIStore as any).persist?.rehydrate?.();
    (useCardFlowStore as any).persist?.rehydrate?.();
    (useAudioControlsStore as any).persist?.rehydrate?.();
    (useRightSidebarStore as any).persist?.rehydrate?.();
    // Rehydrating persisted state is not an edit.
    clearUndoHistory();
    // Rehydration restores the persisted open/closed state of the floating
    // panels. Collapse them again AFTER rehydrate so a page load or refresh
    // always starts with Settings, Object Explorer, and the DAW timeline
    // reduced — regardless of what was persisted.
    collapseFloatingPanels();
    // The share view is always the Simple (scene bubbles) player.
    if (useShareViewStore.getState().isShareView) useUIStore.getState().setUIMode('simple');
  }, []);

  // Per-user Advanced Settings preferences — fetch + apply after local
  // persist rehydration, then keep synced. Declared after the rehydrate effect
  // so it runs after (server values overlay localStorage defaults).
  useUserPreferencesSync();

  return (
    <>
      <ErrorToast />
      <Suspense fallback={null}>
        <HomeContent />
      </Suspense>
      <CustomMaterialDialogsHost />
      <DirectivityDialogsHost />
    </>
  );
}
