/**
 * SpeckleEventBridge
 *
 * Bridges Speckle viewer selection events to application callbacks.
 * Handles custom object selection with gizmo display and receiver double-click for first-person mode.
 */

import * as THREE from 'three';
import type { Viewer, SelectionExtension, SelectionEvent } from '@speckle/viewer';
import { FilteringExtension, CameraController, ObjectLayers, ViewerEvent } from '@speckle/viewer';
import type { SpeckleSceneAdapter } from './speckle-scene-adapter';
import type { SpeckleDragHandler } from './speckle-drag-handler';
import { SurfaceMarkerDirectDrag } from './surface-marker-direct-drag';
import { isOnLabelChip } from './sound-label-sprite';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
import { useAreaDrawingStore, useUIStore } from '@/store';
import { isShareViewActive } from '@/store/shareViewStore';
import { isModelPickingBlocked } from '@/lib/three/speckle-share-view-picking';
import {
  collectSelectableCustomObjects,
  isProjectedRectSelected,
  projectBoxToScreenRect,
  projectObjectToScreenRect,
  resolveCustomDragTarget,
  type ScreenRect,
} from './custom-object-box-select';

/**
 * Snapshot of FilteringExtension state, captured before a click
 * so we can restore it if Speckle's internal handling corrupts it.
 */
interface FilterSnapshot {
  hiddenObjects: string[];
  isolatedObjects: string[];
}

/**
 * THREE's raycaster ignores the `visible` flag (it only checks layers), so an
 * intersection list can contain invisible meshes. Walk the ancestry chain to
 * decide whether an object is actually visible on screen.
 */
function isObjectVisible(object: THREE.Object3D): boolean {
  let current: THREE.Object3D | null = object;
  while (current) {
    if (!current.visible) return false;
    current = current.parent;
  }
  return true;
}

/** Custom (non-Speckle) objects a pointer can land on. */
export type CustomPickType = 'sound' | 'receiver' | 'grid-receiver';

/** What a right-click landed on — drives the viewer context menu. */
export type ContextMenuHit =
  | { kind: 'speckle'; objectIds: string[] }
  | { kind: 'sound' | 'receiver'; object: THREE.Object3D };

export class SpeckleEventBridge {
  private viewer: Viewer;
  private adapter: SpeckleSceneAdapter;
  private selectionExtension: SelectionExtension;
  private cameraController: CameraController;
  private filteringExtension: FilteringExtension | null = null;
  private dragHandler: SpeckleDragHandler | null = null;
  private raycaster: THREE.Raycaster;
  private mouse: THREE.Vector2;
  private onCustomSelectionChanged: ((objects: THREE.Object3D[]) => void) | null = null;
  private onSelectionCleared: (() => void) | null = null;
  private onReceiverDoubleClicked: ((receiverId: string) => void) | null = null;
  private onCustomObjectDoubleClicked: ((position: THREE.Vector3, type: 'sound' | 'receiver') => void) | null = null;
  private onSpeckleObjectSelected: ((objectIds: string[], intersectionPoint?: THREE.Vector3) => void) | null = null;
  private onSoundSphereClicked: ((promptKey: string) => void) | null = null;
  /** Share view, model picking blocked: a model object was clicked (not selected). */
  private onBlockedModelClicked: ((objectId: string) => void) | null = null;
  private onReceiverSingleClicked: ((receiverId: string) => void) | null = null;
  private onGridListenerDoubleClicked: ((instanceId: number) => void) | null = null;
  private onGridListenerSingleClicked: ((instanceId: number) => void) | null = null;
  /** Sound spheres / markers / listeners selected through this bridge (drag targets). */
  private customSelection: THREE.Object3D[] = [];
  private doubleClickDelay: number = 300;
  private singleClickTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSingleClickData: {
    object: THREE.Object3D;
    type: 'sound' | 'receiver' | 'grid-receiver';
    instanceId?: number;
  } | null = null;

  // Saved state for unified selection correction after Speckle processes a click
  private savedFilterSnapshot: FilterSnapshot | null = null;
  private expectedSpeckleHitId: string | null = null;
  /** SelectionExtension ids captured at pointerdown — i.e. BEFORE Speckle's own
   *  pointerup-driven auto-select mutates it. Lets us rebuild an accumulated
   *  shift+click selection ourselves instead of trusting Speckle's internals. */
  private selectionBeforeClick: string[] = [];
  private lastClickWasShift = false;
  private lastClickWasCtrl = false;
  /** Speckle ids selected by the last right-click (context menu). Re-asserted when
   *  Speckle's own right-button ObjectClicked lands after the `contextmenu` event
   *  (macOS / Linux order) and would otherwise clear or replace the selection. */
  private contextMenuSelection: string[] | null = null;

  // Orbit/drag detection to prevent selection while orbiting the camera
  private static readonly DRAG_THRESHOLD_PX = 4;
  private pointerDownPos: { x: number; y: number } | null = null;
  private wasOrbiting = false;

  // Mouse-button remap (right=rotate, middle / shift+right=pan, left-drag=box-select)
  private static readonly DEFAULT_CAMERA_OPTIONS = { enableOrbit: true, enablePan: true };
  private isFirstPersonModeActive = false;

  // Box-select (left-drag) state
  private boxSelectStartPos: { x: number; y: number } | null = null;
  private boxSelectActive = false;
  private boxSelectEl: HTMLDivElement | null = null;
  /** Press-and-drag on a surface marker's dome or label (no gizmo handle needed). */
  private directDrag: SurfaceMarkerDirectDrag;

  constructor(
    viewer: Viewer,
    adapter: SpeckleSceneAdapter,
    selectionExtension: SelectionExtension,
    cameraController: CameraController
  ) {
    this.viewer = viewer;
    this.adapter = adapter;
    this.selectionExtension = selectionExtension;
    this.cameraController = cameraController;
    this.raycaster = new THREE.Raycaster();
    this.mouse = new THREE.Vector2();
    this.directDrag = new SurfaceMarkerDirectDrag(
      viewer.getRenderer().renderer.domElement,
      () => this.dragHandler,
      (marker) => {
        // A drag selects the sound like a click (gizmo, card focus).
        this.setCustomSelection([marker]);
        this.scheduleSingleClick({ object: marker, type: 'sound' });
      },
      SpeckleEventBridge.DRAG_THRESHOLD_PX,
    );

    // SelectionExtension auto-selects on ViewerEvent.ObjectClicked, which Speckle's
    // internal InputEvent emits from raw pointerdown/pointerup timing on the canvas —
    // with NO mouse-button filtering. Its canvas listeners are registered when the
    // Viewer/Renderer is constructed, before ours, so we can't intercept via
    // stopPropagation. Instead we subscribe to the same public event (after
    // SelectionExtension, since it was registered first — emitters call listeners in
    // subscription order) and immediately undo the selection for non-left clicks.
    this.viewer.on(ViewerEvent.ObjectClicked, this.handleViewerObjectClicked);
  }

