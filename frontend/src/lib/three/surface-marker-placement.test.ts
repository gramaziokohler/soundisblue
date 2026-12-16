import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { orientSurfaceMarker, pointOnBoxFace } from '@/lib/three/surface-marker-placement';

const constant = (v: number) => () => v;
const up = new THREE.Vector3(0, 0, 1);

/** Local +Z of a marker (its surface normal) in world space. */
function markerNormal(group: THREE.Object3D): THREE.Vector3 {
  return up.clone().applyQuaternion(group.quaternion);
}

describe('pointOnBoxFace', () => {
  it('puts a floor sound on the top face', () => {
    const floor = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(18, 12, 0.3));
    const [x, y, z] = pointOnBoxFace(floor, constant(0.75));
    expect(z).toBe(0.3);
    expect(x).toBeCloseTo(9 + 0.25 * 18 * 0.8);
    expect(y).toBeCloseTo(6 + 0.25 * 12 * 0.8);
  });

  it('puts a wall sound on its face, not inside it', () => {
    const wall = new THREE.Box3(new THREE.Vector3(5, 0, 0), new THREE.Vector3(5.2, 8, 3));
    const [x] = pointOnBoxFace(wall, constant(0.5));
    expect(x).toBe(5.2);
  });
});

describe('orientSurfaceMarker', () => {
  it('points a floor marker up', () => {
    const floor = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(18, 12, 0.3));
    const group = new THREE.Group();
    group.position.set(4, 4, 0.3);
    orientSurfaceMarker(group, floor);
    expect(markerNormal(group).z).toBeCloseTo(1);
  });

  it('points a wall marker out of the side it sits on', () => {
    const wall = new THREE.Box3(new THREE.Vector3(5, 0, 0), new THREE.Vector3(5.2, 8, 3));
    const group = new THREE.Group();
    group.position.set(5, 2, 1);
    orientSurfaceMarker(group, wall);
    expect(markerNormal(group).x).toBeCloseTo(-1);
  });

  it('keeps the normal of a marker snapped to the real surface', () => {
    const floor = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(18, 12, 0.3));
    const group = new THREE.Group();
    group.quaternion.setFromUnitVectors(up, new THREE.Vector3(0, 1, 0));
    group.userData.surfaceSnapped = true;
    orientSurfaceMarker(group, floor);
    expect(markerNormal(group).y).toBeCloseTo(1);
  });
});
