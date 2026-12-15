/** Coordinator that composes and wires the Speckle viewer adapters with the sound, receiver and audio managers. */

import * as THREE from 'three';
import type { Viewer, CameraController, SelectionExtension } from '@speckle/viewer';
import { FilteringExtension } from '@speckle/viewer';
import { SpeckleSceneAdapter } from './speckle-scene-adapter';
import { SpeckleCameraController } from './speckle-camera-controller';
import { SpeckleEventBridge, type CustomPickType } from './speckle-event-bridge';
import { SpeckleDragHandler } from './speckle-drag-handler';
import { SoundSphereManager } from './sound-sphere-manager';
import type { EntitySurfaceInfo } from './sound-sphere-manager';
import { ReceiverManager } from './receiver-manager';
import { GridReceiverManager } from './grid-receiver-manager';
import type { AudioOrchestrator } from '@/lib/audio/AudioOrchestrator';
import type { SoundEvent, ReceiverData } from '@/types';
import type { AuralizationConfig, SourceReceiverIRMapping, AcousticSimulationMode } from '@/types/audio';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
import { gridPointOf } from '@/utils/gridListenerPoints';
// import type { BoundingBoxBounds } from './BoundingBoxManager'; // Bounding-box placement removed

/**
 * SpeckleAudioCoordinator
 *
 * Orchestrates all audio components in Speckle mode (replaces SceneCoordinator role).
 *
 * Responsibilities:
 * - Component composition and initialization
 * - Event callback wiring between components
 * - Audio manager lifecycle (sound spheres, receivers)
 * - First-person mode coordination
 * - Animation loop management
 * - Resource cleanup
 *
 * Architecture:
 * - Creates and owns all Speckle audio integration services
 * - Provides unified interface for SpeckleScene component
 * - Ensures proper initialization order and cleanup
 */
export class SpeckleAudioCoordinator {
  // Speckle viewer and extensions
  private viewer: Viewer;
  private cameraController: CameraController;
  private selectionExtension: SelectionExtension;

  // Audio context
  private audioOrchestrator: AudioOrchestrator | null;
  private audioContext: AudioContext | null;
  private listener: THREE.AudioListener;

  // Phase 1: Core Adapter Components
  private adapter: SpeckleSceneAdapter | null = null;
  private speckleCameraController: SpeckleCameraController | null = null;

  // Phase 2: Interaction Layer Components
  private eventBridge: SpeckleEventBridge | null = null;
  private dragHandler: SpeckleDragHandler | null = null;

  // Phase 3: Audio Manager Components
  private soundSphereManager: SoundSphereManager | null = null;
  private receiverManager: ReceiverManager | null = null;
  private gridReceiverManager: GridReceiverManager | null = null;

  private isInitialized: boolean = false;

  // Simulation-based acoustics state (mirrors AudioOrchestrator)
  private simulationMode: AcousticSimulationMode = 'none';
  private sourceReceiverIRMapping: SourceReceiverIRMapping | null = null;
  private activeReceiverId: string | null = null;

  // Headphones mesh hidden while viewing through that listener in FPS mode
  private fpsHiddenReceiverId: string | null = null;
  private fpsHiddenGridInstance: number | null = null;

  // Callback when receiver is activated (for parent component integration)
  private onReceiverActivatedCallback: ((receiverId: string) => void) | null = null;

  // Callback when receiver position is updated via drag (for React state sync)
  private onReceiverPositionUpdatedCallback: ((receiverId: string, position: [number, number, number]) => void) | null = null;

  // Callback when sound sphere position is updated via drag (for React state sync)
  private onSoundPositionUpdatedCallback: ((soundId: string, position: [number, number, number]) => void) | null = null;

  // Callback when custom object (sound/receiver) is deselected (clicking empty space)
  private onCustomObjectDeselectedCallback: (() => void) | null = null;

  // External callback when a receiver mesh is double-clicked (for FPS mode + card expansion)
  private externalOnReceiverDoubleClickedCallback: ((receiverId: string) => void) | null = null;

  // External callback when a grid listener point is double-clicked
  private externalOnGridListenerDoubleClickedCallback: ((pointId: string) => void) | null = null;

