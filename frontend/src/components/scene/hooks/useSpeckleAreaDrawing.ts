/** Hook that connects the area drawing manager to the stores for polygons drawn for analysis cards and grid listeners. */

import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  useAreaDrawingStore,
  useAnalysisStore,
  useUIStore,
  useAnalysisPreviewStore,
  useGridListenersStore,
  setUndoRedoOverride,
  notifyUndoRedoChanged,
  useZoneDraftStore,
} from '@/store';
import { useAwaitingZonesRun } from '@/hooks/useAwaitingZonesRun';
import { EMPTY_ZONE_DRAFT, isTransientZoneAreaIndex, isZoneKept, zoneProposalAreaIndex } from '@/utils/zoneDraft';
import { CARD_TYPE_LABELS } from '@/types/card';
import type { DrawnArea } from '@/types/area-drawing';
import { AREA_DRAWING, GRID_LISTENER_CONFIG } from '@/utils/constants';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
import type { AreaDrawingManager } from '@/lib/three/area-drawing-manager';
import { findSceneGroupByKey } from '@/lib/audio/utils/scene-groups';
import { outlineToDrawnArea } from '@/utils/sceneScope';

/** Who the polygon being drawn belongs to: an analysis card, a grid listener or the scene composer's draft. */
interface DrawingTarget {
  cardIndex: number | null;
  gridListenerId: string | null;
  composerDraft: boolean;
}

const hasTarget = (t: DrawingTarget) => t.cardIndex !== null || t.gridListenerId !== null || t.composerDraft;

function analysisCardTitle(cardIndex: number): string {
  const config = useAnalysisStore.getState().analysisConfigs[cardIndex];
  return (
    config?.display_name ||
    (config ? CARD_TYPE_LABELS[config.type as keyof typeof CARD_TYPE_LABELS] : undefined) ||
    `Area ${cardIndex + 1}`
  );
}

/**
 * Persist a closed polygon on its owner. Analysis-card areas get a scene visual;
 * grid-listener areas become the grid boundary (its listener points show it); the composer's area stays in the area
 * store under the draft key (the composer reads it) and is shown in the scene.
 */
function commitDrawnArea(manager: AreaDrawingManager, area: DrawnArea, target: DrawingTarget) {
  const areaStore = useAreaDrawingStore.getState();
  if (target.gridListenerId !== null) {
    // The target is a grid listener. It may have been deleted while drawing — then
    // just leave drawing mode.
    const id = target.gridListenerId;
    const gridStore = useGridListenersStore.getState();
    if (gridStore.gridListeners.some((g) => g.id === id)) {
      gridStore.setGridListenerArea(id, area);
    }
    areaStore.cancelDrawing();
    return;
  }
  if (target.composerDraft) {
    areaStore.finishDrawing(AREA_DRAWING.COMPOSER_DRAFT_INDEX, area);
    manager.addCompletedArea(area, 'default');
    return;
  }
  if (target.cardIndex === null) return;
  areaStore.finishDrawing(target.cardIndex, area);
  useAnalysisStore.getState().handleUpdateConfig(target.cardIndex, { drawnArea: area });
  manager.addCompletedArea(area, 'default');
}

