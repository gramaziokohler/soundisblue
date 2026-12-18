/** Hook for dragging DAW track heads onto a sound-group header (moves the tracks' sound cards into that group). */

import { useCallback, useEffect, useRef, useState } from 'react';
import { dropSoundsOnSceneGroupAt, sceneGroupDropTargetAt } from '@/utils/sceneGroupActions';
import { DAW } from '@/utils/constants';

interface UseDawTrackGroupDragResult {
  /** Header under the pointer while a track head is dragged (`${usageIndex}:${groupId}`), else null. */
  dropTargetId: string | null;
  /** Track head pointer-down: a drag past the threshold ends with a drop on the group header under the pointer. */
  beginTrackGroupDrag: (e: React.PointerEvent<HTMLElement>, cardIndices: number[]) => void;
}

/** Id `dropTargetId` uses for a header. */
export function dawGroupDropId(usageIndex: number, groupId: string): string {
  return `${usageIndex}:${groupId}`;
}

/**
 * A plain click on the head is untouched (it focuses the sound): the drag only starts after
 * `DAW.GROUP_DRAG_THRESHOLD_PX` of travel. The release is listened for on `window` (capture), so a release
 * outside the dock or a lost capture still ends the gesture. One `setSoundSceneGroup` = one undo step.
 *
 * Usage:
 * ```ts
 * const { dropTargetId, beginTrackGroupDrag } = useDawTrackGroupDrag();
 * <DAWTrackHead onHeadPointerDown={(e) => beginTrackGroupDrag(e, [cardIndex])} />
 * ```
 */
export function useDawTrackGroupDrag(): UseDawTrackGroupDragResult {
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const beginTrackGroupDrag = useCallback((e: React.PointerEvent<HTMLElement>, cardIndices: number[]) => {
    if (e.button !== 0 || cardIndices.length === 0) return;
    if ((e.target as HTMLElement).closest('button, input, select, textarea, a')) return;
    cleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;

    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) < DAW.GROUP_DRAG_THRESHOLD_PX) return;
      dragging = true;
      document.body.style.cursor = 'grabbing';
      const target = sceneGroupDropTargetAt(ev.clientX, ev.clientY);
      setDropTargetId(target ? dawGroupDropId(target.usageIndex, target.groupId) : null);
    };
    const finish = (ev: PointerEvent) => {
      const wasDragging = dragging;
      cleanup();
      if (wasDragging && ev.type === 'pointerup') dropSoundsOnSceneGroupAt(ev.clientX, ev.clientY, cardIndices);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      if (dragging) document.body.style.cursor = '';
      setDropTargetId(null);
      cleanupRef.current = null;
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    cleanupRef.current = cleanup;
  }, []);

  return { dropTargetId, beginTrackGroupDrag };
}