  constructor(
    viewer: Viewer,
    cameraController: CameraController,
    selectionExtension: SelectionExtension,
    audioOrchestrator: AudioOrchestrator | null,
    audioContext: AudioContext | null
  ) {
    this.viewer = viewer;
    this.cameraController = cameraController;
    this.selectionExtension = selectionExtension;
    this.audioOrchestrator = audioOrchestrator;
    this.audioContext = audioContext;

    // Create audio listener
    this.listener = new THREE.AudioListener();

  }

  public initialize(scaleForSounds: number = 1.0): void {
    if (this.isInitialized) return;

    this.adapter = new SpeckleSceneAdapter(this.viewer, this.audioOrchestrator);
    this.speckleCameraController = new SpeckleCameraController(this.viewer, this.cameraController);

    const scene = this.adapter.getScene();
    const customObjectsGroup = this.adapter.getCustomObjectsGroup();

    this.soundSphereManager = new SoundSphereManager(
      scene,
      this.listener,
      this.audioOrchestrator,
      this.audioContext,
      customObjectsGroup
    );

    this.receiverManager = new ReceiverManager(scene, scaleForSounds, customObjectsGroup);
    this.gridReceiverManager = new GridReceiverManager(scene, scaleForSounds, customObjectsGroup);
    this.eventBridge = new SpeckleEventBridge(this.viewer, this.adapter, this.selectionExtension, this.cameraController);

    // Wire FilteringExtension for mode-agnostic hidden-object-aware selection
    try {
      const filteringExt = this.viewer.getExtension(FilteringExtension);
      if (filteringExt) {
        this.eventBridge.setFilteringExtension(filteringExt);
      }
    } catch { /* FilteringExtension may not be created yet — non-critical */ }

    this.dragHandler = new SpeckleDragHandler(this.viewer, this.adapter, this.cameraController);
    this.eventBridge.setDragHandler(this.dragHandler);
    this.setupEventCallbacks();
    this.adapter.setOnFrameCallback(() => this.updateScreenSpaceScale());
    this.adapter.startAnimationLoop();
    this.isInitialized = true;
  }

