/**
 * Closest point on a set of model objects to a point in space, with the surface
 * normal there: the "magnet" that keeps a sound linked to an object on that
 * object while it is moved freely (3D gizmo, rotation, multi-selection).
 *
 * Uses the per-object BVH the viewer already keeps for raycasting
 * (`renderer.getObject(renderView).accelerationStructure`). That BVH is built in
 * a re-centred local frame, so the query point goes through `transformInput`
 * and the answer back through `transformOutput`.
 *
 * Usage:
 * ```ts
 * const hit = closestSurfacePoint(viewer, linkedObjectIds, ghostPosition);
 * if (hit) marker.position.copy(hit.point);
 * ```
 */

import * as THREE from 'three';
import type { Viewer } from '@speckle/viewer';

/** A point on a surface, its outward normal (towards the query point) and its distance to the query. */
export interface SurfacePoint {
  point: THREE.Vector3;
  normal: THREE.Vector3;
  distance: number;
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();

/** Local-frame normal of triangle `faceIndex` of an (indexed or not) geometry. */
function faceNormal(geometry: THREE.BufferGeometry, faceIndex: number, target: THREE.Vector3): THREE.Vector3 | null {
  const pos = geometry.getAttribute('position');
  if (!pos) return null;
  const index = geometry.getIndex();
  const i0 = index ? index.getX(faceIndex * 3) : faceIndex * 3;
  const i1 = index ? index.getX(faceIndex * 3 + 1) : faceIndex * 3 + 1;
  const i2 = index ? index.getX(faceIndex * 3 + 2) : faceIndex * 3 + 2;
  _a.fromBufferAttribute(pos, i0);
  _b.fromBufferAttribute(pos, i1);
  _c.fromBufferAttribute(pos, i2);
  return THREE.Triangle.getNormal(_a, _b, _c, target);
}

/**
 * The closest point to `query` on any of `objectIds` (world-tree ids; host ids are
 * resolved to their display meshes), or null when none has geometry loaded.
 */
export function closestSurfacePoint(
  viewer: Viewer,
  objectIds: readonly string[],
  query: THREE.Vector3,
): SurfacePoint | null {
  const renderer = viewer.getRenderer();
  const renderTree = viewer.getWorldTree()?.getRenderTree();
  if (!renderTree) return null;

  let best: SurfacePoint | null = null;
  for (const id of objectIds) {
    let renderViews: ReturnType<typeof renderTree.getRenderViewsForNodeId> = null;
    try {
      renderViews = renderTree.getRenderViewsForNodeId(id);
    } catch {
      renderViews = null;
    }
    for (const rv of renderViews ?? []) {
      const structure = renderer.getObject(rv)?.accelerationStructure;
      if (!structure) continue;
      const local = structure.transformInput(query.clone());
      const hit = structure.bvh.closestPointToPoint(local);
      if (!hit) continue;

      const point = structure.transformOutput(hit.point.clone());
      const distance = point.distanceTo(query);
      if (best && distance >= best.distance) continue;

      // The normal goes through the same local → world mapping as a second point.
      const localNormal = faceNormal(structure.geometry, hit.faceIndex, new THREE.Vector3());
      let normal = new THREE.Vector3(0, 0, 1);
      if (localNormal) {
        const tip = structure.transformOutput(hit.point.clone().add(localNormal));
        normal = tip.sub(point).normalize();
      }
      // Face the side the query is on (a floor's top when the query is above it).
      if (distance > 1e-6 && normal.dot(_a.copy(query).sub(point)) < 0) normal.negate();
      best = { point, normal, distance };
    }
  }
  return best;
}
