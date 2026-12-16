/**
 * SpeckleDragHandler
 *
 * Manages drag controls with TransformControls (axis helpers/gizmo) for custom objects 
 * (sound spheres, receivers) in the Speckle viewer.
 * 
 * This handler provides intuitive dragging capabilities using a 3D gizmo while ensuring 
 * proper integration with Speckle's camera controls.
 *
 * Usage:
 * ```typescript
 * // 1. Create the handler
 * const dragHandler = new SpeckleDragHandler(viewer, adapter, cameraController);
 * 
 * // 2. Set up callbacks
 * dragHandler.setOnDragEnd((objects, position) => {
 *   console.log('Drag ended at:', position);
 * });
 * 
 * // 3. Select objects to show the gizmo (e.g., on click)
 * dragHandler.selectObjects([soundSphere]);
 * 
 * // 4. User can now drag the object using the visible gizmo
 * // 5. Deselect when clicking elsewhere
 * dragHandler.deselectObjects();
 * ```
 *
 * Responsibilities:
 * - Enable/disable transform controls for custom objects
 * - Temporarily disable CameraController during drag operations
 * - Update draggable objects when scene changes
 * - Provide callbacks for drag events (start, drag, end)
 *
 * References:
 * - Speckle object manipulation: https://docs.speckle.systems/developers/viewer/examples/object-manipulation-example
 * - Three.js TransformControls: https://threejs.org/docs/#examples/en/controls/TransformControls
 */

import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { Viewer, CameraController } from '@speckle/viewer';
import { ObjectLayers } from '@speckle/viewer';
import type { SpeckleSceneAdapter } from './speckle-scene-adapter';
import { CustomSelectionHighlight } from './custom-selection-highlight';
import { isShareViewActive } from '@/store/shareViewStore';
import { GumballRotationArcs, GUMBALL_AXIS_VECTORS, type GumballAxis } from './gumball-rotation-arcs';
import { attachTranslateClickPrompt } from './gumball-translate-prompt';
import { resolveOrientationTarget } from './audio-object-orientation';
import { selectionPivot } from './gumball-selection-bounds';
import {
  isSurfaceMarker,
  magnetMarkerToSurface,
  snapMarkerUnderCursor,
  SurfaceMarkerTether,
} from './surface-marker-snap';

/**
 * SpeckleDragHandler class
 *
 * Provides drag functionality for custom audio objects using TransformControls gizmo
 * while respecting Speckle's camera control system.
 */
export class SpeckleDragHandler {
  private viewer: Viewer;
  private adapter: SpeckleSceneAdapter;
  private cameraController: CameraController;

  // Transform controls and gizmo
  private transformControls: TransformControls | null = null;
  /** Rhino-style rotation arcs shown with the translate arrows (single orientable selection). */
  private rotationArcs: GumballRotationArcs | null = null;
  private detachTranslatePrompt: (() => void) | null = null;
  private dummyAnchor: THREE.Object3D = new THREE.Object3D();
  private lastGizmoPosition: THREE.Vector3 = new THREE.Vector3();
  private isInitialized: boolean = false;
  
  // Current selection (several objects share one gizmo in a multi-selection)
  private selectedObjects: THREE.Object3D[] = [];
  private selectionHighlight: CustomSelectionHighlight | null = null;
  private isDragging: boolean = false;
  private justFinishedDragging: boolean = false;
  /** Surface marker moved by pressing on its dome / label (no gizmo handle). */
  private directDragTarget: THREE.Object3D | null = null;
  private tether: SurfaceMarkerTether | null = null;

  // Callbacks
  private onDragStartCallback: ((objects: THREE.Object3D[]) => void) | null = null;
  private onDragCallback: ((objects: THREE.Object3D[], delta: THREE.Vector3) => void) | null = null;
  private onDragEndCallback: ((objects: THREE.Object3D[], position: THREE.Vector3) => void) | null = null;

  // When true (e.g. first-person mode is active), the camera controller must
  // stay disabled after a drag ends — re-enabling it would let the active
  // controls overwrite the directly-written FPS camera.
  private onCameraLockedCheck: (() => boolean) | null = null;

  /**
   * Create a new SpeckleDragHandler
   * @param viewer - Speckle viewer instance
   * @param adapter - SpeckleSceneAdapter for accessing scene and custom objects
   * @param cameraController - Speckle's CameraController to disable during drag
   */
  constructor(
    viewer: Viewer,
    adapter: SpeckleSceneAdapter,
    cameraController: CameraController
  ) {
    this.viewer = viewer;
    this.adapter = adapter;
    this.cameraController = cameraController;
  }