  private setupEventCallbacks(): void {
    if (!this.eventBridge || !this.dragHandler || !this.soundSphereManager || !this.receiverManager) {
      return;
    }

    this.eventBridge.setupEventListeners();

    // Objects arrive already resolved to their drag targets (large-object labels
    // → their invisible marker group), so the surface gumball attaches there.
    this.eventBridge.setOnCustomSelectionChanged((objects: THREE.Object3D[]) => {
      // (Share view: the drag handler highlights only — no transform gizmo.)
      this.dragHandler?.selectObjects(objects);
    });

    this.eventBridge.setOnSelectionCleared(() => {
      if (this.dragHandler) {
        this.dragHandler.deselectObjects();
      }
      if (this.onCustomObjectDeselectedCallback) {
        this.onCustomObjectDeselectedCallback();
      }
    });

    // Zoom camera to any custom object on double-click, but skip receivers
    // (receiver double-click should enter FPS mode instead of zooming).
    this.eventBridge.setOnCustomObjectDoubleClicked((position: THREE.Vector3, type: 'sound' | 'receiver') => {
      if (type !== 'receiver') {
        this.zoomToPosition(position);
      }
    });

    this.eventBridge.setOnReceiverDoubleClicked((receiverId: string) => {
      // Update active receiver for simulation-based IR switching
      this.updateActiveReceiver(receiverId);

      // Enable FPS mode SYNCHRONOUSLY, right here in the event handler, so that
      // cameraController.enabled = false is set BEFORE Speckle's own dblclick
      // processing (which may fire asynchronously via pointer/animation events and
      // re-enable controls). The goToReceiverId useEffect in SpeckleScene will also
      // call enableFirstPersonMode, but the guard in SpeckleCameraController prevents
      // it from overwriting the saved camera state on that second call.
      if (this.receiverManager && this.speckleCameraController) {
        const mesh = this.receiverManager.getReceiverMeshes().find(
          (m) => m.userData.receiverId === receiverId
        );
        if (mesh) {
          // Fixed default orientation: always face +Y axis
          const target = new THREE.Vector3(mesh.position.x, mesh.position.y + 1, mesh.position.z);
          this.enableFirstPersonMode(mesh.position.clone(), target, receiverId);
        }
      }

      // Notify parent (SpeckleScene) so it can expand the listener card + sync React state
      this.externalOnReceiverDoubleClickedCallback?.(receiverId);
    });

    this.eventBridge.setOnGridListenerDoubleClicked((instanceId: number) => {
      const positions = this.gridReceiverManager?.getPositions() || [];
      if (!positions[instanceId]) return;

      const pointId = this.resolveGridPointId(instanceId);
      if (!pointId) return;

      const pos = positions[instanceId];

      // Load IRs for this grid point
      this.updateActiveReceiver(pointId);

      // Enable FPS mode synchronously (same pattern as regular receiver double-click)
      const receiverPosition = new THREE.Vector3(...pos);
      // Fixed default orientation: always face +Y axis
      const target = new THREE.Vector3(receiverPosition.x, receiverPosition.y + 1, receiverPosition.z);
      this.enableFirstPersonMode(receiverPosition, target);

      // Notify parent so React state (isFPSModeActive, IR group highlight) gets updated
      this.externalOnGridListenerDoubleClickedCallback?.(pointId);
    });

    this.dragHandler.setOnDrag((objects: THREE.Object3D[]) => {
      // Surface markers move their invisible group + label live so the sound
      // visibly follows the gumball. The store commit happens on drag end.
      for (const object of objects) {
        if (object.userData.customObjectType !== 'sound') continue;
        if (!object.userData.isSurfaceMarker) continue;
        const promptIdx = parseInt(
          String(object.userData.promptKey).replace('prompt_', ''),
          10,
        );
        const pos: [number, number, number] = [
          object.position.x,
          object.position.y,
          object.position.z,
        ];
        if (!Number.isNaN(promptIdx)) {
          this.soundSphereManager!.updateMarkerPosition(promptIdx, pos);
        }
        const soundId = object.userData.soundEvent?.id || object.userData.positionKey;
        if (soundId) {
          this.soundSphereManager!.setEntityDarkModeLightPosition(soundId, pos);
        }
      }
    });

    this.dragHandler.setOnDragEnd((objects: THREE.Object3D[], _position: THREE.Vector3) => {
      for (const object of objects) {
        const objectType = object.userData.customObjectType;
        if (objectType === 'sound') {
          const promptKey = object.userData.promptKey;

          // Surface marker (large linked object): move the marker + its light,
          // not a sphere.
          if (object.userData.isSurfaceMarker) {
            const promptIdx = parseInt(String(promptKey).replace('prompt_', ''), 10);
            const pos: [number, number, number] = [object.position.x, object.position.y, object.position.z];
            if (!Number.isNaN(promptIdx)) {
              this.soundSphereManager!.updateMarkerPosition(promptIdx, pos);
            }
            const soundId = object.userData.soundEvent?.id || object.userData.positionKey;
            if (soundId) {
              this.soundSphereManager!.setEntityDarkModeLightPosition(soundId, pos);
              if (this.onSoundPositionUpdatedCallback) {
                this.onSoundPositionUpdatedCallback(soundId, pos);
              }
            }
            continue;
          }

          // Update internal position map + orchestrator source position.
          this.soundSphereManager!.updateSpherePosition(promptKey, object.position);

          // Also sync to React state so simulations (pyroomacoustics) use updated positions.
          // This is safe because SoundSphereManager.updateSoundSpheres has an early-return
          // that skips teardown when the same sound IDs are present (no audio interruption).
          const soundId = object.userData.soundEvent?.id || object.userData.positionKey;
          if (soundId && this.onSoundPositionUpdatedCallback) {
            const pos: [number, number, number] = [object.position.x, object.position.y, object.position.z];
            this.onSoundPositionUpdatedCallback(soundId, pos);
          }
        } else if (objectType === 'receiver') {
          // Update receiver position in both internal map and React state
          const receiverId = object.userData.receiverId;
          if (receiverId) {
            const pos: [number, number, number] = [object.position.x, object.position.y, object.position.z];

            // Update internal position map (for persistence across re-renders)
            if (this.receiverManager) {
              this.receiverManager.updateReceiverPosition(receiverId, pos);
            }

            // Update React state via callback
            if (this.onReceiverPositionUpdatedCallback) {
              this.onReceiverPositionUpdatedCallback(receiverId, pos);
            }
          }
        }
      }
    });

    // Never re-enable Speckle's camera controls on drag end while FPS mode is
    // active — the FPS camera writes directly and a re-enabled controller
    // would overwrite it, throwing the view off the locked listener position.
    this.dragHandler.setOnCameraLocked(() => this.speckleCameraController?.isFirstPersonMode() ?? false);
  }

