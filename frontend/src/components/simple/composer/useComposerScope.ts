'use client';

/** Hook that runs the composer's "where" phases in the viewer: picking objects or drawing an area, and keeps the scope in step. */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAreaDrawingStore, useSpeckleStore } from '@/store';
import { useObjectSelectionPhase } from '@/hooks/useObjectSelectionPhase';
import type { SceneScope } from '@/types/sceneWorkflow';
import { AREA_DRAWING } from '@/utils/constants';
import { emptySceneScope } from '@/utils/sceneScope';

export interface ComposerScopeControls {
  /** The user is picking objects in the viewer. */
  picking: boolean;
  /** The user is drawing the scope area in the viewer. */
  drawing: boolean;
  pickedCount: number;
  startPick: () => void;
  confirmPick: () => void;
  cancelPick: () => void;
  startDraw: () => void;
  confirmDraw: () => void;
  cancelDraw: () => void;
  /** Back to the whole model: ends any phase and removes the area from the 3D view. */
  clear: () => void;
}

const removeDraftArea = () => useAreaDrawingStore.getState().removeArea(AREA_DRAWING.COMPOSER_DRAFT_INDEX);

/** Leave drawing mode only when it is the composer's own drawing (a grid listener may be drawing). */
function cancelComposerDrawing(): void {
  const area = useAreaDrawingStore.getState();
  if (area.isDrawing && area.drawingComposerDraft) area.cancelDrawing();
}

/**
 * Picked objects come from the viewer's multi-selection (`useObjectSelectionPhase`, as for grid listeners); the
 * drawn polygon lives in the area store under the composer's draft key (`AREA_DRAWING.COMPOSER_DRAFT_INDEX`) and is
 * read back into `scope.area`. The two are exclusive: choosing one drops the other.
 */
export function useComposerScope(scope: SceneScope, setScope: (scope: SceneScope) => void): ComposerScopeControls {
  const [picking, setPicking] = useState(false);
  const drawing = useAreaDrawingStore((s) => s.isDrawing && s.drawingComposerDraft);
  const draftArea = useAreaDrawingStore((s) => s.drawnAreas.get(AREA_DRAWING.COMPOSER_DRAFT_INDEX) ?? null);
  const setScopeRef = useRef(setScope);
  setScopeRef.current = setScope;
  const pickingRef = useRef(picking);
  pickingRef.current = picking;

  // The area store holds the polygon (the viewer writes it there): follow it, also when it is undone or removed.
  useEffect(() => {
    if (scope.area === draftArea) return;
    setScopeRef.current(draftArea ? { objectIds: [], area: draftArea } : { ...scope, area: null });
  }, [draftArea, scope]);

  const endPicking = useCallback(() => {
    setPicking(false);
    useAreaDrawingStore.getState().setComposerScopePicking(false);
  }, []);

  const { selectedObjectIds, startSelecting, commit, cancel } = useObjectSelectionPhase({
    active: picking,
    hasConfirmedSelection: false,
    // The composer's textarea keeps Enter for sending while the user types.
    ignoreTyping: true,
    onCommit: (ids) => {
      setScopeRef.current({ objectIds: ids, area: null });
      useSpeckleStore.getState().clearViewerSelection();
      endPicking();
      return true;
    },
    onEscape: endPicking,
  });

  // The hook's cancel also clears the viewer selection: only while this composer is picking.
  const cancelPicking = useCallback(() => {
    if (!pickingRef.current) return;
    cancel();
    endPicking();
  }, [cancel, endPicking]);

  const startPick = useCallback(() => {
    cancelComposerDrawing();
    removeDraftArea();
    setScopeRef.current(emptySceneScope());
    setPicking(true);
    useAreaDrawingStore.getState().setComposerScopePicking(true);
    startSelecting();
  }, [startSelecting]);

  const startDraw = useCallback(() => {
    cancelPicking();
    removeDraftArea();
    setScopeRef.current(emptySceneScope());
    useAreaDrawingStore.getState().startComposerDraftDrawing();
  }, [cancelPicking]);

  const confirmDraw = useCallback(() => useAreaDrawingStore.getState().requestConfirmDrawing(), []);

  const clear = useCallback(() => {
    cancelPicking();
    cancelComposerDrawing();
    removeDraftArea();
    setScopeRef.current(emptySceneScope());
  }, [cancelPicking]);

  // Escape abandons the polygon (the viewer's own handler only listens for Enter).
  useEffect(() => {
    if (!drawing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      cancelComposerDrawing();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawing]);

  // Closing the composer must not leave the viewer in a phase, nor the area on the model.
  const clearRef = useRef(clear);
  clearRef.current = clear;
  useEffect(() => () => clearRef.current(), []);

  return {
    picking,
    drawing,
    pickedCount: selectedObjectIds.length,
    startPick,
    confirmPick: commit,
    cancelPick: cancelPicking,
    startDraw,
    confirmDraw,
    cancelDraw: cancelComposerDrawing,
    clear,
  };
}