  public init(): void {
    if (this.isInitialized) return;
    this.dummyAnchor.layers.set(ObjectLayers.PROPS);
    this.viewer.getRenderer().scene.add(this.dummyAnchor);
    this.selectionHighlight = new CustomSelectionHighlight(this.viewer.getRenderer().scene);
    this.tether = new SurfaceMarkerTether(this.viewer.getRenderer().scene);
    this.initGizmo();
  }

  private initGizmo(): void {
    const camera = this.viewer.getRenderer().renderingCamera;
    if (!camera) throw new Error('Cannot init move gizmo with no camera');

    this.transformControls = new TransformControls(camera, this.viewer.getRenderer().renderer.domElement);
    this.transformControls.setSize(0.5);

    this.transformControls.addEventListener('change', () => {
      this.viewer.requestRender();
    });

    this.transformControls.addEventListener('dragging-changed', (event) => {
      const val = !!event.value;
      this.isDragging = val;

      if (val) {
        this.setCameraEnabledAfterDrag(false);
        this.justFinishedDragging = false;
        if (this.onDragStartCallback) {
          this.onDragStartCallback(this.selectedObjects);
        }
      } else {
        this.setCameraEnabledAfterDrag(true);
        // The ghost rejoins its dome: the next frame's anchor sync re-centres the gizmo.
        this.tether?.hide();

        this.justFinishedDragging = true;
        setTimeout(() => {
          this.justFinishedDragging = false;
        }, 200);

        if (this.onDragEndCallback) {
          this.onDragEndCallback(this.selectedObjects, this.dummyAnchor.position.clone());
        }
      }
    });

    this.transformControls.addEventListener('objectChange', () => {
      this.onAnchorChanged();
    });

    const scene = this.viewer.getRenderer().scene;
    scene.add(this.transformControls as any);

    this.detachTranslatePrompt = attachTranslateClickPrompt(this.transformControls, (axis, distance, origin) =>
      this.applyNumericTranslation(axis, distance, origin),
    );
    this.rotationArcs = new GumballRotationArcs(scene, {
      canvas: this.viewer.getRenderer().renderer.domElement,
      getCamera: () => this.viewer.getRenderer().renderingCamera ?? null,
      getTransformControls: () => this.transformControls,
      getAnchor: () => this.dummyAnchor,
      getSelection: () => this.selectedObjects,
      resolveOrientation: resolveOrientationTarget,
      placeObject: (object, position) => this.placeRotatedObject(object, position),
      commitPositions: (objects) => this.onDragEndCallback?.(objects, this.dummyAnchor.position.clone()),
      setCameraEnabled: (enabled) => this.setCameraEnabledAfterDrag(enabled),
      requestRender: () => this.viewer.requestRender(),
    });

    requestAnimationFrame(() => {
      if (!this.transformControls) return;

      // Cast to any since TransformControls extends Object3D but TypeScript types don't expose children
      const controlsAsObject = this.transformControls as unknown as THREE.Object3D;
      if (controlsAsObject.children && controlsAsObject.children.length > 0) {
        for (let k = 0; k < controlsAsObject.children.length; k++) {
          controlsAsObject.children[k].traverse((obj) => {
            obj.layers.set(ObjectLayers.PROPS);
          });
        }
      }

      if (this.transformControls.getRaycaster()) {
        this.transformControls.getRaycaster().layers.set(ObjectLayers.PROPS);
      }
    });

    this.isInitialized = true;
  }

  /**
   * Freeze Speckle's camera for a gizmo drag, or release it shortly after. Never
   * re-enables it while the FPS camera is locked to a listener — re-enabling would
   * let the (FlyControls-based) FPS controller overwrite the direct FPS camera
   * writes and corrupt the view. The coordinator supplies the lock predicate.
   */
  private setCameraEnabledAfterDrag(enabled: boolean): void {
    if (!enabled) {
      this.cameraController.enabled = false;
      return;
    }
    setTimeout(() => {
      if (!(this.onCameraLockedCheck?.() ?? false)) {
        this.cameraController.enabled = true;
      }
    }, 100);
  }

