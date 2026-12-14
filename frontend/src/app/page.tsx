"use client";

/** Main client page that orchestrates the Speckle scene, sidebars, soundscape load and autosave, and job recovery. */

import { isEngineSimulation, type AcousticSimulationMode as SimulationCardMode } from '@/types/acoustics';
import { getSandboxResonanceBoundsFromScene } from '@/lib/three/placeholder-room-manager';
import { useEffect, useState, useCallback, useRef, useMemo, Suspense } from "react";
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
import { buildEntityFromObjectId } from "@/lib/three/speckle-entity-utils";
import {
  useAudioControlsStore,
  useFileUploadStore,
  useSoundscapeStore,
  useAnalysisStore,
  useSpeckleStore,
  useReceiversStore,
  useAcousticsSimulationStore,
  useSEDStore,
  useRightSidebarStore,
  useShareViewStore,
  useUIStore,
  useGridListenersStore,
  useErrorsStore,
  useCardFlowStore,
  useWorkspaceStore,
  notifyError,
  runWithoutUndo,
  clearUndoHistory,
  useModelVersionStore,
  useModelStore,
  selectHasProject,
  hasOpenModel,
  useHasOpenModel,
} from "@/store";
import { useSpeckleEngineStore } from "@/store/speckleEngineStore";
import { syncExpertNavigation } from "@/store/sceneWorkflowStore";
import * as THREE from "three";
import { useAudioNormalization } from "@/hooks/useAudioNormalization";
import { useUserPreferencesSync } from "@/hooks/useUserPreferencesSync";
import { clearChosenModels } from "@/lib/user-preferences-sync";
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
import { useJobRecovery } from "@/hooks/useJobRecovery";
import { useApplySavedObjectVisibility } from "@/hooks/useApplySavedObjectVisibility";
import { useProjectSession } from "@/hooks/useProjectSession";
import { useSceneSave } from "@/hooks/useSceneSave";
import { reconcileEntityLinks } from "@/lib/model/reconcile-entity-links";
import { buildScenePayload } from "@/lib/project/scene-payload";
import { clearScene, restoreScene } from "@/lib/project/scene-restore";
import { isFreshHomeUrl } from "@/utils/homeStage";
import { useListenerOrientationAutosave } from "@/hooks/useListenerOrientationAutosave";
import { useStudyLogging } from "@/hooks/useStudyLogging";
import { apiService } from "@/services/api";
import { API_BASE_URL, DEFAULT_BACKGROUND_DURATION_SECONDS, DEFAULT_DBFS, DEFAULT_NUM_SOUNDS, RECEIVER_CONFIG, SPIRAL_PLACEMENT, DEFAULT_LISTENER_ORIENTATION, TTS_DEFAULT_LANGUAGE, SHARE_VIEW, VIEWER_RECOVERY , LOCAL_PROJECT } from "@/utils/constants";
import { parseAuthoredSeconds } from "@/lib/audio/utils/timeline-utils";
import { isCardInActiveScene } from "@/lib/audio/utils/mute-solo";
import { getCameraFrontSpiralPosition } from "@/lib/three/spiral-placement";
import type { SoundGenerationConfig } from "@/types";
import type { ProjectInfo } from "@/types";
import type { SharedSoundscapeData } from "@/types/share";
import { useShareLinkActivation } from "@/hooks/useShareLinkActivation";
import type { ListenerExpandRequest } from "@/types/receiver";
import { gridPointOf, parseGridPointId } from "@/utils/gridListenerPoints";
import { arrowDirection, listenerInDirection, type ListenerArrow, type PlacedListener } from "@/utils/listenerNavigation";

