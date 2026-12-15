/** Axis-aligned box of a model in the frame the viewer renders: metres, Z up. */

import type { ModelManifest } from '@/types';

export interface ModelBounds {
  min: [number, number, number];
  max: [number, number, number];
}

/** Values of an object `bbox`: min x, y, z, then max x, y, z. */
const BBOX_LENGTH = 6;
const MAX_OFFSET = 3;

// A manifest is replaced, never mutated, on a new revision; callers ask in loops.
const boundsByManifest = new WeakMap<ModelManifest, ModelBounds | null>();

function computeBounds(manifest: ModelManifest): ModelBounds | null {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let found = false;
  for (const object of manifest.objects) {
    const bbox = object.bbox;
    if (!bbox || bbox.length < BBOX_LENGTH || !bbox.every(Number.isFinite)) continue;
    found = true;
    for (let axis = 0; axis < MAX_OFFSET; axis++) {
      min[axis] = Math.min(min[axis], bbox[axis]);
      max[axis] = Math.max(max[axis], bbox[axis + MAX_OFFSET]);
    }
  }
  return found ? { min, max } : null;
}

/** Union of every object's `bbox`. Null with no manifest, or no object that has one. Same object back per manifest. */
export function manifestBounds(manifest: ModelManifest | null): ModelBounds | null {
  if (!manifest) return null;
  if (!boundsByManifest.has(manifest)) boundsByManifest.set(manifest, computeBounds(manifest));
  return boundsByManifest.get(manifest) ?? null;
}