  private handleViewerObjectClicked = (event: SelectionEvent | null): void => {
    if (!event) return;
    // Share view with the Object Explorer closed: model objects are not selected
    // (installShareViewPickingGuard already kept Speckle from auto-selecting).
    if (isModelPickingBlocked()) return;
    const button = event.event?.button;
    if (button === undefined || button === 0) return;

    // A non-left gesture that was a drag (orbit/pan) must not change the
    // selection. Speckle's SelectionExtension has already auto-selected the
    // object under the release point, so restore the pre-gesture selection.
    // Do not rely on `wasOrbiting` alone — it is set by our pointerup listener,
    // which (at the canvas target) may run after Speckle emits ObjectClicked.
    const raw = event.event as PointerEvent | undefined;
    let dragged = this.wasOrbiting;
    if (raw && this.pointerDownPos) {
      const dx = raw.clientX - this.pointerDownPos.x;
      const dy = raw.clientY - this.pointerDownPos.y;
      if (dx * dx + dy * dy > SpeckleEventBridge.DRAG_THRESHOLD_PX * SpeckleEventBridge.DRAG_THRESHOLD_PX) {
        dragged = true;
      }
    }

    // Right-click already resolved its own selection (selectForContextMenu) —
    // undo Speckle's auto-select and keep the context-menu target selected.
    if (!dragged && button === 2 && this.contextMenuSelection) {
      const ids = this.contextMenuSelection;
      this.contextMenuSelection = null;
      if (ids.length > 0) {
        this.selectionExtension.selectObjects(ids);
      } else {
        this.selectionExtension.clearSelection();
      }
      return;
    }

    if (dragged) {
      const restore = this.selectionBeforeClick;
      this.selectionBeforeClick = [];
      if (restore.length > 0) {
        this.selectionExtension.selectObjects(restore);
      } else {
        this.selectionExtension.clearSelection();
      }
      if (this.onSpeckleObjectSelected) {
        this.onSpeckleObjectSelected(restore);
      }
      return;
    }

    this.selectionExtension.clearSelection();
    if (this.onSpeckleObjectSelected) {
      this.onSpeckleObjectSelected([]);
    }
  };

  // ============================================================================
  // Unified selection helpers (mode-agnostic)
  // ============================================================================

  /**
   * Set the FilteringExtension for mode-agnostic hidden/isolated object handling.
   * Called by SpeckleAudioCoordinator after initialization.
   */
  public setFilteringExtension(ext: FilteringExtension): void {
    this.filteringExtension = ext;
  }

  /**
   * Check if an object ID is currently hidden or excluded by isolation.
   * Mode-agnostic — same result in default, dark, and acoustic modes.
   */
  private isObjectFilteredOut(objectId: string): boolean {
    if (!this.filteringExtension || !objectId) return false;
    const state = this.filteringExtension.filteringState;
    const isHidden = state?.hiddenObjects?.includes(objectId) ?? false;
    const isExcludedByIsolation =
      (state?.isolatedObjects?.length ?? 0) > 0 &&
      !state?.isolatedObjects?.includes(objectId);
    return isHidden || isExcludedByIsolation;
  }

  /**
   * Find the first visible Speckle object at the current mouse position.
   * Uses Speckle's own intersection API and walks all hits, skipping
   * hidden / non-isolated objects.  Returns the object ID or null.
   */
  private findVisibleSpeckleHit(): string | null {
    try {
      const renderer = this.viewer.getRenderer();
      const camera = this.adapter.getCamera();

      const intersections = (renderer as any).intersections.intersect(
        renderer.scene,
        camera,
        this.mouse,
        undefined,  // layers
        false,      // firstOnly — we need all hits to walk past hidden ones
        undefined   // clippingVolume
      );

      if (!intersections || intersections.length === 0) return null;

      for (const intersection of intersections) {
        const pair = (renderer as any).renderViewFromIntersection(intersection);
        if (!pair) continue;
        const rv = pair[0];
        const objectId: string | undefined = rv?.renderData?.id;
        if (objectId && !this.isObjectFilteredOut(objectId)) {
          return objectId;
        }
      }
      return null;
    } catch (error) {
      console.error('[SpeckleEventBridge] findVisibleSpeckleHit error:', error);
      return null;
    }
  }

  /** Capture current filtering state before a click is processed. */
  private captureFilterSnapshot(): FilterSnapshot | null {
    if (!this.filteringExtension) return null;
    const s = this.filteringExtension.filteringState;
    return {
      hiddenObjects: [...(s?.hiddenObjects || [])],
      isolatedObjects: [...(s?.isolatedObjects || [])],
    };
  }

  /**
   * Restore filtering state from a snapshot if Speckle corrupted it
   * (e.g. selecting a hidden object reset FilteringExtension draw ranges).
   */
  private restoreFilterSnapshot(snap: FilterSnapshot | null): void {
    if (!snap || !this.filteringExtension) return;
    try {
      const cur = this.filteringExtension.filteringState;
      const hiddenChanged = (cur?.hiddenObjects?.length || 0) !== snap.hiddenObjects.length;
      const isolatedChanged = (cur?.isolatedObjects?.length || 0) !== snap.isolatedObjects.length;

      if (!hiddenChanged && !isolatedChanged) return;

      console.log('[SpeckleEventBridge] Restoring corrupted filtering state');
      if (snap.hiddenObjects.length > 0) {
        this.filteringExtension.hideObjects(snap.hiddenObjects, undefined, true, false);
      }
      if (snap.isolatedObjects.length > 0) {
        this.filteringExtension.isolateObjects(snap.isolatedObjects, undefined, true, true);
      }
    } catch (error) {
      console.error('[SpeckleEventBridge] restoreFilterSnapshot error:', error);
    }
  }

