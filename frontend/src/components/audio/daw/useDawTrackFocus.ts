/** Hook that syncs the shared sound focus with DAW tracks: highlights the focused track, scrolls it into view and focuses on click. */

import { useCallback, useEffect, useRef } from 'react';
import { useUIStore } from '@/store';
import { DAW } from '@/utils/constants';
import { scrollIntoContainer } from '@/utils/scrollIntoContainer';
import { expandSceneGroupOfCard } from '@/utils/sceneGroupActions';

interface UseDawTrackFocusResult {
  /** Card index of the focused sound (its track is highlighted), or null. */
  focusedIndex: number | null;
  /** Ref callback for a track row, keyed by card index. */
  registerRow: (configIdx: number | undefined) => (el: HTMLDivElement | null) => void;
  /** A track (name or clip) was clicked: focus its sound. */
  /** `entityNodeId` singles out one of the sound's linked entities (a clicked clip). */
  focusTrack: (configIdx: number, entityNodeId?: string) => void;
}

/**
 * DAW side of the shared sound focus (`uiStore.soundFocus`):
 * - the focused sound's track is highlighted;
 * - a focus from the 3D scene or a sound card scrolls its track into view, below the
 *   sticky ruler. So does an existing focus when the dock mounts (expanded after the click);
 *   a track of a collapsed sound group first expands its group, and scrolls once its row has mounted;
 * - a track click focuses its sound (source `'daw'`), so the sphere and an open card follow.
 *   It never opens the scene panel / sidebar.
 *
 * Usage:
 * ```tsx
 * const { focusedIndex, registerRow, focusTrack } = useDawTrackFocus();
 * <div ref={registerRow(configIdx)}>…</div>
 * ```
 */
function scrollToRow(row: HTMLDivElement): void {
  scrollIntoContainer(row, { align: 'nearest', offset: DAW.RULER_HEIGHT });
}

export function useDawTrackFocus(): UseDawTrackFocusResult {
  const soundFocus = useUIStore((s) => s.soundFocus);
  const rowsRef = useRef(new Map<number, HTMLDivElement>());
  const refCallbacks = useRef(new Map<number, (el: HTMLDivElement | null) => void>());
  const scrolledVersionRef = useRef<number | null>(null);
  // Focused card whose row is not mounted yet (its group was collapsed): scrolled to when the row mounts.
  const pendingScrollRef = useRef<number | null>(null);

  const registerRow = useCallback((configIdx: number | undefined) => {
    if (configIdx === undefined) return () => {};
    let cb = refCallbacks.current.get(configIdx);
    if (!cb) {
      cb = (el: HTMLDivElement | null) => {
        if (el) rowsRef.current.set(configIdx, el);
        else rowsRef.current.delete(configIdx);
        if (el && pendingScrollRef.current === configIdx) {
          pendingScrollRef.current = null;
          scrollToRow(el);
        }
      };
      refCallbacks.current.set(configIdx, cb);
    }
    return cb;
  }, []);

  useEffect(() => {
    if (!soundFocus || scrolledVersionRef.current === soundFocus.version) return;
    const isMount = scrolledVersionRef.current === null;
    scrolledVersionRef.current = soundFocus.version;
    if (soundFocus.source === 'daw' && !isMount) return; // the user's own click is in view
    const row = rowsRef.current.get(soundFocus.index);
    if (row) { pendingScrollRef.current = null; scrollToRow(row); return; }
    pendingScrollRef.current = soundFocus.index;
    expandSceneGroupOfCard(soundFocus.index);
  }, [soundFocus?.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const focusTrack = useCallback((configIdx: number, entityNodeId?: string) => {
    useUIStore.getState().focusSound(configIdx, 'daw', false, entityNodeId);
  }, []);

  return { focusedIndex: soundFocus?.index ?? null, registerRow, focusTrack };
}
