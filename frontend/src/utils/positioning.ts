/**
 * Sound Positioning Utilities
 *
 * Helper functions for calculating sound positions in 3D space.
 * Extracted from useSoundGeneration.ts to reduce duplication.
 */

import * as THREE from 'three';
import type { DrawnArea } from "@/types/area-drawing";
import {
  AREA_DRAWING,
  SIMPLE_MODE,
} from "@/utils/constants";
import {
  randomPointInPolygon2D,
  unprojectPoint2DTo3D,
  chooseProjectionAxes,
  computePolygonBounds,
} from "@/lib/three/polygon-utils";

/**
 * Geometry bounding box
 */
export interface GeometryBounds {
  min: [number, number, number];
  max: [number, number, number];
}

/**
 * Generate random 3D positions within a drawn polygon area.
 *
 * Uses rejection sampling in the 2D projected polygon, then unprojects
 * back to 3D at planeOrigin.z + hearingHeight (Z-up convention).
 *
 * @param area - Drawn polygon area with projected 2D vertices
 * @param count - Number of positions to generate
 * @param hearingHeight - Height above the polygon plane (default 1.5m)
 * @returns Array of [x, y, z] positions
 */
export function generatePositionsInArea(
  area: DrawnArea,
  count: number,
  hearingHeight: number = AREA_DRAWING.HEARING_HEIGHT
): [number, number, number][] {
  const polygon2D = area.projectedVertices;
  if (polygon2D.length < 3) return [];

  const planeOrigin = new THREE.Vector3(...area.planeOrigin);
  const planeNormal = new THREE.Vector3(...area.planeNormal);
  const axes = chooseProjectionAxes(planeNormal);
  const bounds = computePolygonBounds(polygon2D);

  const positions: [number, number, number][] = [];
  for (let i = 0; i < count; i++) {
    const pt2D = randomPointInPolygon2D(polygon2D, bounds);
    const pt3D = unprojectPoint2DTo3D(pt2D, planeOrigin, planeNormal, axes);

    // Apply hearing height along Z (Z-up convention)
    positions.push([pt3D.x, pt3D.y, pt3D.z + hearingHeight]);
  }

  return positions;
}

/**
 * Distribute random positions across a bounding box footprint (Z-up).
 *
 * Sounds are placed at `hearingHeight` above the model floor (min Z), within
 * the box's X/Y extent. Used when a text-based card has no drawn area — the
 * model bounding box is the placement region.
 *
 * @param bounds - Model bounding box
 * @param count - Number of positions to generate
 * @param hearingHeight - Height above the floor (default 1.5m)
 * @returns Array of [x, y, z] positions
 */
export function generatePositionsInBounds(
  bounds: GeometryBounds,
  count: number,
  hearingHeight: number = AREA_DRAWING.HEARING_HEIGHT,
): [number, number, number][] {
  const [minX, minY, minZ] = bounds.min;
  const [maxX, maxY, maxZ] = bounds.max;
  const dx = Math.max(0, maxX - minX);
  const dy = Math.max(0, maxY - minY);
  const z = Math.min(maxZ, minZ + hearingHeight);

  const positions: [number, number, number][] = [];
  for (let i = 0; i < count; i++) {
    positions.push([minX + Math.random() * dx, minY + Math.random() * dy, z]);
  }
  return positions;
}

/**
 * Positions for sources placed together around the model centre (Z-up).
 *
 * One source sits on the centre of the box footprint; several go evenly on a
 * circle around it, `SOURCE_SPREAD_RATIO` of the smaller side wide (at most
 * `SOURCE_SPREAD_MAX_M`), so none starts inside another. All at `hearingHeight`
 * above the floor (min Z). Without bounds the origin is the centre.
 *
 * @param bounds - Room / model bounding box, or null
 * @param count - Number of sources
 * @param hearingHeight - Height above the floor (default 1.5 m)
 */
export function positionsAroundCentre(
  bounds: GeometryBounds | null,
  count: number,
  hearingHeight: number = AREA_DRAWING.HEARING_HEIGHT,
): [number, number, number][] {
  const min = bounds?.min ?? [0, 0, 0];
  const max = bounds?.max ?? [0, 0, hearingHeight];
  const cx = (min[0] + max[0]) / 2;
  const cy = (min[1] + max[1]) / 2;
  const z = Math.min(max[2], min[2] + hearingHeight);
  if (count <= 1) return count === 1 ? [[cx, cy, z]] : [];

  const side = Math.min(Math.max(0, max[0] - min[0]), Math.max(0, max[1] - min[1]));
  const radius = bounds
    ? Math.min(SIMPLE_MODE.SOURCE_SPREAD_MAX_M, side * SIMPLE_MODE.SOURCE_SPREAD_RATIO)
    : SIMPLE_MODE.SOURCE_SPREAD_MAX_M;
  return Array.from({ length: count }, (_, i) => {
    const angle = (2 * Math.PI * i) / count;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle), z];
  });
}
