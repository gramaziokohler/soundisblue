/**
 * Scene scope helpers: what part of the model a scene is about (stateless, shared by the composer chips,
 * the scene card and the scenarist request).
 */

import type { DrawnArea } from '@/types/area-drawing';
import type { ScenarioConfig } from '@/types/analysis';
import type { ReceiverData } from '@/types/receiver';
import type { SceneCardScope, ScenaristScopePayload, ZoneOutline } from '@/types/sceneGroup';
import type { SceneScope } from '@/types/sceneWorkflow';
import { Vector3 } from 'three';
import { polygonArea2D, projectPolygonTo2D } from '@/lib/three/polygon-utils';
import { SCENE_SCOPE } from '@/utils/constants';
import { sceneViewpoint } from '@/utils/listenerViews';

/** A scope that covers the whole model. */
export function emptySceneScope(): SceneScope {
  return { objectIds: [], area: null };
}

export function isSceneScopeEmpty(scope: SceneScope): boolean {
  return scope.objectIds.length === 0 && scope.area === null;
}

function scopeLabel(objectCount: number, areaM2: number | null): string {
  if (areaM2 !== null) return `Area · ${Math.round(areaM2)} m²`;
  if (objectCount > 0) return `${objectCount} ${objectCount === 1 ? 'object' : 'objects'}`;
  return 'Whole model';
}

/** Label of the composer's "Where" chip: "Whole model", "3 objects" or "Area · 38 m²" (footprint, rounded). */
export function sceneScopeLabel(scope: SceneScope): string {
  return scopeLabel(scope.objectIds.length, scope.area ? polygonArea2D(scope.area.projectedVertices) : null);
}

/** "Where" of a scene card ("3 objects", "Area · 38 m²"); null for the whole model. */
export function cardScopeLabel(scope: SceneCardScope | undefined): string | null {
  if (!scope || (scope.objectIds.length === 0 && scope.area === null)) return null;
  return scopeLabel(scope.objectIds.length, scope.area ? polygonArea2D(scope.area.polygon) : null);
}

/**
 * A drawn area as a world outline (XY polygon, Z-up) from its WORLD vertex positions (`projectedVertices` are
 * plane-local U/V). It reaches `SCENE_SCOPE.AREA_HEIGHT_M` above its lowest vertex. An area drawn on a wall (XY
 * footprint under `MIN_FOOTPRINT_M2`) becomes its XY bounding rectangle grown by `WALL_MARGIN_M`.
 */
export function areaToOutline(area: DrawnArea): ZoneOutline {
  const positions = area.vertices.map((v) => v.position);
  const zMin = positions.length > 0 ? Math.min(...positions.map((p) => p[2])) : 0;
  const zRange = { z_min: zMin, z_max: zMin + SCENE_SCOPE.AREA_HEIGHT_M };
  const footprint = positions.map(([x, y]) => [x, y] as [number, number]);
  if (polygonArea2D(footprint) >= SCENE_SCOPE.MIN_FOOTPRINT_M2) return { polygon: footprint, ...zRange };

  const xs = footprint.map((p) => p[0]);
  const ys = footprint.map((p) => p[1]);
  const m = SCENE_SCOPE.WALL_MARGIN_M;
  const [x0, x1] = xs.length > 0 ? [Math.min(...xs) - m, Math.max(...xs) + m] : [-m, m];
  const [y0, y1] = ys.length > 0 ? [Math.min(...ys) - m, Math.max(...ys) + m] : [-m, m];
  return { polygon: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], ...zRange };
}

/** The composer scope as saved on the scene card; undefined for the whole model. */
export function toCardScope(scope: SceneScope): SceneCardScope | undefined {
  if (isSceneScopeEmpty(scope)) return undefined;
  return { objectIds: [...scope.objectIds], area: scope.area ? areaToOutline(scope.area) : null };
}

/**
 * `scope` of the `/api/scenarist` body: focus objects and area from the card, the photo viewpoint resolved now from
 * the linked listener (a removed listener gives none). Undefined when all is empty, so the body has no `scope` key.
 */
export function buildScenaristScope(
  card: Pick<ScenarioConfig, 'sceneScope' | 'viewpointListenerId'>,
  receivers: ReceiverData[],
): ScenaristScopePayload | undefined {
  const focusIds = card.sceneScope?.objectIds ?? [];
  const area = card.sceneScope?.area ?? null;
  const listener = card.viewpointListenerId ? receivers.find((r) => r.id === card.viewpointListenerId) : undefined;
  const viewpoint = listener ? sceneViewpoint(listener) : null;
  if (focusIds.length === 0 && area === null && viewpoint === null) return undefined;
  return { focus_ids: [...focusIds], area, viewpoint, zone: null };
}

const UP: [number, number, number] = [0, 0, 1];

/**
 * A world outline (zone area) as a flat `DrawnArea` at its floor height, so the area renderer of drawn areas
 * (`AreaDrawingManager.addCompletedArea`) can show it. `cardIndex` is the renderer key (a sentinel such as
 * `AREA_DRAWING.ZONE_HOVER_INDEX`, never a real card).
 */
export function outlineToDrawnArea(outline: ZoneOutline, cardIndex: number, displayName: string): DrawnArea {
  const z = outline.z_min;
  const positions = outline.polygon.map(([x, y]) => [x, y, z] as [number, number, number]);
  const origin = positions[0] ?? [0, 0, z];
  const n = Math.max(positions.length, 1);
  const centroid: [number, number, number] = [
    positions.reduce((s, p) => s + p[0], 0) / n,
    positions.reduce((s, p) => s + p[1], 0) / n,
    z,
  ];
  return {
    cardIndex,
    vertices: positions.map((position) => ({ position, normal: [...UP] as [number, number, number] })),
    planeOrigin: [...origin] as [number, number, number],
    planeNormal: [...UP],
    projectedVertices: projectPolygonTo2D(
      positions.map((p) => new Vector3(...p)),
      new Vector3(...UP),
      new Vector3(...origin),
    ),
    labelPosition: centroid,
    displayName,
  };
}