  /**
   * Move the selection so the gizmo sits at `origin + axis * distance` (typed in
   * the click-to-type prompt) and commit it like the end of a drag.
   */
  private applyNumericTranslation(axis: GumballAxis, distance: number, origin: THREE.Vector3): void {
    if (this.selectedObjects.length === 0) return;
    this.dummyAnchor.position.copy(origin).addScaledVector(GUMBALL_AXIS_VECTORS[axis], distance);
    this.dummyAnchor.updateMatrixWorld();
    this.onAnchorChanged();
    this.onDragEndCallback?.(this.selectedObjects, this.dummyAnchor.position.clone());
    this.viewer.requestRender();
  }

  /**
   * Move one object to a position computed by the rotation arcs. A surface marker
   * goes to the closest point of its linked objects (same rule as a
   * multi-selection translate).
   */
  private placeRotatedObject(object: THREE.Object3D, position: THREE.Vector3): void {
    if (isSurfaceMarker(object)) {
      magnetMarkerToSurface(this.viewer, object, position);
      return;
    }
    object.position.copy(position);
  }

  /**
   * Handle anchor (gizmo) position changes and apply to selected objects
   */
  private onAnchorChanged(): void {
    if (this.selectedObjects.length === 0) return;

    // Calculate the delta movement
    const anchorPos = this.dummyAnchor.position.clone();

    // Single surface marker: the gizmo moves freely in 3D (a ghost point) and
    // the marker jumps to the closest point of its linked objects — a magnet,
    // shown by a dashed tether from the ghost to the dome.
    const single = this.selectedObjects.length === 1 ? this.selectedObjects[0] : null;
    if (single && isSurfaceMarker(single)) {
      if (magnetMarkerToSurface(this.viewer, single, this.dummyAnchor.position)) {
        this.tether?.show(this.dummyAnchor.position, single.position);
      }
      this.lastGizmoPosition.copy(this.dummyAnchor.position);
      if (this.onDragCallback) {
        this.onDragCallback(this.selectedObjects, new THREE.Vector3());
      }
      this.viewer.requestRender();
      return;
    }

    // Apply translation to all selected objects. In a multi-selection, surface
    // markers go to the point of their objects closest to their moved position.
    const delta = anchorPos.clone().sub(this.lastGizmoPosition);
    for (const obj of this.selectedObjects) {
      if (isSurfaceMarker(obj)) {
        magnetMarkerToSurface(this.viewer, obj, obj.position.clone().add(delta));
      } else {
        obj.position.add(delta);
      }
    }

    // Update last position
    this.lastGizmoPosition.copy(this.dummyAnchor.position);

    // Call drag callback
    if (this.onDragCallback) {
      this.onDragCallback(this.selectedObjects, delta);
    }

    // Request render
    this.viewer.requestRender();
  }

  public selectObjects(objects: THREE.Object3D[]): void {
    if (!this.isInitialized) {
      this.init();
    }

    const unique = Array.from(new Set(objects));
    if (unique.length === 0) {
      this.deselectObjects();
      return;
    }

    // One shared gizmo at the selection's center moves every selected object.
    this.selectedObjects = unique;
    this.dummyAnchor.position.copy(this.computeSelectionCenter());
    this.lastGizmoPosition.copy(this.dummyAnchor.position);
    this.selectionHighlight?.set(unique);

    // Share view: sounds / listeners are never moved — highlight only, no gizmo.
    if (this.transformControls && !isShareViewActive()) {
      this.transformControls.attach(this.dummyAnchor);
    }
    this.rotationArcs?.update();
  }

  /** Gizmo anchor / rotation pivot: center of the selection's (union) bounding box. */
  private computeSelectionCenter(): THREE.Vector3 {
    return selectionPivot(this.selectedObjects);
  }

  public deselectObjects(): void {
    this.selectedObjects = [];
    this.selectionHighlight?.clear();
    this.transformControls?.detach();
    this.rotationArcs?.update();
  }

  /**
   * Reposition the gizmo anchor onto the current selection's center.  Called
   * every frame so the gizmo follows its objects when their positions change
   * from another controller (e.g. undo/redo, external drag) instead of floating
   * detached at the previous position. Multi-selection outlines are refreshed
   * too (objects are screen-space scaled). Anchor sync is skipped while dragging.
   */
  public syncAnchorToSelection(): void {
    if (this.selectedObjects.length === 0) return;
    this.selectionHighlight?.update();
    // Keep the anchor (= rotation pivot) fixed during translate and rotate drags.
    if (!this.getIsDragging()) {
      const center = this.computeSelectionCenter();
      if (this.dummyAnchor.position.distanceTo(center) > 0.0001) {
        this.dummyAnchor.position.copy(center);
        this.dummyAnchor.updateMatrixWorld();
        this.lastGizmoPosition.copy(center);
      }
    }
    this.rotationArcs?.update();
  }