const LISTENER_ARROWS: ReadonlySet<string> = new Set<ListenerArrow>(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
import { isPendingActiveGridPoint } from "@/utils/gridPointAudio";
import { deselectActiveScene } from "@/utils/sceneSelection";
import type { AcousticSimulationMode, ActiveIRSimulation, ResonanceRoomSpec, SourceReceiverIRMapping } from "@/types/audio";
import { AudioAnalysisConfig } from "@/types/analysis";
import { CARD_TYPE_LABELS } from "@/types/card";
import type { SelectedGeometry, AcousticMaterial } from "@/types/materials";
import type { AudioRenderingMode } from "@/components/audio/AudioRenderingModeSelector";
import { getStoredJobs } from "@/lib/job-tracker";
import { ImportSandboxModal } from "@/components/scene/ImportSandboxModal";
import { SendScenesModal } from "@/components/scene/SendScenesModal";
import { ProjectNameForm } from "@/components/scene/ProjectNameForm";
import { ProjectsModal } from "@/components/scene/ProjectsModal";
import { SaveConflictDialog } from "@/components/scene/SaveConflictDialog";
import { ModalShell } from "@/components/ui/ModalShell";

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

/** Point the viewer at the Speckle model a shared scene was made on (until step S2.8). */
function applySavedSpeckleModel(data: SharedSoundscapeData, setModelName: (name: string) => void) {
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
  const bootstrappedRef = useRef(false);

  // True once the mount bootstrap has restored (or ruled out) the saved soundscape.
  // Job recovery waits for it: a result merged before the restore would be
  // overwritten by it, and recovered jobs map onto the restored cards.
  const [domainRestored, setDomainRestored] = useState(false);

  // 2. Job recovery — resume in-flight jobs that survived a page refresh / window
  //    close, and reattach jobs another member of a shared workspace is running
  const { hasInflightJobs, recoveryResolved, recoveredSomething } = useJobRecovery({ domainReady: domainRestored });

  // 3. Saving the open project's scene, and opening projects.
  // Set when a restored schedule must not be baked again (see the orchestrate effect below).
  const suppressOrchestrateBakeRef = useRef(false);
  const { state: { hasConflict }, saver, methods: { flushBeforeLeaving } } = useSceneSave();
  const handleSceneReplaced = useCallback((project: ProjectInfo) => {
    // Opening a project always starts with the floating panels reduced.
    collapseFloatingPanels();
    const ui = useUIStore.getState();
    if (project.model_revision === null) ui.setIsInSoundsStep(true);
    // Sync the mounted Sidebar to the restored usage parent, then collapse.
    setStepAdvanceTrigger((t) => t + 1);
    ui.setLeftSidebarExpandCommand(false);
  }, []);
  const { state: projectState, methods: projects } = useProjectSession({
    saver, flushBeforeLeaving, suppressOrchestrateBakeRef, onSceneReplaced: handleSceneReplaced,
  });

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
    clearScene();
    useCardFlowStore.getState().reset();
    useUIStore.getState().setActiveSoundParentIndex(null);
  };

  useEffect(() => {
    if (bootstrappedRef.current) return;
    // Only read the URL on the client — window is not available during SSR
    if (typeof window === 'undefined') return;
    bootstrappedRef.current = true;
    // Public share view: anonymous, read-only — only /api/public + Speckle.
    const shareId = useShareViewStore.getState().shareId;
    if (shareId) {
      collapseFloatingPanels();
      setIsBootstrappingModel(true);
      clearScene();
      apiService.loadSharedSoundscape(shareId).then((res) => {
        const data = res.soundscape_data;
        useShareViewStore.getState().setLinks(res.share_config?.links ?? []);
        applySavedSpeckleModel(data, setModelFileName);
        restoreScene(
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

    // A project, or Home: a stage that starts empty on every load.
    if (isFreshHomeUrl()) {
      resetHomeLayout();
      startEmptyHomeStage();
      setDomainRestored(true);
      return;
    }
    collapseFloatingPanels();
    void projects.openFromUrl().then((isOpen) => {
      if (isOpen) {
        setDomainRestored(true); // without the project, its jobs have no cards to come back to
      } else {
        resetHomeLayout();
        startEmptyHomeStage();
      }
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The user's own workspace still scopes generated files and jobs (steps S3.2); projects are never shared.
  useEffect(() => {
    if (useShareViewStore.getState().isShareView) return;
    void useWorkspaceStore.getState().init({ preferOwn: true });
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

  // Id of the object an entity is linked to. Objects keep their id over all versions of a model.
  const resolveEntityObjectId = useCallback(
    (ent: { nodeId?: string; id?: string } | null | undefined): string | null => ent?.nodeId || ent?.id || null,
    [],
  );

  // A (new) version of the model is on screen: sounds follow the objects they are linked to, and are released
  // from those that are gone. Reconciling links with the geometry is not a user edit.
  useEffect(() => {
    if (worldTreeReady) runWithoutUndo(() => reconcileEntityLinks(viewerRef.current?.getWorldTree()));
  }, [worldTreeReady, worldTreeVersion, viewerRef]);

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
    globalSpeckleData,
    isSavingSoundscape,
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

  // True while the share view fetches its scene: a loading state instead of the empty room. Set after mount only,
  // never from `window.location` during render (hydration mismatch).
  const [isBootstrappingModel, setIsBootstrappingModel] = useState(false);
  const hasProject = useModelStore(selectHasProject);
  const hasModel = useHasOpenModel();

  // Autosave is the rule for a project: switching it off holds until the next one is opened. It is never
  // switched off for Home, because the value is synced back as the user's preference.
  useEffect(() => {
    if (hasProject) useUIStore.getState().setEnableAutoSave(true);
  }, [hasProject]);

  // Name of a new project for the Home stage (the bar's Save button).
  const [isNamingProject, setIsNamingProject] = useState(false);
  const [showSendScenesModal, setShowSendScenesModal] = useState(false);
  const showProjects = useUIStore((st) => st.showLoadModelPanel);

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
    const { modelFile } = fileUpload;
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
  }, [fileUpload.modelFile, setModelFileName]);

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

  const handleAddAnalysisConfig = useCallback((type: import('@/types/card').CardType) => {
    analysis.handleAddConfig(type);
  }, [analysis]);

  // Handler: Add acoustics simulation config. On the Home stage (no model) a new
  // ShoeBox room is fitted to the pending/generated sounds instead of the fixed
  // placeholder room (which is the fallback when there are no sounds).
  const handleAddSimulationConfig = useCallback((mode: SimulationCardMode) => {
    const resonanceBounds = mode === 'resonance' && !hasOpenModel()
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
  // Saving and leaving
  // ============================================================================
  const handleSave = useCallback(() => {
    if (useModelStore.getState().project) void saver.save();
    else setIsNamingProject(true);
  }, [saver]);

  // "Send scenes" and the server work from the saved scene: make it match the screen first.
  const flushForSending = useCallback(async () => ((await saver.flush()) ? saver.saveRevision() : null), [saver]);

  const handleLoadSavedVersion = useCallback(() => {
    saver.close();
    window.location.reload();
  }, [saver]);

  const handleDeleteProject = useCallback(async () => {
    const project = useModelStore.getState().project;
    if (!project) return;
    try {
      await apiService.deleteProject(project.project_id);
      projects.leaveDeletedProject();
    } catch (error) {
      handleApiError(error, LOCAL_PROJECT.DELETE_FAILED);
    }
  }, [projects, handleApiError]);

  // Research-study interaction logging — inert unless the backend enables it.
  // Snapshots reuse exactly what autosave persists.
  useStudyLogging({
    orchestrator: audioOrchestrator.orchestrator,
    buildSnapshot: () => {
      const payload = buildScenePayload();
      return {
        data: payload.soundscape_data,
        analysis_ids: payload.analysis_ids ?? null,
        scenario_ids: payload.scenario_ids ?? null,
      };
    },
    listener: { fpsActive: isFPSModeActive, activeListenerId: activeIRGroupId },
    activeGridListenerId,
  });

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
    hasGlobalModelLoaded: hasModel,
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
      <ImportSandboxModal
        open={projectState.pendingOpen !== null}
        projectName={projectState.pendingOpen?.project.name ?? ''}
        summary={{
          sounds: projectState.pendingOpen?.home.configs.length ?? 0,
          listeners: projectState.pendingOpen?.home.receivers.length ?? 0,
          gridListeners: projectState.pendingOpen?.home.gridListeners.length ?? 0,
        }}
        busy={projectState.isBusy}
        onImport={() => { void projects.resolveHomeWork({ kind: 'import' }); }}
        onSaveAndOpen={(name) => { void projects.resolveHomeWork({ kind: 'save', name }); }}
        onStartFresh={() => { void projects.resolveHomeWork({ kind: 'discard' }); }}
        onCancel={() => { void projects.resolveHomeWork({ kind: 'cancel' }); }}
      />

      {showProjects && !isShareView && (
        <ProjectsModal
          onClose={() => useUIStore.getState().setShowLoadModelPanel(false)}
          onUploadModel={(file) => { void projects.uploadModel(file); }}
          onCreateEmpty={(name) => { void projects.createEmptyProject(name); }}
          onOpenProject={(project) => { void projects.openProject(project); }}
          onOpenProjectDeleted={projects.leaveDeletedProject}
        />
      )}

      {isNamingProject && (
        <ModalShell title="Save as a project" onClose={() => setIsNamingProject(false)}>
          <ProjectNameForm
            initialName={LOCAL_PROJECT.DEFAULT_NAME}
            confirmLabel="Save"
            busy={projectState.isBusy}
            onSubmit={(name) => { void projects.saveHomeAsProject(name).then(() => setIsNamingProject(false)); }}
          />
        </ModalShell>
      )}

      {hasConflict && (
        <SaveConflictDialog
          isSaving={isSavingSoundscape}
          onLoadSaved={handleLoadSavedVersion}
          onOverwrite={() => { void saver.overwrite(); }}
        />
      )}

      <SendScenesModal
        open={showSendScenesModal}
        flushSave={flushForSending}
        onClose={() => setShowSendScenesModal(false)}
        onOpenProject={(project) => { void projects.openProject(project); }}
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
                  useModelStore.getState().reloadViewer();
                  reset();
                }}
              />
            )}
          >
          <SpeckleScene
            speckleData={globalSpeckleData}
            onViewerLoaded={handleSpeckleViewerLoaded}
            isBootstrappingModel={isBootstrappingModel || projectState.isOpening}
            onUploadNewVersion={(file) => { void projects.uploadModel(file); }}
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
            onModelFileChange={(file) => { void projects.uploadModel(file); }}
            // Into the open project, or, on Home, into a new one
            onSaveSoundscape={handleSave}
            isSavingSoundscape={isSavingSoundscape}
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
        onDeleteProject={handleDeleteProject}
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