  /**
   * Unified Speckle object selection handler.
   *
   * Called ~50 ms after a click. Rebuilds the desired selection deterministically
   * from the pointerdown snapshot + the visible object under the cursor:
   *   - plain single-click on an object  → replace with that object
   *   - plain single-click on empty space → clear
   *   - shift+click on an object          → add to the existing selection
   *   - shift+click on empty space        → keep the existing selection
   *   - ctrl/cmd+click on an object       → remove it from the existing selection
   *   - ctrl/cmd+click on empty space     → keep the existing selection
   * then applies it to the SelectionExtension (so the viewer highlight is exactly
   * the same set we report). The ids we report are the render-data ids resolved by
   * findVisibleSpeckleHit — the same ids the box-select path uses — so the
   * ObjectExplorer can map them onto rows consistently.
   */
  private handleSpeckleSelection(): void {
    try {
      const snap = this.savedFilterSnapshot;
      const expectedId = this.expectedSpeckleHitId;
      const shift = this.lastClickWasShift;
      const ctrl = this.lastClickWasCtrl;
      const before = this.selectionBeforeClick;

      // Clear saved state
      this.savedFilterSnapshot = null;
      this.expectedSpeckleHitId = null;
      this.lastClickWasShift = false;
      this.lastClickWasCtrl = false;
      this.selectionBeforeClick = [];

      // Previous selection minus anything that is currently filtered out —
      // a hidden/non-isolated object should never stay selected.
      const previousValid = before.filter((id) => !this.isObjectFilteredOut(id));

      let desired: string[];
      if (ctrl) {
        // Subtractive. Clicking an object removes it from the current selection;
        // clicking empty space leaves the current selection untouched.
        desired = expectedId ? previousValid.filter((id) => id !== expectedId) : previousValid;
      } else if (shift) {
        // Additive. Clicking an object adds it (if not already present);
        // clicking empty space leaves the current selection untouched.
        desired = previousValid;
        if (expectedId && !desired.includes(expectedId)) desired.push(expectedId);
      } else if (expectedId) {
        desired = [expectedId];
      } else {
        desired = [];
      }

      // Speckle's own auto-select may have selected a hidden object and reset the
      // FilteringExtension ranges — restore the pre-click filter state if it drifted.
      this.restoreFilterSnapshot(snap);

      if (desired.length > 0) {
        this.selectionExtension.selectObjects(desired);
      } else {
        this.selectionExtension.clearSelection();
      }

      // Selecting a Speckle object clears any previously active custom-object
      // (sound sphere / receiver) selection — unless this is a Shift/Ctrl click,
      // which extends a mixed selection.
      const keepCustom = shift || ctrl;
      if (desired.length > 0 && !keepCustom) {
        this.clearCustomSelection();
      }

      if (this.onSpeckleObjectSelected) {
        this.onSpeckleObjectSelected(desired);
      }
    } catch (error) {
      console.error('[SpeckleEventBridge] handleSpeckleSelection error:', error);
    }
  }

  public setupEventListeners(): void {
    const canvas = this.viewer.getRenderer().renderer.domElement;
    canvas.addEventListener('pointerdown', this.handlePointerDown, true);
    canvas.addEventListener('pointerup', this.handlePointerUp, true);
    canvas.addEventListener('click', this.handleCanvasClick, true);
    canvas.addEventListener('dblclick', this.handleCanvasDblClick, true);
    window.addEventListener('keydown', this.handleKeyDown);
  }

  private handlePointerDown = (e: PointerEvent): void => {
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
    this.wasOrbiting = false;
    this.contextMenuSelection = null;

    this.applyCameraRemapForButton(e);

    // Snapshot the current Speckle selection on press, BEFORE Speckle's own
    // pointerup-driven auto-select mutates it. Left-press uses it to rebuild
    // shift+click additive selections deterministically in handleSpeckleSelection;
    // non-left press uses it to restore the selection after a drag (orbit/pan)
    // undoes Speckle's auto-select in handleViewerObjectClicked.
    if (!this.isFirstPersonModeActive) {
      try {
        const objs = this.selectionExtension.getSelectedObjects() || [];
        this.selectionBeforeClick = (objs as any[]).map((o: any) => {
          if (typeof o === 'string') return o;
          return o?.id || String(o);
        });
      } catch {
        this.selectionBeforeClick = [];
      }
    }

    if (e.button === 0 && !this.isFirstPersonModeActive && !isShareViewActive()) {
      const marker = this.surfaceMarkerUnderPointer(e);
      if (marker) {
        this.directDrag.arm(marker, e.clientX, e.clientY);
      } else if (!this.isExclusiveDragTarget(e)) {
        this.startBoxSelectTracking(e.clientX, e.clientY);
      }
    }
  };

  /** The surface marker whose dome or label is under a press (not a gizmo handle), if any. */
  private surfaceMarkerUnderPointer(e: PointerEvent): THREE.Object3D | null {
    this.updateMouseFromEvent(e);
    if (this.isClickOnGizmo()) return null;
    const hit = this.raycastCustomObjects();
    if (hit?.type !== 'sound') return null;
    const target = resolveCustomDragTarget(hit.object);
    return target.userData.isSurfaceMarker === true ? target : null;
  }

  private handlePointerUp = (e: PointerEvent): void => {
    let dragged = false;
    if (this.pointerDownPos) {
      const dx = e.clientX - this.pointerDownPos.x;
      const dy = e.clientY - this.pointerDownPos.y;
      if (dx * dx + dy * dy > SpeckleEventBridge.DRAG_THRESHOLD_PX * SpeckleEventBridge.DRAG_THRESHOLD_PX) {
        this.wasOrbiting = true;
        dragged = true;
      }
    }
    this.pointerDownPos = null;

    // Restore default camera behavior once every button has been released.
    if (e.buttons === 0) {
      this.cameraController.options = { ...SpeckleEventBridge.DEFAULT_CAMERA_OPTIONS };
    }

    // Middle-click (no drag): deselect only — never select.
    if (!dragged && e.button === 1) {
      this.clearAllSelections();
    }
  };

  /**
   * Remaps mouse-button semantics for Speckle's camera controls, which have no
   * native `mouseButtons` config. Runs inside our own capturing-phase canvas
   * listener, which (per DOM event ordering) always completes before the event
   * bubbles up to Speckle's own container-level pointerdown handler — so the
   * mutations below are guaranteed to be visible when Speckle reads them.
   *
   *  - Left (0):   freeze rotate + pan — this press becomes a box-select candidate.
   *  - Middle (1): remap to button 2 (Speckle's hardcoded pan trigger) so it pans.
   *  - Right (2):  disable pan only — Speckle's fallthrough behavior is rotate.
   *  - Shift+Right: keep pan enabled — Speckle pans on button 2 (or Shift) when
   *    `enablePan` is set, so this behaves exactly like a middle-button drag.
   */
  private applyCameraRemapForButton(e: PointerEvent): void {
    if (this.isFirstPersonModeActive) return;

    if (e.button === 0) {
      this.cameraController.options = { enableOrbit: false, enablePan: false };
    } else if (e.button === 1) {
      try {
        Object.defineProperty(e, 'button', { value: 2, configurable: true });
      } catch {
        // Some environments may not allow shadowing — pan simply won't engage.
      }
      this.cameraController.options = { ...SpeckleEventBridge.DEFAULT_CAMERA_OPTIONS };
    } else if (e.button === 2 && e.shiftKey) {
      this.cameraController.options = { ...SpeckleEventBridge.DEFAULT_CAMERA_OPTIONS };
    } else if (e.button === 2) {
      this.cameraController.options = { enableOrbit: true, enablePan: false };
    }
  }