  public setAudioOrchestrator(orchestrator: AudioOrchestrator | null): void {
    this.audioOrchestrator = orchestrator;

    if (this.adapter) {
      this.adapter.setAudioOrchestrator(orchestrator);
    }

    if (this.soundSphereManager) {
      this.soundSphereManager.setAudioOrchestrator(orchestrator);
      if (orchestrator) {
        this.soundSphereManager.reregisterAllSources();
      }
    }
  }

  public updateSoundSpheres(
    soundscapeData: SoundEvent[] | null,
    selectedVariants: { [key: number]: number },
    auralizationConfig: AuralizationConfig,
    // bounds?: BoundingBoxBounds | null, // Bounding-box placement removed — camera-based only
    cameraFrontPosition?: THREE.Vector3 | null,
    entitySurfaceInfo?: EntitySurfaceInfo
  ): void {
    if (!this.soundSphereManager) return;

    const newlyPlacedPositions = this.soundSphereManager.updateSoundSpheres(
      soundscapeData,
      selectedVariants,
      auralizationConfig,
      // bounds, // Bounding-box placement removed
      cameraFrontPosition,
      entitySurfaceInfo
    );

    // Sync newly placed positions (from spiral placement) back to React state
    // so the serializer saves the correct position instead of [0,0,0].
    if (newlyPlacedPositions.size > 0 && this.onSoundPositionUpdatedCallback) {
      for (const [soundId, pos] of newlyPlacedPositions) {
        this.onSoundPositionUpdatedCallback(soundId, pos);
      }
    }

    try {
      this.viewer.requestRender();
      requestAnimationFrame(() => {
        this.viewer.requestRender();
      });
      setTimeout(() => {
        this.viewer.requestRender();
      }, 50);
      // Longer delays for when spheres are created right after model load —
      // the Speckle viewer may still be settling its rendering pipeline.
      setTimeout(() => {
        this.viewer.requestRender();
      }, 500);
      setTimeout(() => {
        this.viewer.requestRender();
      }, 1500);
    } catch (error) {
      // Silently handle render request errors
    }
  }

  public updateReceivers(receivers: ReceiverData[]): void {
    if (!this.receiverManager) return;

    // Placement strategy is now camera-based (handled by caller before addReceiver).
    // setBoundingBox / spiral placement removed.
    this.receiverManager.updateReceivers(receivers);

    try {
      this.viewer.requestRender();
      requestAnimationFrame(() => {
        this.viewer.requestRender();
      });
      setTimeout(() => {
        this.viewer.requestRender();
      }, 50);
    } catch (error) {
      // Silently handle render request errors
    }
  }

  public updateScale(scaleForSounds: number): void {
    if (this.receiverManager) {
      this.receiverManager.updateScale(scaleForSounds);
    }
  }

  /**
   * Set source-receiver IR mapping for simulation-based acoustics
   * Enables per-source IR assignment based on active receiver
   * @param mapping - Source-receiver IR mapping
   * @param simulationMode - Type of simulation (pyroomacoustics, pffdtd)
   * @param initialReceiverId - Initial receiver to activate (optional)
   */
  public async setSourceReceiverIRMapping(
    mapping: SourceReceiverIRMapping,
    simulationMode: AcousticSimulationMode,
    initialReceiverId?: string
  ): Promise<void> {
    this.sourceReceiverIRMapping = mapping;
    this.simulationMode = simulationMode;
    this.activeReceiverId = initialReceiverId || null;

    console.log('[SpeckleAudioCoordinator] IR mapping set:', { simulationMode, activeReceiverId: this.activeReceiverId });

    // Forward to AudioOrchestrator
    if (this.audioOrchestrator) {
      await this.audioOrchestrator.setSourceReceiverIRMapping(mapping, simulationMode, initialReceiverId);
    }
  }

