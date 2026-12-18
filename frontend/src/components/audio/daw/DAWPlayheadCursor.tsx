'use client';

/** Vertical playback cursor line of the DAW timeline, the only element that follows the live playhead each frame. */

import { useTransportTimeStore } from '@/store';

interface DAWPlayheadCursorProps {
  pxPerSecond: number;
  /** Width (px) of the sticky track-name column the timeline starts after. */
  headWidth: number;
}

/**
 * The DAW playback cursor. The only timeline element that subscribes to the
 * live playhead every frame, so playback re-renders this line rather than the
 * whole dock / scene. Offset by the head column's width like the ruler, so it never renders
 * under the sticky head column.
 */
export function DAWPlayheadCursor({ pxPerSecond, headWidth }: DAWPlayheadCursorProps) {
  const currentTimeMs = useTransportTimeStore((s) => s.currentTimeMs);
  const left = headWidth + (currentTimeMs / 1000) * pxPerSecond;
  return (
    <div
      style={{
        position: 'absolute', top: 0, left: `${left}px`, width: '2px', bottom: 0,
        backgroundColor: 'var(--color-primary)', opacity: 0.85, zIndex: 50, pointerEvents: 'none',
        boxShadow: '0 0 4px var(--color-primary)',
      }}
    />
  );
}