  /**
   * True if this left-button press should be left alone for an existing
   * exclusive-drag system (sound/receiver gizmo, bounding-box gumball handle,
   * or active area drawing) instead of arming box-select.
   */
  private isExclusiveDragTarget(e: PointerEvent): boolean {
    if (useAreaDrawingStore.getState().isDrawing) return true;

    this.updateMouseFromEvent(e);
    if (this.isClickOnGizmo()) return true;
    if (this.raycastCustomObjects() !== null) return true;
    if (this.isPointerOnGumballHandle()) return true;

    return false;
  }

  /**
   * True while a Resonance-audio bounding-box gumball resize drag is active, or was
   * just released. Needed because useSpeckleBoundingBoxGumball.ts's pointerup listener
   * is registered on `document` with capture:true — an ancestor of the canvas — so its
   * stopPropagation() call (fired before the event reaches the canvas target) prevents
   * our own canvas-level handlePointerUp from ever running, meaning `wasOrbiting` never
   * gets set for that gesture. Without this check, the native 'click' that follows the
   * drag release would fall through to normal object selection.
   */
  private isBoundingBoxGumballDragging(): boolean {
    const { resonanceRoomBoxes } = useSpeckleEngineStore.getState();
    return !!resonanceRoomBoxes?.anyJustFinishedDragging();
  }

  /** Raycasts the bounding-box gumball resize handles (separate TransformControls, not a custom object). */
  private isPointerOnGumballHandle(): boolean {
    try {
      const { resonanceRoomBoxes } = useSpeckleEngineStore.getState();
      const handles = resonanceRoomBoxes?.allGumballHandles() ?? [];
      if (handles.length === 0) return false;
      const camera = this.adapter.getCamera();
      this.raycaster.setFromCamera(this.mouse, camera);
      const intersects = this.raycaster.intersectObjects(handles, false);
      return intersects.length > 0;
    } catch {
      return false;
    }
  }

  // ============================================================================
  // Box-select (left-click + drag)
  // ============================================================================

  private startBoxSelectTracking(startX: number, startY: number): void {
    this.boxSelectStartPos = { x: startX, y: startY };
    this.boxSelectActive = false;
    window.addEventListener('pointermove', this.onBoxSelectPointerMove);
    window.addEventListener('pointerup', this.onBoxSelectPointerUp);
  }

  private onBoxSelectPointerMove = (e: PointerEvent): void => {
    if (!this.boxSelectStartPos) return;

    // Left button no longer held (e.g. released outside the canvas) — bail out.
    if ((e.buttons & 1) === 0) {
      this.endBoxSelectTracking(e, false);
      return;
    }

    const dx = e.clientX - this.boxSelectStartPos.x;
    const dy = e.clientY - this.boxSelectStartPos.y;

    if (!this.boxSelectActive) {
      const thresholdSq = SpeckleEventBridge.DRAG_THRESHOLD_PX * SpeckleEventBridge.DRAG_THRESHOLD_PX;
      if (dx * dx + dy * dy < thresholdSq) return;
      this.boxSelectActive = true;
      this.createBoxSelectOverlay();
    }

    this.updateBoxSelectOverlay(this.boxSelectStartPos.x, this.boxSelectStartPos.y, e.clientX, e.clientY);
  };

  private onBoxSelectPointerUp = (e: PointerEvent): void => {
    this.endBoxSelectTracking(e, true);
  };

  private endBoxSelectTracking(e: PointerEvent, allowFinalize: boolean): void {
    window.removeEventListener('pointermove', this.onBoxSelectPointerMove);
    window.removeEventListener('pointerup', this.onBoxSelectPointerUp);

    if (allowFinalize && this.boxSelectActive && this.boxSelectStartPos) {
      this.finalizeBoxSelect(
        this.boxSelectStartPos.x,
        this.boxSelectStartPos.y,
        e.clientX,
        e.clientY,
        e.ctrlKey || e.metaKey
      );
    }

    this.removeBoxSelectOverlay();
    this.boxSelectStartPos = null;
    this.boxSelectActive = false;
  }

  private createBoxSelectOverlay(): void {
    if (this.boxSelectEl) return;
    const el = document.createElement('div');
    el.style.position = 'fixed';
    el.style.pointerEvents = 'none';
    el.style.zIndex = '9999';
    el.style.border = '1px solid var(--color-primary)';
    el.style.background = 'var(--color-primary-lighter)';
    document.body.appendChild(el);
    this.boxSelectEl = el;
  }

