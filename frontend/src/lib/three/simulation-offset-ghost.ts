/**
 * SimulationOffsetGhost
 *
 * Draws, for ONE linked sound the geometry check lifted off its surface, where the simulation puts it: a hollow
 * sphere at position + offset and a dashed line from the sound's live position (the marker on the surface) to it.
 * Drawn on top of the model (no depth test) and never intercepts clicks.
 *
 * Usage:
 * ```ts
 * const ghost = new SimulationOffsetGhost(viewer.getRenderer().scene);
 * ghost.show(soundPosition, simulatedPosition); // or ghost.clear()
 * ghost.dispose();
 * ```
 */

import * as THREE from 'three';
import { SIMULATION_OFFSET_GHOST } from '@/utils/constants';
import { getCssColorHex } from '@/utils/utils';

// Speckle renders custom objects only on ObjectLayers.OVERLAY (4).
const SPECKLE_OVERLAY_LAYER = 4;

function enableOverlay(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    child.layers.disableAll();
    child.layers.enable(0);
    child.layers.enable(SPECKLE_OVERLAY_LAYER);
    child.frustumCulled = false;
    child.renderOrder = SIMULATION_OFFSET_GHOST.RENDER_ORDER;
    child.raycast = () => undefined; // never intercept scene clicks
  });
}

export class SimulationOffsetGhost {
  private readonly scene: THREE.Scene;
  private group: THREE.Group | null = null;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }

  /** Draw the ghost at `simulated`, with a dashed leader from `from` (replaces a previous one). */
  show(from: THREE.Vector3, simulated: THREE.Vector3): void {
    this.clear();
    const color = getCssColorHex(SIMULATION_OFFSET_GHOST.COLOR_VAR);
    const common = { color, transparent: true, opacity: SIMULATION_OFFSET_GHOST.OPACITY, depthTest: false, depthWrite: false };

    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(
        SIMULATION_OFFSET_GHOST.RADIUS_M,
        SIMULATION_OFFSET_GHOST.SPHERE_SEGMENTS,
        SIMULATION_OFFSET_GHOST.SPHERE_SEGMENTS,
      ),
      new THREE.MeshBasicMaterial({ ...common, wireframe: true }),
    );
    sphere.position.copy(simulated);

    const leader = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([from, simulated]),
      new THREE.LineDashedMaterial({
        ...common,
        dashSize: SIMULATION_OFFSET_GHOST.DASH_SIZE_M,
        gapSize: SIMULATION_OFFSET_GHOST.GAP_SIZE_M,
      }),
    );
    leader.computeLineDistances();

    const group = new THREE.Group();
    group.name = 'simulation-offset-ghost';
    group.add(sphere, leader);
    enableOverlay(group);
    this.scene.add(group);
    this.group = group;
  }

  clear(): void {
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
    this.clear();
  }
}
