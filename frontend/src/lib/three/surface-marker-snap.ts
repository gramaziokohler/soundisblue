/**
 * Keeps a surface sound marker (a sound linked to model objects) on its objects
 * while it moves:
 * - `magnetMarkerToSurface`: the closest point of the objects to a free point
 *   (the 3D gizmo's ghost, a rotated or multi-selected position). Works through
 *   walls and off the object's edge, since it needs no line of sight.
 * - `snapMarkerUnderCursor`: the point of the objects under the cursor (direct
 *   drag of the dome or its label).
 * Both place the marker slightly above the surface and turn its dome along the
 * surface normal. `SurfaceMarkerTether` draws the dashed line from the gizmo's
 * ghost to the snapped dome during a gizmo drag.
 *
 * Usage:
 * ```ts
 * if (!magnetMarkerToSurface(viewer, marker, anchor.position)) marker.position.copy(previous);
 * snapMarkerUnderCursor(viewer, marker, ndc);
 * ```
 */

import * as THREE from 'three';
import type { Viewer } from '@speckle/viewer';
import { ObjectLayers } from '@speckle/viewer';
import { closestSurfacePoint } from '@/lib/three/closest-surface-point';
import { getCssColorHex } from '@/utils/utils';

/** Lift off the surface (metres) so the dome and its patch never z-fight it. */
const SURFACE_LIFT_M = 0.01;
const UP = new THREE.Vector3(0, 0, 1);

export function isSurfaceMarker(object: THREE.Object3D): boolean {
  return object.userData?.isSurfaceMarker === true;
}

function linkedObjectIds(object: THREE.Object3D): string[] {
  return (object.userData?.surfaceObjectIds as string[] | undefined) ?? [];
}

function placeOnSurface(object: THREE.Object3D, point: THREE.Vector3, normal: THREE.Vector3): void {
  object.position.copy(point).addScaledVector(normal, SURFACE_LIFT_M);
  object.quaternion.setFromUnitVectors(UP, normal);
  // The dome follows the real surface normal now: keep it over box-based guesses.
  object.userData.surfaceSnapped = true;
}

/**
 * Move a marker to the point of its linked objects closest to `query`.
 * @returns false when the objects have no geometry loaded (the marker is left as is).
 */
export function magnetMarkerToSurface(viewer: Viewer, object: THREE.Object3D, query: THREE.Vector3): boolean {
  const hit = closestSurfacePoint(viewer, linkedObjectIds(object), query);
  if (!hit) return false;
  placeOnSurface(object, hit.point, hit.normal);
  return true;
}

/**
 * Expand linked ids to the render-space ids the intersection raycaster reports
 * (`renderView.renderData.id`): a linked host id (e.g. a BIM element) keeps its
 * geometry on descendant display meshes, which are what a ray hits.
 */
function collectAllowedRenderIds(viewer: Viewer, object: THREE.Object3D): Set<string> {
  const ids = linkedObjectIds(object);
  const allowed = new Set<string>(ids);
  try {
    const renderTree = viewer.getWorldTree()?.getRenderTree();
    for (const id of ids) {
      for (const rv of renderTree?.getRenderViewsForNodeId(id) ?? []) {
        const renderData = rv.renderData as { id?: string; subtreeId?: string | number };
        if (renderData.id) allowed.add(renderData.id);
        if (renderData.subtreeId !== undefined) allowed.add(String(renderData.subtreeId));
      }
    }
  } catch {
    // Fall back to the raw linked ids.
  }
  return allowed;
}

/**
 * Move a marker to the point of its linked objects under the cursor (`ndc`).
 * Other objects in front are looked through.
 * @returns false when the cursor is not over the linked objects (the marker stays).
 */
export function snapMarkerUnderCursor(viewer: Viewer, object: THREE.Object3D, ndc: THREE.Vector2): boolean {
  const allowed = collectAllowedRenderIds(viewer, object);
  if (allowed.size === 0) return false;
  const renderer = viewer.getRenderer();
  const camera = renderer.renderingCamera;
  if (!camera) return false;

  let hits: ReturnType<typeof renderer.intersections.intersect> = null;
  try {
    hits = renderer.intersections.intersect(renderer.scene, camera, ndc, ObjectLayers.STREAM_CONTENT_MESH, false);
  } catch {
    return false;
  }

  for (const hit of hits ?? []) {
    let objId: string | undefined;
    try {
      objId = (renderer.renderViewFromIntersection(hit)?.[0]?.renderData as { id?: string } | undefined)?.id;
    } catch {
      objId = undefined;
    }
    if (!objId || !allowed.has(objId)) continue;
    const normal = hit.face?.normal
      ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize()
      : UP.clone();
    // Face the camera's side of a thin or double-sided surface.
    if (normal.dot(camera.position.clone().sub(hit.point)) < 0) normal.negate();
    placeOnSurface(object, hit.point, normal);
    return true;
  }
  return false;
}

/** Dashed line from the gizmo's free ghost point to the snapped dome during a gizmo drag. */
export class SurfaceMarkerTether {
  private line: THREE.Line;

  constructor(scene: THREE.Scene) {
    const geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    this.line = new THREE.Line(
      geometry,
      new THREE.LineDashedMaterial({
        color: getCssColorHex('--color-primary'),
        dashSize: 0.08,
        gapSize: 0.06,
        depthTest: false,
        transparent: true,
      }),
    );
    this.line.visible = false;
    this.line.renderOrder = 1002;
    this.line.frustumCulled = false;
    this.line.layers.set(ObjectLayers.PROPS);
    scene.add(this.line);
  }

  /** Show the tether from `from` (ghost) to `to` (dome); hidden when they meet. */
  public show(from: THREE.Vector3, to: THREE.Vector3): void {
    const pos = this.line.geometry.getAttribute('position') as THREE.BufferAttribute;
    pos.setXYZ(0, from.x, from.y, from.z);
    pos.setXYZ(1, to.x, to.y, to.z);
    pos.needsUpdate = true;
    this.line.geometry.computeBoundingSphere();
    this.line.computeLineDistances();
    this.line.visible = from.distanceTo(to) > SURFACE_LIFT_M * 2;
  }

  public hide(): void {
    this.line.visible = false;
  }

  public dispose(): void {
    this.line.parent?.remove(this.line);
    this.line.geometry.dispose();
    (this.line.material as THREE.Material).dispose();
  }
}