  private updateBoxSelectOverlay(x1: number, y1: number, x2: number, y2: number): void {
    if (!this.boxSelectEl) return;
    const left = Math.min(x1, x2);
    const top = Math.min(y1, y2);
    const width = Math.abs(x2 - x1);
    const height = Math.abs(y2 - y1);
    Object.assign(this.boxSelectEl.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${width}px`,
      height: `${height}px`,
    });
  }

  private removeBoxSelectOverlay(): void {
    if (this.boxSelectEl) {
      this.boxSelectEl.remove();
      this.boxSelectEl = null;
    }
  }

  /**
   * Selects objects touched by the drag rectangle.
   *
   *  - Dragging left-to-right (x2 >= x1): "strict" mode — only objects whose
   *    projected screen AABB is FULLY contained inside the rectangle are selected.
   *  - Dragging right-to-left (x2 < x1): "crossing" mode — any object whose
   *    projected screen AABB merely overlaps the rectangle is selected.
   *
   * Visible sound spheres and listeners inside the rect are selected alongside
   * Speckle meshes; holding Ctrl/Cmd selects ONLY sound spheres and listeners.
   */
  private finalizeBoxSelect(x1: number, y1: number, x2: number, y2: number, ctrl: boolean): void {
    const rect: ScreenRect = {
      left: Math.min(x1, x2),
      right: Math.max(x1, x2),
      top: Math.min(y1, y2),
      bottom: Math.max(y1, y2),
    };
    const strictContainment = x2 >= x1;

    const ids = ctrl ? [] : this.getObjectIdsInScreenRect(rect, strictContainment);
    const custom = this.getCustomObjectsInScreenRect(rect, strictContainment);

    // A fresh box-select starts the custom-object (sound/receiver) selection over.
    this.cancelPendingSingleClick();
    this.clearCustomSelection();
    if (custom.length > 0) {
      this.setCustomSelection(custom);
    }

    this.selectionExtension.clearSelection();
    if (ids.length > 0) {
      this.selectionExtension.selectObjects(ids);
    }
    if (this.onSpeckleObjectSelected) {
      this.onSpeckleObjectSelected(ids);
    }
  }

  /**
   * Projects every loaded BatchObject's world AABB to screen space and tests it against
   * the given rect. When `strictContainment` is true, the object's full projected AABB
   * must fit inside the rect; otherwise any overlap qualifies.
   */
  private getObjectIdsInScreenRect(rect: ScreenRect, strictContainment: boolean): string[] {
    try {
      const renderer = this.viewer.getRenderer() as any;
      const camera = this.adapter.getCamera();
      const canvas = renderer.renderer.domElement as HTMLCanvasElement;
      const canvasRect = canvas.getBoundingClientRect();
      const objects: any[] = typeof renderer.getObjects === 'function' ? renderer.getObjects() : [];

      const ids: string[] = [];
      for (const obj of objects) {
        const aabb: THREE.Box3 | undefined = obj?.aabb;
        const rv = obj?.renderView;
        const objectId: string | undefined = rv?.renderData?.id;
        if (!aabb || !objectId) continue;
        if (this.isObjectFilteredOut(objectId)) continue;

        const projected = projectBoxToScreenRect(aabb, camera, canvasRect);
        if (projected && isProjectedRectSelected(projected, rect, strictContainment)) {
          ids.push(objectId);
        }
      }

      return ids;
    } catch (error) {
      console.error('[SpeckleEventBridge] getObjectIdsInScreenRect error:', error);
      return [];
    }
  }

  /** Visible sound spheres / markers / listeners inside the rect, as drag targets. */
  private getCustomObjectsInScreenRect(rect: ScreenRect, strictContainment: boolean): THREE.Object3D[] {
    try {
      const camera = this.adapter.getCamera();
      const canvasRect = this.viewer.getRenderer().renderer.domElement.getBoundingClientRect();
      return collectSelectableCustomObjects(this.adapter.getCustomObjects())
        .filter(({ probe }) => {
          const projected = projectObjectToScreenRect(probe, camera, canvasRect);
          return !!projected && isProjectedRectSelected(projected, rect, strictContainment);
        })
        .map(({ target }) => target);
    } catch (error) {
      console.error('[SpeckleEventBridge] getCustomObjectsInScreenRect error:', error);
      return [];
    }
  }

  // ============================================================================
  // Custom-object (sound sphere / listener) selection
  // ============================================================================

  /** Replace the custom selection and attach the shared drag gizmo to it. */
  private setCustomSelection(objects: THREE.Object3D[]): void {
    this.customSelection = objects;
    this.onCustomSelectionChanged?.(objects);
  }

  /** Drop the custom selection (gizmo + React entity). No-op when nothing is selected. */
  private clearCustomSelection(): void {
    if (this.customSelection.length === 0) return;
    this.customSelection = [];
    this.onSelectionCleared?.();
  }

  private cancelPendingSingleClick(): void {
    if (this.singleClickTimer) {
      clearTimeout(this.singleClickTimer);
      this.singleClickTimer = null;
    }
    this.pendingSingleClickData = null;
  }

  /**
   * Shift+click (add) / Ctrl+click (remove) on a sound sphere or listener —
   * same semantics as for Speckle meshes. The Speckle mesh selection is kept,
   * and no single-click side effects fire (they would collapse the selection
   * onto one card).
   */
  private applyModifierCustomClick(target: THREE.Object3D, subtract: boolean): void {
    // Speckle's SelectionExtension auto-selected whatever mesh lies behind the
    // sphere on pointerup — put the pre-click mesh selection back.
    const before = this.selectionBeforeClick.filter((id) => !this.isObjectFilteredOut(id));
    this.selectionBeforeClick = [];
    if (before.length > 0) {
      this.selectionExtension.selectObjects(before);
    } else {
      this.selectionExtension.clearSelection();
    }

    this.cancelPendingSingleClick();

    // The gizmo may also have been attached by the sound-card highlight (card
    // expanded from the sidebar) — extend what is actually attached.
    const current = this.dragHandler?.getSelectedObjects().slice() ?? this.customSelection;
    let next: THREE.Object3D[];
    if (subtract) {
      next = current.filter((o) => o !== target);
    } else {
      next = current.includes(target) ? current : [...current, target];
    }

    if (next.length > 0) {
      this.setCustomSelection(next);
    } else {
      // Removing the last object: the gizmo may have been attached by the
      // highlight hook (customSelection empty), so clear unconditionally.
      this.customSelection = [];
      this.onSelectionCleared?.();
    }
  }

  private handleCanvasClick = (event: MouseEvent): void => {
    if (this.wasOrbiting) {
      this.wasOrbiting = false;
      return;
    }

    if (this.dragHandler && this.dragHandler.getIsDragging()) {
      return;
    }

    if (this.dragHandler && this.dragHandler.getJustFinishedDragging()) {
      return;
    }

    if (this.isBoundingBoxGumballDragging()) {
      return;
    }

    this.lastClickWasShift = event.shiftKey;
    this.lastClickWasCtrl = event.ctrlKey || event.metaKey;

    this.updateMouseFromEvent(event);

    if (this.isClickOnGizmo()) {
      return;
    }

    const customHit = this.raycastCustomObjects();

    if (customHit) {
      event.stopPropagation();
      event.preventDefault();

      // Grid listener points: no gumball — a (debounced) single click only reports
      // the point so its grid card can expand; double-click enters FPS.
      if (customHit.type === 'grid-receiver') {
        this.clearVisualSelections();
        this.scheduleSingleClick({ object: customHit.object, type: 'grid-receiver', instanceId: customHit.instanceId });
        return;
      }

      const target = resolveCustomDragTarget(customHit.object);

      // Shift/Ctrl+click: add to / remove from a multi-selection.
      if (this.lastClickWasShift || this.lastClickWasCtrl) {
        this.applyModifierCustomClick(target, this.lastClickWasCtrl);
        return;
      }

      // Only clear visuals (Speckle highlight + drag gizmo) without notifying React,
      // to avoid cascading state updates (bounding box, timeline, etc.)
      this.clearVisualSelections();
      this.setCustomSelection([target]);

      this.scheduleSingleClick({ object: customHit.object, type: customHit.type });
    } else if (isModelPickingBlocked()) {
      // Share view with the Object Explorer closed: model objects are not
      // selectable, a click on them only drops a sound / listener selection.
      // The hit is still reported so a sound-linked object can focus its sound.
      this.clearCustomSelection();
      useUIStore.getState().dismissSoundHighlight();
      const hitId = this.findVisibleSpeckleHit();
      if (hitId) this.onBlockedModelClicked?.(hitId);
    } else {
      // UNIFIED SELECTION (mode-agnostic):
      // Pre-compute the correct visible hit while filtering state is still valid,
      // then let Speckle process the click and correct if needed after 50 ms.
      this.savedFilterSnapshot = this.captureFilterSnapshot();
      this.expectedSpeckleHitId = this.findVisibleSpeckleHit();

      setTimeout(() => {
        this.handleSpeckleSelection();
      }, 50);

      // Clear custom object selection if one was active — Shift/Ctrl+click on a
      // mesh keeps it (mixed multi-selection). The selected sound loses its
      // highlight even when its card stays expanded (a linked object clicked
      // here re-focuses its own sound right after).
      if (!this.lastClickWasShift && !this.lastClickWasCtrl) {
        this.clearCustomSelection();
        useUIStore.getState().dismissSoundHighlight();
      }
    }
  };

  /**
   * Native dblclick handler — fires reliably for double-clicks.
   * Cancels pending single-click side effects and triggers zoom.
   */
  private handleCanvasDblClick = (event: MouseEvent): void => {
    if (this.wasOrbiting) {
      return;
    }

    if (this.dragHandler && this.dragHandler.getIsDragging()) {
      return;
    }

    this.updateMouseFromEvent(event);

    const customHit = this.raycastCustomObjects();

    if (customHit) {
      event.stopPropagation();
      event.preventDefault();

      // Cancel pending single-click callbacks (card expansion, etc.)
      if (this.singleClickTimer) {
        clearTimeout(this.singleClickTimer);
        this.singleClickTimer = null;
        this.pendingSingleClickData = null;
      }

      if (customHit.type === 'grid-receiver') {
        this.clearVisualSelections();
        if (customHit.instanceId !== undefined && this.onGridListenerDoubleClicked) {
          this.onGridListenerDoubleClicked(customHit.instanceId);
        }
      } else {
        // A label stands for its sound: zoom to the sphere / dome, not the label.
        this.handleDoubleClick(resolveCustomDragTarget(customHit.object));
      }
    } else if (isShareViewActive()) {
      // Share view: no zoom-to-object on model geometry.
      return;
    } else {
      // UNIFIED ZOOM (mode-agnostic): find the correct visible object and zoom to it.
      // Prevents zooming to a hidden object that Speckle might hit in dark mode.
      const visibleId = this.findVisibleSpeckleHit();
      if (visibleId) {
        event.stopPropagation();
        event.preventDefault();
        try {
          const cameraCtrl = this.viewer.getExtension(CameraController) as any;
          if (cameraCtrl?.setCameraView) {
            cameraCtrl.setCameraView([visibleId], true);
          }
        } catch { /* non-critical */ }
      }
      // If no visible hit, let dblclick propagate to Speckle for default zoom-extents
    }
  };

  /**
   * Debounce single-click side effects (card expansion, entity panel, etc.)
   * so they are cancelled if a double-click follows within doubleClickDelay.
   */
  private scheduleSingleClick(data: NonNullable<typeof this.pendingSingleClickData>): void {
    if (this.singleClickTimer) {
      clearTimeout(this.singleClickTimer);
    }
    this.pendingSingleClickData = data;
    this.singleClickTimer = setTimeout(() => {
      this.fireSingleClickCallbacks();
    }, this.doubleClickDelay);
  }

  /**
   * Fire debounced single-click callbacks (sound card expansion, receiver info, etc.)
   */
  private fireSingleClickCallbacks(): void {
    const data = this.pendingSingleClickData;
    this.singleClickTimer = null;
    this.pendingSingleClickData = null;
    if (!data) return;

    if (data.type === 'sound' && this.onSoundSphereClicked) {
      const promptKey = data.object.userData.promptKey;
      if (promptKey) {
        this.onSoundSphereClicked(promptKey);
      }
    }

    if (data.type === 'receiver' && this.onReceiverSingleClicked) {
      const receiverId = data.object.userData.receiverId;
      if (receiverId) {
        this.onReceiverSingleClicked(receiverId);
      }
    }

    if (data.type === 'grid-receiver' && data.instanceId !== undefined && this.onGridListenerSingleClicked) {
      this.onGridListenerSingleClicked(data.instanceId);
    }
  }

  private updateMouseFromEvent(event: { clientX: number; clientY: number }): void {
    const canvas = this.viewer.getRenderer().renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    this.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      this.clearAllSelections();
      useUIStore.getState().dismissSoundHighlight();
    }
  };

  private isClickOnGizmo(): boolean {
    if (!this.dragHandler) return false;
    const transformControls = this.dragHandler.getTransformControls() as unknown as {
      object?: unknown;
      axis: string | null;
      pointerHover: (pointer: THREE.Vector2) => void;
    } | null;
    // A DETACHED TransformControls has no meaningful position, but THREE's raycaster
    // ignores the `visible` flag — its handle meshes stay wherever they were last
    // attached and remain raycastable forever otherwise, silently swallowing any
    // future click/drag that lands near that stale position.
    if (!transformControls || !transformControls.object) {
      return false;
    }

    // Rotation arcs (own pickers, not part of TransformControls).
    if (this.dragHandler.hitTestRotationArc(this.mouse)) return true;

    // Delegate hit-testing to TransformControls' own `pointerHover()`, which raycasts
    // against `_gizmo.picker[this.mode]` (the small set of handle meshes for the
    // CURRENT mode only) using the library's own up-to-date matrices. Our previous
    // approach re-raycast the whole `_gizmo` group manually and proved unreliable
    // (logs showed intersects against a gizmo reporting world position [0,0,0] while
    // "attached", i.e. a stale/incorrectly-computed matrix), causing both false
    // negatives (stale gizmo blocking unrelated clicks) and false positives.
    transformControls.pointerHover(this.mouse);
    return transformControls.axis !== null;
  }

  private raycastCustomObjects(
    visibleOnly: boolean = true
  ): { type: CustomPickType; object: THREE.Object3D; instanceId?: number } | null {
    const camera = this.adapter.getCamera();
    this.raycaster.setFromCamera(this.mouse, camera);
    const customObjects = this.adapter.getCustomObjects();
    const targets = visibleOnly
      ? customObjects.filter((o) => o.visible)
      : customObjects;
    const intersects = this.raycaster.intersectObjects(targets, true);

    if (intersects.length === 0) return null;

    let nearest: { type: CustomPickType; object: THREE.Object3D; instanceId?: number } | null = null;
    for (const intersect of intersects) {
      // THREE's raycaster ignores `visible` (own and ancestors') — skip hidden hits.
      if (visibleOnly && !isObjectVisible(intersect.object)) continue;

      // InstancedMesh grid listener — use instanceId to identify the point
      if ((intersect.object as any).isInstancedMesh && intersect.object.userData.customObjectType === 'grid-receiver') {
        nearest ??= { type: 'grid-receiver', object: intersect.object, instanceId: intersect.instanceId };
        continue;
      }

      // A label is drawn on top of everything: a hit on its chip wins over a nearer
      // sphere behind it. A hit on a label's leader or empty corners counts for nothing.
      const isLabel = intersect.object.userData.isLabel === true;
      if (isLabel && !isOnLabelChip(intersect.object, intersect.uv)) continue;

      let currentObject: THREE.Object3D | null = intersect.object;
      while (currentObject) {
        const objectType = currentObject.userData.customObjectType;
        if (objectType === 'sound' || objectType === 'receiver') {
          const hit = { type: objectType as CustomPickType, object: currentObject };
          if (isLabel) return hit;
          nearest ??= hit;
          break;
        }
        currentObject = currentObject.parent;
      }
    }

    return nearest;
  }

  private handleDoubleClick(object: THREE.Object3D): void {
    const objectType = object.userData.customObjectType;

    // Zoom to the double-clicked custom object (sound sphere or receiver)
    if ((objectType === 'sound' || objectType === 'receiver') && this.onCustomObjectDoubleClicked) {
      this.onCustomObjectDoubleClicked(object.position.clone(), objectType);
    }

    // Additionally trigger receiver-specific callback (e.g. activate receiver for IR loading)
    if (objectType === 'receiver') {
      const receiverId = object.userData.receiverId;
      if (receiverId && this.onReceiverDoubleClicked) {
        this.onReceiverDoubleClicked(receiverId);
      }
    }
  }

  /**
   * Clear visual selections only (Speckle highlight + drag gizmo) without
   * notifying React state. Used when clicking custom objects to avoid
   * cascading re-renders (bounding box, timeline, filter colors, etc.)
   */
  private clearVisualSelections(): void {
    // Detach drag gizmo directly — do NOT call onSelectionCleared which also
    // triggers setSelectedEntity(null) → React cascades
    if (this.customSelection.length > 0 && this.dragHandler) {
      this.dragHandler.deselectObjects();
    }
    this.customSelection = [];

    // Clear Speckle highlight only — do NOT call onSpeckleObjectSelected
    this.selectionExtension.clearSelection();
  }

  /**
   * Clear all selections (both custom objects and Speckle objects)
   * This ensures only one type of object can be selected at a time
   */
  private clearAllSelections(): void {
    // Clear custom object selection
    this.clearCustomSelection();

    // Clear Speckle object selection
    this.selectionExtension.clearSelection();
    if (this.onSpeckleObjectSelected) {
      this.onSpeckleObjectSelected([]);
    }
  }

  /**
   * Drop the selection when any selected object is of the given type — called
   * when sound spheres / listeners are hidden, so a gizmo is never left on an
   * invisible object. Surface markers (entity-linked sounds) are invisible
   * groups, so they are matched by type rather than by visibility.
   */
  public deselectCustomObjectsOfType(type: 'sound' | 'receiver'): void {
    const attached = this.dragHandler?.getSelectedObjects() ?? [];
    if (!attached.some((o) => o.userData?.customObjectType === type)) return;
    this.customSelection = [];
    this.dragHandler?.deselectObjects();
    this.onSelectionCleared?.();
  }

  /**
   * Right-click: select whatever is under the cursor exactly like a plain left
   * click would (Speckle mesh, sound sphere or listener) and report what was
   * hit so the context menu can act on it. Right-clicking a mesh that is part
   * of the current multi-selection keeps that selection. Single-click side
   * effects (card expansion) are NOT fired — the menu offers them explicitly.
   * Returns null when nothing selectable is under the cursor (selection kept).
   */
  public selectForContextMenu(clientX: number, clientY: number): ContextMenuHit | null {
    this.updateMouseFromEvent({ clientX, clientY });
    this.cancelPendingSingleClick();

    const customHit = this.raycastCustomObjects();
    if (customHit && customHit.type !== 'grid-receiver') {
      const target = resolveCustomDragTarget(customHit.object);
      this.clearVisualSelections();
      this.setCustomSelection([target]);
      this.contextMenuSelection = [];
      return { kind: customHit.type, object: customHit.object };
    }
    // Share view: model objects are not selectable, so they have no menu.
    if (customHit || isShareViewActive()) return null;

    const hitId = this.findVisibleSpeckleHit();
    if (!hitId) return null;

    const before = this.selectionBeforeClick.filter((id) => !this.isObjectFilteredOut(id));
    const ids = before.includes(hitId) ? before : [hitId];
    this.selectionExtension.selectObjects(ids);
    this.clearCustomSelection();
    this.contextMenuSelection = ids;
    this.onSpeckleObjectSelected?.(ids);
    return { kind: 'speckle', objectIds: ids };
  }

  /** Clear every selection (Speckle meshes + sound spheres / listeners) — same as Esc. */
  public clearSelection(): void {
    this.clearAllSelections();
  }

  public setOnSoundSphereClicked(callback: (promptKey: string) => void): void {
    this.onSoundSphereClicked = callback;
  }

  /** Share view with model picking blocked: a click on a model object (id of the visible hit). */
  public setOnBlockedModelClicked(callback: ((objectId: string) => void) | null): void {
    this.onBlockedModelClicked = callback;
  }

  // checkSpeckleSelection() removed — replaced by handleSpeckleSelection()
  // which provides unified, mode-agnostic selection with hidden-object filtering.

  public setDragHandler(dragHandler: SpeckleDragHandler): void {
    this.dragHandler = dragHandler;
  }

  /**
   * Called by SpeckleAudioCoordinator when first-person (fly) mode is toggled.
   * While active, the button-remap and box-select logic is skipped entirely —
   * FPS mode uses a completely different (FlyControls) camera system.
   */
  public setFirstPersonModeActive(active: boolean): void {
    this.isFirstPersonModeActive = active;
  }

  /** Called with the full custom selection (drag targets) whenever it changes to a non-empty set. */
  public setOnCustomSelectionChanged(callback: (objects: THREE.Object3D[]) => void): void {
    this.onCustomSelectionChanged = callback;
  }

  public setOnSelectionCleared(callback: () => void): void {
    this.onSelectionCleared = callback;
  }

  public setOnReceiverDoubleClicked(callback: (receiverId: string) => void): void {
    this.onReceiverDoubleClicked = callback;
  }

  public setOnCustomObjectDoubleClicked(callback: (position: THREE.Vector3, type: 'sound' | 'receiver') => void): void {
    this.onCustomObjectDoubleClicked = callback;
  }

  public setOnSpeckleObjectSelected(callback: (objectIds: string[]) => void): void {
    this.onSpeckleObjectSelected = callback;
  }

  public setOnReceiverSingleClicked(callback: (receiverId: string) => void): void {
    this.onReceiverSingleClicked = callback;
  }

  public setOnGridListenerDoubleClicked(callback: (instanceId: number) => void): void {
    this.onGridListenerDoubleClicked = callback;
  }

  public setOnGridListenerSingleClicked(callback: (instanceId: number) => void): void {
    this.onGridListenerSingleClicked = callback;
  }

  /** Returns true if the last pointer gesture was a drag (orbit/pan), regardless of button. */
  public getWasOrbiting(): boolean {
    return this.wasOrbiting;
  }

  /** Returns true if a custom object (sound/receiver/grid-receiver) is under the given screen position. */
  public hasCustomObjectAt(clientX: number, clientY: number): boolean {
    return this.raycastCustomObjectsAt(clientX, clientY, false) !== null;
  }

  /**
   * Returns true if a VISIBLE custom object (sound/receiver/grid-receiver) is
   * under the given screen position. Invisible objects are skipped, so the FPS
   * listener mesh (hidden while viewing through it) does not block the
   * camera-look / drag guard.
   */
  public hasVisibleCustomObjectAt(clientX: number, clientY: number): boolean {
    return this.raycastCustomObjectsAt(clientX, clientY, true) !== null;
  }

  /** Type of the VISIBLE custom object under the given screen position, or null. */
  public getVisibleCustomObjectTypeAt(clientX: number, clientY: number): CustomPickType | null {
    return this.raycastCustomObjectsAt(clientX, clientY, true)?.type ?? null;
  }

  /** raycastCustomObjects at a screen position, leaving the tracked mouse untouched. */
  private raycastCustomObjectsAt(clientX: number, clientY: number, visibleOnly: boolean) {
    const canvas = this.viewer.getRenderer().renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const savedMouse = this.mouse.clone();
    this.mouse.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    const hit = this.raycastCustomObjects(visibleOnly);
    this.mouse.copy(savedMouse);
    return hit;
  }

  /**
   * Returns true if the drag gizmo (TransformControls) is under the given
   * screen position. Only true while a gizmo is actually attached to a selected
   * object — detached gizmos are invisible and ignored.
   */
  public hasGizmoAt(clientX: number, clientY: number): boolean {
    if (!this.dragHandler) return false;
    const transformControls = this.dragHandler.getTransformControls();
    if (!transformControls || !transformControls.object) return false;

    // Raycast ONLY the gizmo handle group (_gizmo). The TransformControls root
    // also contains a 100000×100000 invisible picking plane (_plane); THREE's
    // raycaster ignores the `visible` flag, so intersecting the root would
    // report a hit for almost any pointer once a gizmo is attached — blocking
    // the FPS camera-look everywhere. Invisible pickers/helpers inside the
    // handle group are excluded by the ancestry-visibility filter below.
    const gizmo = (transformControls as unknown as { _gizmo?: THREE.Object3D })._gizmo;
    if (!gizmo) return false;

    const canvas = this.viewer.getRenderer().renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const arcNdc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    if (this.dragHandler.hitTestRotationArc(arcNdc)) return true;
    const savedMouse = this.mouse.clone();
    const savedLayers = this.raycaster.layers.mask;
    this.mouse.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    const camera = this.adapter.getCamera();
    this.raycaster.setFromCamera(this.mouse, camera);
    // The gizmo children live on the PROPS layer — enable it alongside the
    // default layer so the raycaster can intersect them.
    this.raycaster.layers.enable(ObjectLayers.PROPS);
    const intersects = this.raycaster.intersectObject(gizmo, true);
    this.raycaster.layers.mask = savedLayers;
    this.mouse.copy(savedMouse);
    return intersects.some((i) => isObjectVisible(i.object));
  }

  public dispose(): void {
    if (this.singleClickTimer) {
      clearTimeout(this.singleClickTimer);
      this.singleClickTimer = null;
    }
    window.removeEventListener('pointermove', this.onBoxSelectPointerMove);
    window.removeEventListener('pointerup', this.onBoxSelectPointerUp);
    this.directDrag.dispose();
    this.removeBoxSelectOverlay();
    this.boxSelectStartPos = null;
    this.boxSelectActive = false;
    try {
      this.cameraController.options = { ...SpeckleEventBridge.DEFAULT_CAMERA_OPTIONS };
    } catch {
      // non-critical — viewer may already be tearing down
    }
    try {
      // Not part of the public IViewer typings, but present at runtime (EventEmitter-based).
      (this.viewer as unknown as { off?: (event: string, cb: unknown) => void }).off?.(
        ViewerEvent.ObjectClicked,
        this.handleViewerObjectClicked
      );
    } catch {
      // non-critical — viewer may already be tearing down
    }
    const canvas = this.viewer.getRenderer().renderer.domElement;
    canvas.removeEventListener('pointerdown', this.handlePointerDown, true);
    canvas.removeEventListener('pointerup', this.handlePointerUp, true);
    canvas.removeEventListener('click', this.handleCanvasClick, true);
    canvas.removeEventListener('dblclick', this.handleCanvasDblClick, true);
    window.removeEventListener('keydown', this.handleKeyDown);
    this.onCustomSelectionChanged = null;
    this.onSelectionCleared = null;
    this.onReceiverDoubleClicked = null;
    this.onCustomObjectDoubleClicked = null;
    this.onReceiverSingleClicked = null;
    this.onGridListenerDoubleClicked = null;
    this.onGridListenerSingleClicked = null;
    this.onSpeckleObjectSelected = null;
    this.customSelection = [];
    this.pendingSingleClickData = null;
  }
}
