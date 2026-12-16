/**
 * SeedFixPreview
 *
 * Shows a geometry-check fix in the scene: a translucent ghost sphere at the spot the source / listener would
 * move to, and an arrow from where it is now. Drawn on top of the model (no depth test) and never intercepts clicks.
 *
 * Usage:
 * ```ts
 * const preview = new SeedFixPreview(viewer.getRenderer().scene);
 * preview.show(from, to); // or preview.hide()
 * preview.dispose();
 * ```
 */

import * as THREE from 'three';
import { SIMULATION_PREFLIGHT } from '@/utils/constants';
import { getCssColorHex } from '@/utils/utils';

// Speckle renders custom objects only on ObjectLayers.OVERLAY (4).
const SPECKLE_OVERLAY_LAYER = 4;

const PREVIEW = SIMULATION_PREFLIGHT.FIX_PREVIEW;

function enableOverlay(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    child.layers.disableAll();
    child.layers.enable(0);
    child.layers.enable(SPECKLE_OVERLAY_LAYER);
    child.frustumCulled = false;
    child.renderOrder = PREVIEW.RENDER_ORDER;
    child.raycast = () => undefined; // never intercept scene clicks
  });
}

function overlayMaterial<T extends THREE.Material>(material: T): T {
  material.transparent = true;
  material.depthTest = false;
  material.depthWrite = false;
  return material;
}

export class SeedFixPreview {
  private readonly scene: THREE.Scene;
  private group: THREE.Group | null = null;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }

  /** Draw the fix (replaces a previous one). */
  show(from: THREE.Vector3, to: THREE.Vector3): void {
    this.hide();
    const group = new THREE.Group();
    group.name = 'seed-fix-preview';

    const ghost = new THREE.Mesh(
      new THREE.SphereGeometry(PREVIEW.GHOST_RADIUS_M, PREVIEW.SPHERE_SEGMENTS, PREVIEW.SPHERE_SEGMENTS),
      overlayMaterial(new THREE.MeshBasicMaterial({ color: getCssColorHex(PREVIEW.TARGET_COLOR_VAR), opacity: PREVIEW.GHOST_OPACITY })),
    );
    ghost.position.copy(to);
    group.add(ghost);

    const direction = to.clone().sub(from);
    const length = direction.length();
    if (length > 0) {
      const arrow = new THREE.ArrowHelper(
        direction.divideScalar(length),
        from,
        length,
        getCssColorHex(PREVIEW.ARROW_COLOR_VAR),
        Math.min(PREVIEW.ARROW_HEAD_LENGTH_M, length),
        PREVIEW.ARROW_HEAD_WIDTH_M,
      );
      overlayMaterial(arrow.line.material as THREE.Material);
      overlayMaterial(arrow.cone.material as THREE.Material);
      group.add(arrow);
    }

    enableOverlay(group);
    this.scene.add(group);
    this.group = group;
  }

  hide(): void {
    if (!this.group) return;
    this.scene.remove(this.group);
    this.group.traverse((child) => {
      if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
    });
    this.group = null;
  }

  dispose(): void {
    this.hide();
  }
}
