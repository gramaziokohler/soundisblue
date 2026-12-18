/**
 * Scene scope helpers: what part of the model a scene is about (stateless, shared by the composer chips).
 */

import type { SceneScope } from '@/types/sceneWorkflow';
import { polygonArea2D } from '@/lib/three/polygon-utils';

/** A scope that covers the whole model. */
export function emptySceneScope(): SceneScope {
  return { objectIds: [], area: null };
}

export function isSceneScopeEmpty(scope: SceneScope): boolean {
  return scope.objectIds.length === 0 && scope.area === null;
}

/** Label of the composer's "Where" chip: "Whole model", "3 objects" or "Area · 38 m²" (footprint, rounded). */
export function sceneScopeLabel(scope: SceneScope): string {
  if (scope.area) return `Area · ${Math.round(polygonArea2D(scope.area.projectedVertices))} m²`;
  const count = scope.objectIds.length;
  if (count > 0) return `${count} ${count === 1 ? 'object' : 'objects'}`;
  return 'Whole model';
}