  /**
   * Update active receiver (called when receiver selection changes)
   * Loads corresponding IRs for all sources based on the new receiver
   * @param receiverId - ID of the receiver to activate
   */
  /**
   * Hear a grid point from the orbit view (a single click; first-person entry does the same): switch the
   * convolution IRs to it. `pending`: its IRs are still being rendered on demand, so the ones heard now
   * keep playing until they arrive (AudioOrchestrator.markListenerPending).
   */
  public async hearGridPoint(pointId: string, pending: boolean): Promise<void> {
    if (pending) this.audioOrchestrator?.markListenerPending(pointId);
    await this.updateActiveReceiver(pointId);
  }

  /** Outline the selected grid point in blue (null clears it). */
  public setSelectedGridPoint(pointId: string | null): void {
    this.gridReceiverManager?.setSelectedPointId(pointId);
    this.viewer.requestRender();
  }

  public async updateActiveReceiver(receiverId: string): Promise<void> {
    this.activeReceiverId = receiverId;

    if (this.audioOrchestrator) {
      await this.audioOrchestrator.updateActiveReceiver(receiverId);
    }

    // Notify callback (for parent component integration)
    if (this.onReceiverActivatedCallback) {
      this.onReceiverActivatedCallback(receiverId);
    }
  }

  /**
   * Hot-swap source-receiver IR mapping without stopping playback.
   * Used when switching between completed simulations while audio is playing.
   */
  public async hotSwapSourceReceiverIRMapping(
    mapping: SourceReceiverIRMapping,
    simulationMode: AcousticSimulationMode,
    activeReceiverId?: string
  ): Promise<void> {
    this.sourceReceiverIRMapping = mapping;
    this.simulationMode = simulationMode;
    this.activeReceiverId = activeReceiverId || this.activeReceiverId;

    console.log('[SpeckleAudioCoordinator] Hot-swapping IR mapping (no stop):', { simulationMode });

    if (this.audioOrchestrator) {
      await this.audioOrchestrator.hotSwapSourceReceiverIRMapping(mapping, simulationMode, activeReceiverId);
    }
  }

  /**
   * Clear source-receiver IR mapping (exit simulation mode)
   */
  public clearSourceReceiverIRMapping(): void {
    this.sourceReceiverIRMapping = null;
    this.simulationMode = 'none';
    this.activeReceiverId = null;

    // Forward to AudioOrchestrator
    if (this.audioOrchestrator) {
      this.audioOrchestrator.clearSourceReceiverIRMapping();
    }

    console.log('[SpeckleAudioCoordinator] Source-receiver IR mapping cleared');
  }

  /**
   * Get current active receiver ID
   */
  public getActiveReceiverId(): string | null {
    return this.activeReceiverId;
  }

  /**
   * Get current simulation mode
   */
  public getSimulationMode(): AcousticSimulationMode {
    return this.simulationMode;
  }

  /**
   * Check if simulation-based acoustics is active
   */
  public hasSourceReceiverIRMapping(): boolean {
    return this.sourceReceiverIRMapping !== null && this.simulationMode !== 'none';
  }

  /**
   * Set callback for when a receiver is activated (first-person mode entered)
   * This allows parent components to react to receiver selection
   */
  public setOnReceiverActivated(callback: (receiverId: string) => void): void {
    this.onReceiverActivatedCallback = callback;
  }

  /**
   * Set callback for when a receiver mesh is double-clicked in the scene.
   * Parent can use this to expand the listener card and enter FPS mode.
   */
  public setOnReceiverDoubleClicked(callback: (receiverId: string) => void): void {
    this.externalOnReceiverDoubleClickedCallback = callback;
  }

