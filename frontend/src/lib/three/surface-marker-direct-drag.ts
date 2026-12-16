/**
 * Direct drag of a surface sound marker: press on its dome or its label and
 * drag; the sound slides under the cursor on its linked objects. A press that
 * does not move past the drag threshold stays a plain click (select).
 *
 * Owned by SpeckleEventBridge, which arms it on a left press over a marker; the
 * actual move goes through SpeckleDragHandler so it shares the gizmo's drag
 * callbacks (live audio position, commit on release, click suppression).
 *
 * Usage:
 * ```ts
 * const directDrag = new SurfaceMarkerDirectDrag(canvas, () => dragHandler, (marker) => select(marker));
 * directDrag.arm(marker, event.clientX, event.clientY);
 * ```
 */

import * as THREE from 'three';
import type { SpeckleDragHandler } from './speckle-drag-handler';

export class SurfaceMarkerDirectDrag {
  private target: THREE.Object3D | null = null;
  private start = { x: 0, y: 0 };
  private started = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly getDragHandler: () => SpeckleDragHandler | null,
    /** Called after a drag moved the marker: select it like a click would. */
    private readonly onDragged: (marker: THREE.Object3D) => void,
    private readonly thresholdPx: number,
  ) {}

  /** Arm a possible drag of `marker` from a left press at (x, y). */
  public arm(marker: THREE.Object3D, clientX: number, clientY: number): void {
    this.release();
    this.target = marker;
    this.start = { x: clientX, y: clientY };
    this.started = false;
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
  }

  private onPointerMove = (e: PointerEvent): void => {
    const handler = this.getDragHandler();
    if (!this.target || !handler) return;
    if (!this.started) {
      const dx = e.clientX - this.start.x;
      const dy = e.clientY - this.start.y;
      if (dx * dx + dy * dy <= this.thresholdPx * this.thresholdPx) return;
      this.started = true;
      handler.beginDirectSurfaceDrag(this.target);
    }
    const rect = this.canvas.getBoundingClientRect();
    handler.moveDirectSurfaceDrag(new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    ));
  };

  private onPointerUp = (): void => {
    const target = this.target;
    const moved = this.started;
    this.release();
    if (!target || !moved) return;
    this.getDragHandler()?.endDirectSurfaceDrag();
    this.onDragged(target);
  };

  private release(): void {
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.target = null;
    this.started = false;
  }

  public dispose(): void {
    if (this.started) this.getDragHandler()?.endDirectSurfaceDrag();
    this.release();
  }
}
