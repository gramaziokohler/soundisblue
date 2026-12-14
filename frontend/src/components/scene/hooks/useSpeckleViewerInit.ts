'use client';

/** Hook that creates the Speckle viewer, loads the model with progress and builds the audio coordinator and managers. */

import { useState, useEffect, useRef } from 'react';
import * as THREE from 'three';
import {
  Viewer,
  DefaultViewerParams,
  SpeckleLoader,
  UrlHelper,
  CameraController,
  NearPlaneCalculation,
  SelectionExtension,
  FilteringExtension,
  StencilOutlineType,
} from '@speckle/viewer';
import { SpeckleAudioCoordinator } from '@/lib/three/speckle-audio-coordinator';
import { ResonanceRoomBoxes } from '@/lib/three/ResonanceRoomBoxes';
import { AreaDrawingManager } from '@/lib/three/area-drawing-manager';
import { HoverOutline } from '@/lib/three/speckle-hover-outline';
import { installShareViewPickingGuard } from '@/lib/three/speckle-share-view-picking';
import { PlaybackSchedulerService } from '@/lib/audio/playback-scheduler-service';
import { notifyError, useSpeckleStore, useModelVersionStore, findModelVersion } from '@/store';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
import { isShareViewActive } from '@/store/shareViewStore';
import { apiService } from '@/services/api';
import { CAMERA_CONFIG, LOCAL_PROJECT, SPECKLE_PINNED_VERSION_URL, SPECKLE_VIEWER_RETRY } from '@/utils/constants';
import { getCssColorHex } from '@/utils/utils';
import { isLoadableVersion, withModelVersion } from '@/utils/speckleLatestVersion';
import { phaseProgress, trackSpeckleLoader } from '@/lib/speckle/model-load-progress';
import { publishFirstRevision } from '@/lib/model/apply-model-revision';
import { followModelRevisions } from '@/lib/model/follow-model-revisions';
import type { ModelLoadProgress } from '@/types';
import type { AudioOrchestrator } from '@/lib/audio/AudioOrchestrator';

interface ViewerInitProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
  modelUrl: string | undefined;
  /** Open project whose model comes from our own store; it takes precedence over `modelUrl`. */
  localProjectId: string | null;
  speckleData?: { auth_token?: string; [key: string]: any };
  audioOrchestrator: AudioOrchestrator | null;
  audioContext: AudioContext | null;
  scaleForSounds: number;
  onViewerLoaded?: (viewer: Viewer) => void;
  refreshKey: number;
  /** True while `?model_id=` bootstrap is fetching — do not init the sandbox viewer. */
  isBootstrappingModel?: boolean;
  /** Ref managed by SpeckleScene, updated by useSpeckleDarkMode. Read by hover patch. */
  isDarkModeRef: React.MutableRefObject<boolean>;
  /** Ref managed by SpeckleScene, synced from viewMode. Read by hover patch. */
  isAcousticModeRef: React.MutableRefObject<boolean>;
  /** Ref managed by SpeckleScene, synced from showHoveringHighlight. Read by hover patch. */
  showHoveringHighlightRef: React.MutableRefObject<boolean>;
}

interface ViewerInitResult {
  isViewerReady: boolean;
  isLoading: boolean;
  /** Phased progress while a model is opening; null when idle. */
  loadProgress: ModelLoadProgress | null;
  error: string | null;
  worldTree: any;
}