  public setOnGridListenerDoubleClicked(callback: (pointId: string) => void): void {
    this.externalOnGridListenerDoubleClickedCallback = callback;
  }

  /** Single click on a grid listener point (debounced against double-click) → its point id. */
  public setOnGridListenerClicked(callback: (pointId: string) => void): void {
    if (!this.eventBridge) return;
    this.eventBridge.setOnGridListenerSingleClicked((instanceId: number) => {
      const pointId = this.resolveGridPointId(instanceId);
      if (pointId) callback(pointId);
    });
  }

  /** Grid point id (`${gridId}-${index}`) for an instanced-mesh hit. */
  private resolveGridPointId(instanceId: number): string | null {
    // Prefer explicit point ID (when multiple grids are visible); fall back to legacy format
    const explicit = this.gridReceiverManager?.getPointId(instanceId);
    if (explicit) return explicit;
    const gid = this.gridReceiverManager?.getGridListenerId();
    return gid ? `${gid}-${instanceId}` : null;
  }

  /**
   * Set callback for when a receiver position is updated via drag
   * This syncs the 3D position back to React state to persist the dragged position
   */
  public setOnReceiverPositionUpdated(callback: (receiverId: string, position: [number, number, number]) => void): void {
    this.onReceiverPositionUpdatedCallback = callback;
  }

  /**
   * Set callback for when a sound sphere position is updated via drag
   * This syncs the 3D position back to React state so simulations use updated positions
   */
  public setOnSoundPositionUpdated(callback: (soundId: string, position: [number, number, number]) => void): void {
    this.onSoundPositionUpdatedCallback = callback;
  }



  /**
   * Zoom the camera to 2 meters from a position.
   * Moves the camera along the current view direction so it ends up
   * exactly `distance` metres away, looking at the target.
   */
  public zoomToPosition(position: THREE.Vector3, distance: number = 2): void {
    const cam = this.viewer.getRenderer().renderingCamera as THREE.PerspectiveCamera;
    // Direction from target to current camera (keeps the same viewing angle)
    const offset = new THREE.Vector3().subVectors(cam.position, position).normalize().multiplyScalar(distance);
    const newCamPos = new THREE.Vector3().addVectors(position, offset);
    // Use Speckle's native controls API (setCameraView only accepts Box3/IDs)
    this.cameraController.controls.fromPositionAndTarget(newCamPos, position);
    this.viewer.requestRender();
  }

  public enableFirstPersonMode(
    position: THREE.Vector3,
    target: THREE.Vector3,
    receiverId?: string | null
  ): void {
    if (!this.speckleCameraController) return;

    // Hide the active listener's headphones mesh while viewing through it.
    this.hideListenerMeshForFPS(receiverId ?? null, position);

    this.speckleCameraController.enableFirstPersonMode(position, target);
    this.eventBridge?.setFirstPersonModeActive(true);
  }

  public disableFirstPersonMode(): void {
    if (!this.speckleCameraController) return;
    this.restoreListenerMeshForFPS();
    this.speckleCameraController.disableFirstPersonMode();
    this.eventBridge?.setFirstPersonModeActive(false);
  }

  /**
   * Hide the headphones mesh of the listener currently being viewed in FPS mode
   * (only that one — other listeners stay visible). Regular receivers are hidden
   * by ID; grid listener points (no receiver ID) are hidden by position.
   */
  private hideListenerMeshForFPS(receiverId: string | null, position: THREE.Vector3): void {
    // Restore any previously hidden mesh (e.g. FPS re-entered on another listener).
    this.restoreListenerMeshForFPS();

    // a grid point enters FPS with its point id as receiver id: hide its instance, not a receiver
    const gridPoint = receiverId ? gridPointOf(receiverId) : null;
    if (receiverId && !gridPoint && this.receiverManager) {
      this.receiverManager.setReceiverVisible(receiverId, false);
      this.fpsHiddenReceiverId = receiverId;
    } else if (gridPoint && receiverId && this.gridReceiverManager) {
      // by id: also hidden when the grid's points are drawn after the FPS entry
      this.gridReceiverManager.setHiddenPointId(receiverId);
    } else if (this.gridReceiverManager) {
      const instance = this.gridReceiverManager.findInstanceAtPosition(position);
      if (instance !== null) {
        this.gridReceiverManager.setInstanceVisible(instance, false);
        this.fpsHiddenGridInstance = instance;
      }
    }
  }

