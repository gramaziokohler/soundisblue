'use client';

/** Body of a grid listener card with the shared surface grid editor and saved-view controls. */

import { useCallback } from 'react';
import { HoverTip } from '@/components/ui/HoverTip';
import { FpsLockedNotice } from './FpsLockedNotice';
import { SurfaceGridEditor } from './SurfaceGridEditor';
import { GRID_LISTENER_CONFIG } from '@/utils/constants';
import { useGridListenersStore } from '@/store';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
import { RefreshIcon } from '@/components/ui/Icon';
import { savedViewCount } from '@/utils/listenerViews';
import type { GridListenerData } from '@/types/receiver';

type BBox = { min: [number, number, number]; max: [number, number, number] };

interface GridListenerContentProps {
  grid: GridListenerData;
  color: string;
  onComputeBounds: (objectIds: string[]) => BBox | null;
  /** Grid powered (its points shown in the viewer). */
  isPowered: boolean;
  /** Viewer locked in the FPS view of one of this grid's points. */
  isInFPS: boolean;
  /** Power the grid on (no-op when already powered). */
  onPowerOn: () => void;
}

/**
 * GridListenerContent Component
 *
 * Grid listener card body: the shared surface editor (boundary, spacing, offset)
 * writing to the grid listeners store.
 */
export function GridListenerContent({
  grid,
  color,
  onComputeBounds,
  isPowered,
  isInFPS,
  onPowerOn,
}: GridListenerContentProps) {
  const onUpdate = useCallback(
    (updates: Partial<Omit<GridListenerData, 'id'>>) => useGridListenersStore.getState().updateGridListener(grid.id, updates),
    [grid.id],
  );
  const onSetBounds = useCallback(
    (ids: string[], bbox: BBox) => useGridListenersStore.getState().setGridListenerBounds(grid.id, ids, bbox),
    [grid.id],
  );
  const savedViews = savedViewCount(grid);
  // Forget every point's saved view; standing on one of them, the camera also turns back (as a listener's reset)
  const resetOrientations = useCallback(() => {
    useGridListenersStore.getState().resetGridPointOrientations(grid.id);
    const { coordinator, currentCameraOrientation: live } = useSpeckleEngineStore.getState();
    if (isInFPS && coordinator?.isFirstPersonMode()) coordinator.rotateFirstPersonView(-live.yaw, -live.pitch, -live.roll);
  }, [grid.id, isInFPS]);

  return (
    <div className="card-stack">
      {isInFPS && <FpsLockedNotice />}
      <SurfaceGridEditor
        grid={grid}
        color={color}
        onComputeBounds={onComputeBounds}
        isPowered={isPowered}
        onPowerOn={onPowerOn}
        onUpdate={onUpdate}
        onSetBounds={onSetBounds}
        undoStoreId="gridListeners"
        defaultSpacing={GRID_LISTENER_CONFIG.DEFAULT_X_SPACING}
        pointNoun="listener point"
      />
      {grid.points.length > 0 && (
        <div className="flex items-center gap-1.5">
          <span className="flex-1 text-[10px] text-secondary-hover">
            {savedViews === 0 ? 'No saved orientations' : `${savedViews} saved orientation${savedViews !== 1 ? 's' : ''}`}
          </span>
          <HoverTip label="Reset every point's orientation to default">
            <button
              type="button"
              onClick={resetOrientations}
              disabled={savedViews === 0}
              className="shrink-0 flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] transition-colors hover:opacity-80 cursor-pointer disabled:opacity-40 disabled:cursor-default"
              style={{ borderColor: `color-mix(in srgb, ${color} 35%, transparent)`, color }}
            >
              <RefreshIcon size="0.625rem" />
              Reset orientations
            </button>
          </HoverTip>
        </div>
      )}
    </div>
  );
}