  /** Axis of the rotation arc under the NDC pointer (event-bridge gizmo hit test). */
  public hitTestRotationArc(ndc: THREE.Vector2): GumballAxis | null {
    return this.rotationArcs?.hitTest(ndc) ?? null;
  }

  public setOnDragStart(callback: (objects: THREE.Object3D[]) => void): void {
    this.onDragStartCallback = callback;
  }

  public setOnDrag(callback: (objects: THREE.Object3D[], delta: THREE.Vector3) => void): void {
    this.onDragCallback = callback;
  }

  public setOnDragEnd(callback: (objects: THREE.Object3D[], position: THREE.Vector3) => void): void {
    this.onDragEndCallback = callback;
  }

  /**
   * Set a predicate returning true while the camera must stay locked (e.g. FPS
   * mode). When it returns true, the camera controller is NOT re-enabled after
   * a drag ends, so the FPS camera's direct writes are never overwritten.
   */
  public setOnCameraLocked(callback: (() => boolean) | null): void {
    this.onCameraLockedCheck = callback;
  }

  public getIsDragging(): boolean {
    return this.isDragging || this.directDragTarget !== null || (this.rotationArcs?.isDragging() ?? false);
  }

  // ── Direct drag of a surface marker (press on its dome or label, drag) ─────

  /** Start moving a surface marker under the cursor: selects it and freezes the camera. */
  public beginDirectSurfaceDrag(marker: THREE.Object3D): void {
    if (!isSurfaceMarker(marker) || isShareViewActive()) return;
    if (this.selectedObjects.length !== 1 || this.selectedObjects[0] !== marker) this.selectObjects([marker]);
    this.directDragTarget = marker;
    this.justFinishedDragging = false;
    this.setCameraEnabledAfterDrag(false);
    this.onDragStartCallback?.(this.selectedObjects);
  }

  /** Move the marker to its linked objects' surface under the cursor (`ndc`); off them it stays. */
  public moveDirectSurfaceDrag(ndc: THREE.Vector2): void {
    const marker = this.directDragTarget;
    if (!marker || !snapMarkerUnderCursor(this.viewer, marker, ndc)) return;
    this.dummyAnchor.position.copy(marker.position);
    this.dummyAnchor.updateMatrixWorld();
    this.lastGizmoPosition.copy(marker.position);
    this.onDragCallback?.(this.selectedObjects, new THREE.Vector3());
    this.viewer.requestRender();
  }

  /** Commit the direct drag like the end of a gizmo drag. */
  public endDirectSurfaceDrag(): void {
    if (!this.directDragTarget) return;
    this.directDragTarget = null;
    this.setCameraEnabledAfterDrag(true);
    this.justFinishedDragging = true;
    setTimeout(() => {
      this.justFinishedDragging = false;
    }, 200);
    this.onDragEndCallback?.(this.selectedObjects, this.dummyAnchor.position.clone());
  }

  public getJustFinishedDragging(): boolean {
    return this.justFinishedDragging || (this.rotationArcs?.getJustFinishedDragging() ?? false);
  }

  public getSelectedObjects(): THREE.Object3D[] {
    return this.selectedObjects;
  }

  public getTransformControls(): TransformControls | null {
    return this.transformControls;
  }

  public setMode(mode: 'translate' | 'rotate' | 'scale'): void {
    if (this.transformControls) {
      this.transformControls.setMode(mode);
    }
  }

  public setGizmoSize(size: number): void {
    if (this.transformControls) {
      this.transformControls.setSize(size);
    }
  }

  public dispose(): void {
    this.deselectObjects();
    this.selectionHighlight = null;
    this.tether?.dispose();
    this.tether = null;
    this.directDragTarget = null;

    this.detachTranslatePrompt?.();
    this.detachTranslatePrompt = null;
    this.rotationArcs?.dispose();
    this.rotationArcs = null;

    if (this.transformControls) {
      const scene = this.adapter.getScene();
      scene.remove(this.transformControls as unknown as THREE.Object3D);
      this.transformControls.dispose();
      this.transformControls = null;
    }

    if (this.dummyAnchor.parent) {
      this.dummyAnchor.parent.remove(this.dummyAnchor);
    }

    this.onDragStartCallback = null;
    this.onDragCallback = null;
    this.onDragEndCallback = null;
    this.isDragging = false;
    this.selectedObjects = [];
  }
}