  /** Restore the headphones mesh hidden for FPS mode, if any. */
  private restoreListenerMeshForFPS(): void {
    if (this.fpsHiddenReceiverId && this.receiverManager) {
      this.receiverManager.setReceiverVisible(this.fpsHiddenReceiverId, true);
      this.fpsHiddenReceiverId = null;
    }
    this.gridReceiverManager?.setHiddenPointId(null);
    if (this.fpsHiddenGridInstance !== null && this.gridReceiverManager) {
      this.gridReceiverManager.setInstanceVisible(this.fpsHiddenGridInstance, true);
      this.fpsHiddenGridInstance = null;
    }
  }

  public isFirstPersonMode(): boolean {
    if (!this.speckleCameraController) return false;
    return this.speckleCameraController.isFirstPersonMode();
  }

  public teleportFirstPerson(position: THREE.Vector3): void {
    if (!this.speckleCameraController) return;
    this.speckleCameraController.teleportFirstPerson(position);
  }

  public rotateFirstPersonView(deltaYaw: number, deltaPitch: number, deltaRoll: number = 0): void {
    if (!this.speckleCameraController) return;
    this.speckleCameraController.rotateFirstPersonView(deltaYaw, deltaPitch, deltaRoll);
  }

  /** Set the first-person look direction (radians) — e.g. back to a listener's saved orientation. */
  public setFirstPersonRotation(rotation: { yaw: number; pitch: number; roll: number }): void {
    this.speckleCameraController?.setFirstPersonRotation(rotation);
  }

  /** First-person mode: ease the view toward a world point (e.g. a focused sound source). */
  public faceFirstPersonToward(target: THREE.Vector3, durationMs: number): void {
    this.speckleCameraController?.faceFirstPersonToward(target, durationMs);
  }

  /** Set the first-person zoom (focal length, mm) — e.g. a listener's saved zoom. */
  public setFirstPersonFocalLength(mm: number): void {
    this.speckleCameraController?.setFirstPersonFocalLength(mm);
  }

  /** Adjust the first-person focal length (mm) from a wheel event's deltaY. */
  public adjustFirstPersonFocal(deltaY: number): void {
    if (!this.speckleCameraController) return;
    this.speckleCameraController.adjustFirstPersonFocal(deltaY);
  }

  public setOnSpeckleObjectSelected(callback: (objectIds: string[], intersectionPoint?: THREE.Vector3) => void): void {
    if (!this.eventBridge) return;
    this.eventBridge.setOnSpeckleObjectSelected(callback);
  }

  public setOnSoundSphereClicked(callback: (promptKey: string) => void): void {
    if (!this.eventBridge) return;
    this.eventBridge.setOnSoundSphereClicked(callback);
  }

  /** Share view with model picking blocked: a model object was clicked without selecting it. */
  public setOnBlockedModelClicked(callback: ((objectId: string) => void) | null): void {
    if (!this.eventBridge) return;
    this.eventBridge.setOnBlockedModelClicked(callback);
  }

  public setOnReceiverSingleClicked(callback: (receiverId: string) => void): void {
    if (!this.eventBridge) return;
    this.eventBridge.setOnReceiverSingleClicked(callback);
  }

  /** Detach the gizmo / selection from sound spheres or listeners that were just hidden. */
  public deselectCustomObjectsOfType(type: 'sound' | 'receiver'): void {
    this.eventBridge?.deselectCustomObjectsOfType(type);
  }

  public setOnCustomObjectDeselected(callback: () => void): void {
    this.onCustomObjectDeselectedCallback = callback;
  }

  public getAdapter(): SpeckleSceneAdapter | null {
    return this.adapter;
  }

  public getCameraController(): SpeckleCameraController | null {
    return this.speckleCameraController;
  }

  public getEventBridge(): SpeckleEventBridge | null {
    return this.eventBridge;
  }

