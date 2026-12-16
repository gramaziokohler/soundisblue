/**
 * Where a surface sound marker sits on a large linked object, and which way its
 * dome faces, estimated from the objects' bounding box (no model raycast).
 *
 * Usage:
 * ```ts
 * const pos = pointOnBoxFace(box, seededRandom(soundId));
 * orientSurfaceMarker(markerGroup, box);
 * ```
 */

import * as THREE from 'three';

/**
 * Orient a marker whose surface normal is unknown (first placement, reload) from
 * the linked objects' bounding box: the normal is the box's thinnest axis (a
 * floor's up, a wall's face), pointing to the side of the box the marker is on.
 * A marker the drag handler snapped (`userData.surfaceSnapped`) keeps its normal.
 */
export function orientSurfaceMarker(group: THREE.Object3D, box: THREE.Box3 | undefined): void {
  if (group.userData.surfaceSnapped === true || !box || box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const axis = size.x <= size.y && size.x <= size.z ? 'x' : size.y <= size.z ? 'y' : 'z';
  const normal = new THREE.Vector3();
  normal[axis] = group.position[axis] < center[axis] ? -1 : 1;
  group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
}

/**
 * A point on the largest face of a box (the top of a floor, the face of a wall),
 * at a deterministic spot given by `rnd`: where a newly linked sound lands.
 */
export function pointOnBoxFace(box: THREE.Box3, rnd: () => number): [number, number, number] {
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const axis = size.x <= size.y && size.x <= size.z ? 0 : size.y <= size.z ? 1 : 2;
  const p = [
    center.x + (rnd() - 0.5) * size.x * 0.8,
    center.y + (rnd() - 0.5) * size.y * 0.8,
    center.z + (rnd() - 0.5) * size.z * 0.8,
  ] as [number, number, number];
  p[axis] = axis === 0 ? box.max.x : axis === 1 ? box.max.y : box.max.z;
  return p;
}