export function useSpeckleAreaDrawing({
  containerRef,
}: {
  isViewerReady: boolean;
  containerRef: React.RefObject<HTMLDivElement | null>;
}) {
  // Field selectors only: a whole-store read re-renders SpeckleScene on every
  // engine-store write (the camera orientation is written every orbit frame).
  const areaDrawingCtx = useAreaDrawingStore(useShallow((s) => ({
    isDrawing: s.isDrawing,
    drawingCardIndex: s.drawingCardIndex,
    drawingGridListenerId: s.drawingGridListenerId,
    drawingComposerDraft: s.drawingComposerDraft,
    version: s.version,
    pendingConfirm: s.pendingConfirm,
    drawnAreas: s.drawnAreas,
    areaVisualStates: s.areaVisualStates,
    clearConfirmDrawing: s.clearConfirmDrawing,
  })));
  const areaDrawingManager = useSpeckleEngineStore((s) => s.areaDrawingManager);
  const selectionExtension = useSpeckleEngineStore((s) => s.selectionExtension);

  // ============================================================================
  // Effect - Area Drawing Mode (event listeners on canvas)
  // ============================================================================
  useEffect(() => {
    const manager = areaDrawingManager;
    if (!manager || !containerRef.current) return;

    const { isDrawing, drawingCardIndex, drawingGridListenerId, drawingComposerDraft } = areaDrawingCtx;
    const target: DrawingTarget = {
      cardIndex: drawingCardIndex,
      gridListenerId: drawingGridListenerId,
      composerDraft: drawingComposerDraft,
    };

    if (!isDrawing || !hasTarget(target)) {
      // Not drawing — ensure manager is cancelled and selection re-enabled
      if ((manager as any).isDrawing) manager.cancelDrawing();
      if (selectionExtension) {
        selectionExtension.enabled = true;
      }
      return;
    }

    // Start drawing — disable SelectionExtension to prevent surface selection
    const title = drawingComposerDraft
      ? AREA_DRAWING.COMPOSER_DRAFT_LABEL
      : drawingGridListenerId !== null
        ? useGridListenersStore.getState().gridListeners.find((g) => g.id === drawingGridListenerId)?.name
          ?? 'Grid'
        : analysisCardTitle(drawingCardIndex as number);
    const areaIndex = drawingComposerDraft
      ? AREA_DRAWING.COMPOSER_DRAFT_INDEX
      : drawingCardIndex ?? GRID_LISTENER_CONFIG.AREA_CARD_INDEX;
    // Fallback snap plane = floor of the model bounds (or world origin).
    const bounds = useUIStore.getState().speckleBounds;
    manager.setGroundPlaneZ(bounds ? bounds.min[2] : 0);
    manager.startDrawing(areaIndex, title);
    if (selectionExtension) {
      selectionExtension.enabled = false;
    }

    const canvas = containerRef.current.querySelector('canvas');
    if (!canvas) return;

    const onPointerMove = (e: PointerEvent) => {
      manager.handlePointerMove(e);
    };

    const persistArea = (area: DrawnArea) => commitDrawnArea(manager, area, target);

    const syncPointCount = () => {
      useAreaDrawingStore.getState().setDrawingPointCount(manager.pointCount);
      notifyUndoRedoChanged();
    };

    // While drawing, Ctrl+Z / Ctrl+Y (and the toolbar) undo / redo placed points.
    setUndoRedoOverride({
      undo: () => { manager.undoPoint(); syncPointCount(); },
      redo: () => { manager.redoPoint(); syncPointCount(); },
      canUndo: () => manager.canUndoPoint,
      canRedo: () => manager.canRedoPoint,
    });

    const onClick = (e: MouseEvent) => {
      e.stopPropagation();
      const result = manager.handleClick(e);
      if (result) {
        persistArea(result);
      } else {
        syncPointCount();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const result = manager.confirmDrawing();
        if (result) {
          persistArea(result);
        }
      }
    };

    // Right-click does nothing while drawing (no scene context menu mid-polygon).
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };

    // Use capture phase to intercept before SpeckleEventBridge
    canvas.addEventListener('pointermove', onPointerMove, true);
    canvas.addEventListener('click', onClick, true);
    canvas.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('keydown', onKeyDown, true);

    return () => {
      canvas.removeEventListener('pointermove', onPointerMove, true);
      canvas.removeEventListener('click', onClick, true);
      canvas.removeEventListener('contextmenu', onContextMenu, true);
      document.removeEventListener('keydown', onKeyDown, true);
      setUndoRedoOverride(null);
      // Re-enable selection when drawing effect cleans up
      if (selectionExtension) {
        selectionExtension.enabled = true;
      }
    };
  }, [areaDrawingCtx.isDrawing, areaDrawingCtx.drawingCardIndex, areaDrawingCtx.drawingGridListenerId, areaDrawingCtx.drawingComposerDraft, areaDrawingCtx.version, areaDrawingManager, selectionExtension, containerRef]);

  // ============================================================================
  // Effect - Sidebar "Validate" button confirm
  // ============================================================================
  useEffect(() => {
    if (!areaDrawingCtx.pendingConfirm) return;
    areaDrawingCtx.clearConfirmDrawing();

    const manager = areaDrawingManager;
    const target: DrawingTarget = {
      cardIndex: areaDrawingCtx.drawingCardIndex,
      gridListenerId: areaDrawingCtx.drawingGridListenerId,
      composerDraft: areaDrawingCtx.drawingComposerDraft,
    };
    if (!manager || !hasTarget(target)) return;

    const result = manager.confirmDrawing();
    if (result) commitDrawnArea(manager, result, target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [areaDrawingCtx.pendingConfirm, areaDrawingManager]);

  // ============================================================================
  // Effect - Sync Completed Area Visuals
  // ============================================================================
  const expandedTextCardIndex = useAnalysisPreviewStore((s) => s.expandedTextCardIndex);
  const sidebarWizardStep = useUIStore((s) => s.sidebarWizardStep);
  const analysisConfigs = useAnalysisStore((s) => s.analysisConfigs);

  useEffect(() => {
    const manager = areaDrawingManager;
    if (!manager) return;

    // Remove visuals for areas deleted from the store (zone outlines, hovered or proposed, are never in the store)
    for (const cardIndex of manager.managedCardIndices) {
      if (isTransientZoneAreaIndex(cardIndex)) continue;
      if (!areaDrawingCtx.drawnAreas.has(cardIndex)) {
        manager.removeArea(cardIndex);
      }
    }

    // Add visuals for areas the scene lacks (re-keyed after a card was removed
    // or inserted before them, or restored from a soundscape).
    const managed = manager.managedCardIndices;
    for (const [cardIndex, area] of areaDrawingCtx.drawnAreas) {
      if (!managed.has(cardIndex)) {
        manager.addCompletedArea(area, areaDrawingCtx.areaVisualStates.get(cardIndex) ?? 'default');
      }
    }

    // Update visual states for all remaining areas
    for (const [cardIndex, state] of areaDrawingCtx.areaVisualStates) {
      manager.updateAreaVisualState(cardIndex, state);
    }

    // A drawn area is only shown in the Usage step and only for the card that
    // is currently expanded. Its label follows the (possibly regenerated) title.
    const inUsageStep = sidebarWizardStep === 1;
    for (const cardIndex of manager.managedCardIndices) {
      if (isTransientZoneAreaIndex(cardIndex)) continue;
      // The composer's area belongs to no card: it shows until the composer drops it.
      const isComposerDraft = cardIndex === AREA_DRAWING.COMPOSER_DRAFT_INDEX;
      manager.setAreaVisible(cardIndex, isComposerDraft || (inUsageStep && expandedTextCardIndex === cardIndex));
      if (isComposerDraft) {
        manager.updateAreaLabel(cardIndex, AREA_DRAWING.COMPOSER_DRAFT_LABEL);
        continue;
      }
      const config = analysisConfigs[cardIndex];
      const title =
        config?.display_name ||
        (config ? CARD_TYPE_LABELS[config.type as keyof typeof CARD_TYPE_LABELS] : undefined) ||
        `Area ${cardIndex + 1}`;
      manager.updateAreaLabel(cardIndex, title);
    }
  }, [
    areaDrawingCtx.version,
    areaDrawingCtx.drawnAreas,
    areaDrawingCtx.areaVisualStates,
    areaDrawingManager,
    sidebarWizardStep,
    expandedTextCardIndex,
    analysisConfigs,
  ]);

  // ============================================================================
  // Effect - Outline of the zone group under the pointer (DAW / scene panel header)
  // ============================================================================
  const hoveredSceneGroupKey = useUIStore((s) => s.hoveredSceneGroupKey);
  useEffect(() => {
    const manager = areaDrawingManager;
    if (!manager || !hoveredSceneGroupKey) return;
    const found = findSceneGroupByKey(hoveredSceneGroupKey, analysisConfigs);
    const outline = found?.group.zone?.area;
    if (!found || !outline || outline.polygon.length < AREA_DRAWING.MIN_VERTICES) return;
    manager.addCompletedArea(outlineToDrawnArea(outline, AREA_DRAWING.ZONE_HOVER_INDEX, found.group.name), 'default');
    // Shown only while hovered.
    return () => manager.removeArea(AREA_DRAWING.ZONE_HOVER_INDEX);
  }, [hoveredSceneGroupKey, analysisConfigs, areaDrawingManager]);

  // ============================================================================
  // Effect - Zones step: every proposed zone's outline while the focus scene waits for the user's choice
  // ============================================================================
  const awaitingZonesRun = useAwaitingZonesRun();
  const zoneProposals = awaitingZonesRun?.zoneProposals;
  const zoneRunId = awaitingZonesRun?.runId ?? null;
  useEffect(() => {
    const manager = areaDrawingManager;
    if (!manager || !zoneProposals) return;
    const keys: number[] = [];
    zoneProposals.forEach((zone, i) => {
      if (zone.outline.polygon.length < AREA_DRAWING.MIN_VERTICES) return;
      const key = zoneProposalAreaIndex(i);
      manager.addCompletedArea(outlineToDrawnArea(zone.outline, key, zone.title), 'default');
      // The HTML zone labels (ZoneProposalLabels) name the zones and toggle them.
      manager.setAreaLabelVisible(key, false);
      keys.push(key);
    });
    return () => keys.forEach((key) => manager.removeArea(key));
  }, [zoneProposals, areaDrawingManager]);

  // Kept zones show their outline, skipped ones hide it; the zone under the pointer (row or label) is filled stronger.
  const zoneDraft = useZoneDraftStore((s) => (zoneRunId ? s.drafts[zoneRunId] : undefined));
  const hoveredZoneId = useZoneDraftStore((s) => (s.hovered && s.hovered.runId === zoneRunId ? s.hovered.zoneId : null));
  useEffect(() => {
    const manager = areaDrawingManager;
    if (!manager || !zoneProposals) return;
    const draft = zoneDraft ?? EMPTY_ZONE_DRAFT;
    zoneProposals.forEach((zone, i) => {
      const key = zoneProposalAreaIndex(i);
      const hovered = zone.id === hoveredZoneId;
      manager.setAreaVisible(key, hovered || isZoneKept(draft, zone.id));
      manager.updateAreaVisualState(key, hovered ? 'generated' : 'default');
    });
  }, [zoneProposals, zoneDraft, hoveredZoneId, areaDrawingManager]);
}