  /** Returns true if a custom object is under the given screen position. */
  public hasCustomObjectAt(clientX: number, clientY: number): boolean {
    return this.eventBridge?.hasCustomObjectAt(clientX, clientY) ?? false;
  }

  /** Type of the visible custom object (sound / receiver / grid-receiver) under the screen position, or null. */
  public getVisibleCustomObjectTypeAt(clientX: number, clientY: number): CustomPickType | null {
    return this.eventBridge?.getVisibleCustomObjectTypeAt(clientX, clientY) ?? null;
  }

  /** Returns true if the last pointer gesture was a drag (orbit/pan), regardless of button. */
  public getWasOrbiting(): boolean {
    return this.eventBridge?.getWasOrbiting() ?? false;
  }

  public getDragHandler(): SpeckleDragHandler | null {
    return this.dragHandler;
  }

  public getSoundSphereManager(): SoundSphereManager | null {
    return this.soundSphereManager;
  }

  public getReceiverManager(): ReceiverManager | null {
    return this.receiverManager;
  }

  public getGridReceiverManager(): GridReceiverManager | null {
    return this.gridReceiverManager;
  }

  public updateGridListeners(
    points: [number, number, number][],
    gridListenerId?: string | null,
    pointIds?: string[],
    faint = false,
  ): void {
    this.gridReceiverManager?.updatePoints(points, pointIds);
    this.gridReceiverManager?.setGridListenerId(gridListenerId ?? null);
    this.gridReceiverManager?.setFaint(faint);
    // Wake the Speckle viewer — it only renders on explicit request
    this.viewer.requestRender();
  }

  public getListener(): THREE.AudioListener {
    return this.listener;
  }

  public getViewer(): Viewer {
    return this.viewer;
  }

  public getScene(): THREE.Scene | null {
    return this.adapter ? this.adapter.getScene() : null;
  }

  public getCamera(): THREE.PerspectiveCamera | null {
    return this.adapter ? this.adapter.getCamera() : null;
  }

  public getRenderer(): THREE.WebGLRenderer | null {
    return this.adapter ? this.adapter.getRenderer() : null;
  }

  /**
   * Update screen-space scale for sound spheres and receivers every frame.
   * Called via the adapter's onFrameCallback so objects maintain constant apparent size.
   */
  private updateScreenSpaceScale(): void {
    if (!this.adapter) return;
    const camera = this.adapter.getCamera();
    if (!camera) return;

    this.soundSphereManager?.updateScreenSpaceScale(camera);
    this.receiverManager?.updateScreenSpaceScale(camera);
    this.gridReceiverManager?.updateScreenSpaceScale(camera);

    // Keep bbox gumball arrows / labels a constant apparent size at any zoom.
    useSpeckleEngineStore.getState().resonanceRoomBoxes?.updateScreenSpaceScale(camera);

    // Keep drawn-area + analysis preview labels the same apparent size as
    // sound sphere / receiver labels.
    useSpeckleEngineStore.getState().areaDrawingManager?.updateScreenSpaceScale(camera);

    // Keep the drag gizmo anchored to its selected object when its position
    // changes externally (undo/redo, etc.) — never leave it floating detached.
    this.dragHandler?.syncAnchorToSelection();
  }

  public dispose(): void {
    if (this.adapter) {
      this.adapter.stopAnimationLoop();
    }

    if (this.dragHandler) {
      this.dragHandler.dispose();
      this.dragHandler = null;
    }

    if (this.eventBridge) {
      this.eventBridge.dispose();
      this.eventBridge = null;
    }

    if (this.soundSphereManager) {
      this.soundSphereManager.dispose();
      this.soundSphereManager = null;
    }

    if (this.receiverManager) {
      this.receiverManager.dispose();
      this.receiverManager = null;
    }

    if (this.gridReceiverManager) {
      this.gridReceiverManager.dispose();
      this.gridReceiverManager = null;
    }

    if (this.speckleCameraController) {
      this.speckleCameraController.dispose();
      this.speckleCameraController = null;
    }

    if (this.adapter) {
      this.adapter.dispose();
      this.adapter = null;
    }

    this.isInitialized = false;
  }
}