export function useSpeckleViewerInit({
  containerRef,
  modelUrl,
  localProjectId,
  speckleData,
  audioOrchestrator,
  audioContext,
  scaleForSounds,
  onViewerLoaded,
  refreshKey,
  isBootstrappingModel = false,
  isDarkModeRef,
  isAcousticModeRef,
  showHoveringHighlightRef,
}: ViewerInitProps): ViewerInitResult {
  // Actions only — read via getState() (stable references) so this hook never
  // subscribes SpeckleScene to the stores. A whole-store read here re-rendered the
  // scene on every engine-store write, i.e. every camera-orbit frame.
  const { setViewer: setStoreViewer, setViewMode, incrementWorldTreeVersion } = useSpeckleStore.getState();
  const {
    setViewer,
    setCoordinator,
    setSelectionExtension,
    setFilteringExtension,
    setResonanceRoomBoxes,
    setCameraController,
    setAreaDrawingManager,
    setPlaybackScheduler,
    setLoadedModelVersionId,
    setLoadedModelVersionCreatedAt,
  } = useSpeckleEngineStore.getState();

  const [isViewerReady, setIsViewerReady] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [loadProgress, setLoadProgress] = useState<ModelLoadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [worldTree, setWorldTree] = useState<any>(null);

  // Guards the one-time direct URL read in the init effect below (see comment there).
  const didUrlBootstrapCheckRef = useRef(false);

  const hasModel = Boolean(localProjectId || modelUrl);
  // Only matters while there is no model yet: once there is one, the end of
  // the bootstrap must not re-run the init effect (that would tear down and
  // re-create the viewer that is already loading the model).
  const waitForBootstrap = !hasModel && isBootstrappingModel;

  // ============================================================================
  // Effect - Initialize Speckle Viewer
  // ============================================================================
  useEffect(() => {
    if (!containerRef.current) return;
    // Wait for URL bootstrap before creating a sandbox viewer, so `?model_id=`
    // refresh does not flash the placeholder room.
    if (waitForBootstrap) return;

    // `isBootstrappingModel` is set by the PARENT's mount effect, which runs
    // AFTER this child effect — so on the first run it is still `false`. Read the
    // URL directly (client-only) to detect a `?model_id=` / `?home=` / `?project=` bootstrap and
    // avoid creating a throwaway sandbox viewer before the parent's effect runs.
    // Only on the first run: later runs trust `isBootstrappingModel`, so a failed
    // bootstrap still falls back to the sandbox viewer.
    if (!didUrlBootstrapCheckRef.current) {
      didUrlBootstrapCheckRef.current = true;
      if (!hasModel && typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        // The share page always loads a model (its id is not in the URL).
        if (params.get('model_id') || params.get('home') || params.get(LOCAL_PROJECT.QUERY_PARAM) || isShareViewActive()) return;
      }
    }

    // Set by this run's cleanup. An async init must stop at its next await once
    // a newer run owns the container, or it would publish a disposed viewer /
    // coordinator into the stores (two viewers racing over one canvas).
    let cancelled = false;
    let stopFollowingModel: (() => void) | null = null;

    const initViewer = async () => {
      if (hasModel) {
        setIsLoading(true);
        setLoadProgress(phaseProgress('preparing'));
      }
      setError(null);
      setIsViewerReady(false);

      // Dispose existing viewer if URL changed
      const existingViewer = useSpeckleEngineStore.getState().viewer;
      if (existingViewer) {
        existingViewer.dispose();
        setViewer(null);
        await new Promise(resolve => setTimeout(resolve, 100));
        if (cancelled) return;
      }

      // Dispose existing coordinator
      const existingCoordinator = useSpeckleEngineStore.getState().coordinator;
      if (existingCoordinator) {
        existingCoordinator.dispose();
        setCoordinator(null);
      }

      // Dispose existing area drawing manager
      const existingADM = useSpeckleEngineStore.getState().areaDrawingManager;
      if (existingADM) {
        existingADM.dispose();
        setAreaDrawingManager(null);
      }

      // Clear container
      while (containerRef.current!.firstChild) {
        containerRef.current!.removeChild(containerRef.current!.firstChild);
      }

      try {
        // Configure viewer params
        const params = DefaultViewerParams;
        params.showStats = false;
        params.verbose = false;

        // Create and initialize viewer
        const viewer = new Viewer(containerRef.current!, params);
        setViewer(viewer);
        console.log('[useSpeckleViewerInit] Viewer created');
        await viewer.init();
        // The cleanup disposed this viewer (it was the store's) — stop here.
        if (cancelled) return;

        // Add extensions
        const cameraController = viewer.createExtension(CameraController);
        cameraController.options = { nearPlaneCalculation: NearPlaneCalculation.EMPIRIC };
        // Assigned on the instance so the controller's own per-frame `this.updateCameraPlanes()`
        // calls go through the clamp too.
        const updateCameraPlanes = cameraController.updateCameraPlanes.bind(cameraController);
        cameraController.updateCameraPlanes = (targetVolume, offsetScale) => {
          updateCameraPlanes(targetVolume, offsetScale);
          const camera = viewer.getRenderer().renderingCamera;
          if (camera && camera.near > CAMERA_CONFIG.SPECKLE_MAX_NEAR_PLANE) {
            camera.near = CAMERA_CONFIG.SPECKLE_MAX_NEAR_PLANE;
            camera.updateProjectionMatrix();
          }
        };
        const selectionExtension = viewer.createExtension(SelectionExtension);
        const filteringExtension = viewer.createExtension(FilteringExtension);

        // Configure selection extension with hover effect
        selectionExtension.options = {
          selectionMaterialData: {
            id: THREE.MathUtils.generateUUID(),
            color: getCssColorHex('--color-primary'),
            emissive: 0x000000,
            opacity: 1,
            roughness: 1,
            metalness: 0,
            vertexColors: false,
            lineWeight: 1,
            stencilOutlines: StencilOutlineType.OVERLAY,
            pointSize: 4,
          },
          hoverMaterialData: {
            id: THREE.MathUtils.generateUUID(),
            color: 0xffffff,
            emissive: 0x000000,
            opacity: 1,
            roughness: 1,
            metalness: 0,
            vertexColors: false,
            lineWeight: 2,
            stencilOutlines: StencilOutlineType.OVERLAY,
            pointSize: 4,
          },
        };

        // Patch applyHover to skip hover on hidden/non-isolated objects
        let lastIntersections: any[] = [];
        const rendererIntersections = viewer.getRenderer().intersections;
        const origIntersect = rendererIntersections.intersect.bind(rendererIntersections);
        rendererIntersections.intersect = function (
          scene: any, camera: any, point: any, layers?: any, firstOnly?: boolean, clippingVolume?: any
        ) {
          const results = origIntersect(scene, camera, point, layers, firstOnly, clippingVolume);
          lastIntersections = results || [];
          return results;
        };

        const isFilteredOut = (rvId: string) => {
          const state = filteringExtension.filteringState;
          if (!rvId) return false;
          const isHidden = state?.hiddenObjects?.includes(rvId);
          const isExcludedByIsolation = (state?.isolatedObjects?.length ?? 0) > 0
            && !state?.isolatedObjects?.includes(rvId);
          return isHidden || isExcludedByIsolation;
        };

        // Hover draws a border overlay only — Speckle's own hover swaps the object's
        // material, which escapes the viewport render styles (speckle-hover-outline.ts).
        const hoverOutline = new HoverOutline(viewer.getRenderer());

        const applyOutlineHover = (rv: any) => {
          // Selected objects already carry the selection outline.
          const isSelected = !!rv && !!(selectionExtension as any).selectionRvs?.[rv.guid];
          hoverOutline.show(isSelected ? null : rv);
          viewer.requestRender();
        };

        (selectionExtension as any).applyHover = function (renderView: any) {
          // Disable hover in dark mode, acoustic mode, the share view, or when toggled off
          if (isDarkModeRef.current || isAcousticModeRef.current || !showHoveringHighlightRef.current || isShareViewActive()) {
            applyOutlineHover(null);
            return;
          }
          if (renderView && isFilteredOut(renderView.renderData?.id)) {
            const renderer = viewer.getRenderer();
            let fallback: any = null;
            for (let i = 0; i < lastIntersections.length; i++) {
              const pair = renderer.renderViewFromIntersection(lastIntersections[i]);
              if (!pair) continue;
              const rv = pair[0];
              if (rv && !isFilteredOut(rv.renderData?.id)) {
                fallback = rv;
                break;
              }
            }
            applyOutlineHover(fallback);
            return;
          }
          applyOutlineHover(renderView);
        };

        // Share view: no auto-select / double-click zoom on model objects.
        installShareViewPickingGuard(viewer, selectionExtension);

        // Store extensions
        setCameraController(cameraController);
        setSelectionExtension(selectionExtension);
        setFilteringExtension(filteringExtension);

        // Set object pick filter
        const speckleRenderer = viewer.getRenderer();
        const defaultPickFilter = (speckleRenderer as any).objectPickConfiguration?.pickedObjectsFilter;
        (speckleRenderer as any).objectPickConfiguration = {
          pickedObjectsFilter: ([renderView, material]: [any, any]) => {
            if (defaultPickFilter && !defaultPickFilter([renderView, material])) {
              return false;
            }
            const objectId: string | undefined = renderView?.renderData?.id;
            if (!objectId) return true;
            return !isFilteredOut(objectId);
          },
        };

        console.log('[useSpeckleViewerInit] Extensions created');

        /** `publishModel` runs once the viewer is registered and before the tree version changes. */
        const completeAudioStack = (loadedWorldTree: boolean, publishModel?: () => void) => {
          if (cancelled) return;
          console.log('[useSpeckleViewerInit] Viewer ready, initializing SpeckleAudioCoordinator...');

          const coordinator = new SpeckleAudioCoordinator(
            viewer,
            cameraController!,
            selectionExtension!,
            audioOrchestrator,
            audioContext
          );
          coordinator.initialize(scaleForSounds);
          setCoordinator(coordinator);

          const renderer = viewer.getRenderer();
          const scene = renderer.scene;
          if (scene) {
            const resonanceRoomBoxes = new ResonanceRoomBoxes(scene);
            setResonanceRoomBoxes(resonanceRoomBoxes);
          } else {
            console.error('[useSpeckleViewerInit] Failed to get scene from renderer!');
          }

          const playbackScheduler = new PlaybackSchedulerService(audioOrchestrator, audioContext);
          setPlaybackScheduler(playbackScheduler);

          setIsLoading(false);
          setLoadProgress(null);
          setIsViewerReady(true);
          setViewMode('default');
          setStoreViewer(viewer);
          publishModel?.();

          if (loadedWorldTree) {
            const tree = viewer.getWorldTree();
            if (tree) {
              console.log('[useSpeckleViewerInit] World tree loaded');
              setWorldTree(tree);
              incrementWorldTreeVersion();
            }
          }

          if (onViewerLoaded) {
            console.log('[useSpeckleViewerInit] Calling onViewerLoaded callback');
            onViewerLoaded(viewer);
          }

          console.log('[useSpeckleViewerInit] ✅ Initialization complete');
        };

        // A project of our own model store: loads the pending revision, then every later one in place.
        if (localProjectId) {
          stopFollowingModel = followModelRevisions(viewer, localProjectId, {
            onFirstLoadProgress: (progress) => {
              setIsLoading(true);
              setLoadProgress(progress);
            },
            onFirstLoad: (manifest) => {
              cameraController.setCameraView([], false);
              completeAudioStack(true, () => publishFirstRevision(manifest));
            },
            onError: (message) => {
              setIsLoading(false);
              setLoadProgress(null);
              notifyError(message, 'error');
            },
          });
          return;
        }

        // Sandbox path: never call UrlHelper / SpeckleLoader / GraphQL.
        if (!modelUrl) {
          completeAudioStack(false);
          return;
        }

        // A pinned older version (`models/<id>@<versionId>`, chosen in the model
        // menu) is already a loadable legacy version — `ensure-ready` only heals
        // the LATEST version, so skip it and record the pinned version as loaded.
        // URL the viewer actually loads. Following the latest, it is pinned to the
        // exact version `ensure-ready` resolved, so the recorded loaded version is
        // always the rendered one (an unpinned URL could resolve to a newer, still
        // materializing bundle and leave the "new version" badge stuck on).
        let loadUrl = modelUrl;
        const pinnedVersionId = modelUrl.match(SPECKLE_PINNED_VERSION_URL)?.[1] ?? null;
        if (pinnedVersionId) {
          const pinned = findModelVersion(useModelVersionStore.getState().versions, pinnedVersionId);
          setLoadedModelVersionId(pinnedVersionId);
          setLoadedModelVersionCreatedAt(pinned?.created_at ?? null);
        } else if (speckleData?.model_id && !isShareViewActive()) {
          // Make sure the model's latest version is viewer-safe (bundle uploads are
          // materialized, pre-fix legacy copies are re-materialized) before loading.
          // (The share view cannot call it — the owner's autosave already did.)
          let resolved: { version_id?: string | null; object_id?: string | null; created_at?: string | null } | null = null;
          try {
            resolved = await apiService.ensureSpeckleModelReady(speckleData.model_id);
          } catch (prepErr) {
            console.warn('[useSpeckleViewerInit] ensure-ready failed, probing the latest version:', prepErr);
            // Non-blocking fallback: use the latest version only if it is already loadable.
            resolved = await apiService.prepareModelLatestVersion(speckleData.model_id).catch(() => null);
          }
          if (cancelled) return;
          if (isLoadableVersion(resolved) && resolved?.version_id) {
            loadUrl = withModelVersion(modelUrl, resolved.version_id);
            // Record the version actually loaded so the version watcher can detect
            // a newer commit on the model. `created_at` distinguishes a genuine new
            // publish from a re-materialized copy that merely has a different id.
            setLoadedModelVersionId(resolved.version_id);
            setLoadedModelVersionCreatedAt(resolved.created_at || null);
          } else {
            // Unknown which version the URL resolves to — never record a stale id
            // (it would keep the "new version" badge on with nothing to switch to).
            console.warn('[useSpeckleViewerInit] latest version not loadable yet, loading the model URL as-is');
            setLoadedModelVersionId(null);
            setLoadedModelVersionCreatedAt(null);
          }
        } else {
          setLoadedModelVersionId(null);
          setLoadedModelVersionCreatedAt(null);
        }

        // Load Speckle model with retry logic
        let lastError: Error | null = null;

        for (let attempt = 0; attempt < SPECKLE_VIEWER_RETRY.MAX_ATTEMPTS; attempt++) {
          try {
            setLoadProgress(phaseProgress('connecting', 0, { attempt: attempt + 1 }));
            const originalError = console.error;
            console.error = () => {};

            let urls: string[] = [];
            try {
              urls = await UrlHelper.getResourceUrls(loadUrl, speckleData?.auth_token);
            } finally {
              console.error = originalError;
            }

            if (urls.length === 0) {
              throw new Error('Model still processing on server');
            }

            for (const [partIndex, url] of urls.entries()) {
              if (cancelled) return;
              const loader = new SpeckleLoader(viewer.getWorldTree(), url, speckleData?.auth_token);
              trackSpeckleLoader(loader, partIndex, urls.length, (progress) => {
                if (!cancelled) setLoadProgress(progress);
              });
              await viewer.loadObject(loader, true);
            }

            completeAudioStack(true);
            return;
          } catch (err) {
            if (cancelled) return;
            lastError = err as Error;
            if (attempt < SPECKLE_VIEWER_RETRY.MAX_ATTEMPTS - 1) {
              await new Promise(resolve => setTimeout(resolve, SPECKLE_VIEWER_RETRY.RETRY_DELAY_MS));
              if (cancelled) return;
            }
          }
        }

        // All retries failed
        setIsLoading(false);
        setLoadProgress(null);
        setError(`Failed to load model after ${SPECKLE_VIEWER_RETRY.MAX_ATTEMPTS} attempts: ${lastError?.message ?? 'unknown error'}`);
      } catch (err) {
        if (cancelled) return;
        console.error('[useSpeckleViewerInit] Initialization error:', err);
        setIsLoading(false);
        setLoadProgress(null);
        setError(`Failed to initialize viewer: ${(err as Error).message}`);
      }
    };

    initViewer();

    return () => {
      // Cleanup
      cancelled = true;
      stopFollowingModel?.();
      const { areaDrawingManager, coordinator, viewer: v, playbackScheduler, resonanceRoomBoxes } =
        useSpeckleEngineStore.getState();
      if (resonanceRoomBoxes) {
        resonanceRoomBoxes.dispose();
        setResonanceRoomBoxes(null);
      }

      if (areaDrawingManager) {
        areaDrawingManager.dispose();
        setAreaDrawingManager(null);
      }
      if (coordinator) {
        coordinator.dispose();
        setCoordinator(null);
      }
      if (v) {
        v.dispose();
        setViewer(null);
      }
      if (playbackScheduler) {
        // Dispose so the scheduler unsubscribes from the orchestrator's
        // graph-changed event; otherwise the orphaned transport keeps receiving it.
        playbackScheduler.dispose();
        setPlaybackScheduler(null);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelUrl, localProjectId, onViewerLoaded, refreshKey, waitForBootstrap]);

  // ============================================================================
  // Effect - Initialize Area Drawing Manager (after viewer is ready)
  // ============================================================================
  useEffect(() => {
    const { viewer: v, coordinator: c } = useSpeckleEngineStore.getState();
    if (!isViewerReady || !v || !c) return;

    const adapter = c.getAdapter();
    if (!adapter) return;

    const manager = new AreaDrawingManager(
      v,
      adapter.getScene(),
      adapter.getCustomObjectsGroup()
    );
    setAreaDrawingManager(manager);

    return () => {
      manager.dispose();
      setAreaDrawingManager(null);
    };
  }, [isViewerReady, setAreaDrawingManager]);

  return { isViewerReady, isLoading, loadProgress, error, worldTree };
}
