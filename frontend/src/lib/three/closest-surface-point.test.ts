import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { Viewer } from '@speckle/viewer';
import { closestSurfacePoint } from '@/lib/three/closest-surface-point';

/** One horizontal triangle at height z, as a BVH-backed object of the fake viewer. */
function floorObject(z: number, offset = 0) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, z, 10, 0, z, 0, 10, z], 3));
  // The fake BVH is in a local frame shifted by `offset` along x, like the viewer's re-centred BVHs.
  return {
    accelerationStructure: {
      geometry,
      transformInput: (v: THREE.Vector3) => v.setX(v.x - offset),
      transformOutput: (v: THREE.Vector3) => v.setX(v.x + offset),
      bvh: {
        closestPointToPoint: (p: THREE.Vector3) => {
          const point = new THREE.Vector3(Math.min(Math.max(p.x, 0), 10 - Math.max(p.y, 0)), Math.max(p.y, 0), z);
          return { point, distance: point.distanceTo(p), faceIndex: 0 };
        },
      },
    },
  };
}

function fakeViewer(objects: Record<string, ReturnType<typeof floorObject>>): Viewer {
  return {
    getWorldTree: () => ({
      getRenderTree: () => ({ getRenderViewsForNodeId: (id: string) => (objects[id] ? [id] : null) }),
    }),
    getRenderer: () => ({ getObject: (rv: string) => objects[rv] }),
  } as unknown as Viewer; // test double: only the members closestSurfacePoint reads
}

describe('closestSurfacePoint', () => {
  it('drops a point above a floor straight onto it, normal up', () => {
    const hit = closestSurfacePoint(fakeViewer({ floor: floorObject(0) }), ['floor'], new THREE.Vector3(2, 3, 5));
    expect(hit?.point.toArray()).toEqual([2, 3, 0]);
    expect(hit?.normal.z).toBeCloseTo(1);
    expect(hit?.distance).toBeCloseTo(5);
  });

  it('turns the normal towards a point below the surface', () => {
    const hit = closestSurfacePoint(fakeViewer({ floor: floorObject(0) }), ['floor'], new THREE.Vector3(2, 3, -1));
    expect(hit?.normal.z).toBeCloseTo(-1);
  });

  it('maps the local BVH frame back to world coordinates', () => {
    const hit = closestSurfacePoint(fakeViewer({ floor: floorObject(0, 100) }), ['floor'], new THREE.Vector3(102, 3, 1));
    expect(hit?.point.x).toBeCloseTo(102);
  });

  it('keeps the nearest of several linked objects', () => {
    const viewer = fakeViewer({ low: floorObject(0), high: floorObject(4) });
    const hit = closestSurfacePoint(viewer, ['low', 'high'], new THREE.Vector3(1, 1, 3));
    expect(hit?.point.z).toBe(4);
  });

  it('returns null when no linked object has geometry', () => {
    expect(closestSurfacePoint(fakeViewer({}), ['missing'], new THREE.Vector3())).toBeNull();
  });
});
