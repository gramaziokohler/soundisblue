'use client';

/** Hook returning the bounding box of the acoustic region, falling back to the whole model bounds. */

import { useMemo } from 'react';
import { useAcousticLayerStore, useModelStore } from '@/store';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
import { manifestBounds } from '@/lib/model/model-bounds';
import { computeSpeckleObjectsBounds } from '@/lib/three/speckle-object-bounds';

export interface AcousticRegionBounds {
  min: [number, number, number];
  max: [number, number, number];
}

/**
 * Bounding box of the acoustic region (the geometry the simulation actually runs on). Falls back
 * to the whole model — viewer World box, then the manifest's object boxes — when
 * no region is resolved yet or the region is the whole model. `isAcousticLayer` tells which.
 */
export function useAcousticRegionBounds(): { bounds: AcousticRegionBounds | null; isAcousticLayer: boolean } {
  const viewer = useSpeckleEngineStore((s) => s.viewer);
  const resonanceRoomBoxes = useSpeckleEngineStore((s) => s.resonanceRoomBoxes);
  const manifest = useModelStore((s) => s.manifest);
  const acousticGeometryIds = useAcousticLayerStore((s) => s.selectedAcousticGeometryIds);
  const isWholeModel = useAcousticLayerStore((s) => s.isWholeModel);
  const acousticBounds = useMemo(
    () => (isWholeModel ? null : computeSpeckleObjectsBounds(viewer, acousticGeometryIds)),
    [viewer, acousticGeometryIds, isWholeModel]
  );
  // World box is read every render (cheap) since it fills asynchronously after load.
  const bounds =
    acousticBounds ??
    ((viewer && resonanceRoomBoxes?.calculateBoundsFromSpeckleBatches(viewer)) || manifestBounds(manifest));
  return { bounds: bounds ?? null, isAcousticLayer: !!acousticBounds };
}
