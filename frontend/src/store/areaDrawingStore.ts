/**
 * Area Drawing Store
 *
 * Replaces AreaDrawingContext. Manages polygon area drawing state.
 * drawnAreas and areaVisualStates are stored directly in Zustand state
 * (as Maps) — version counter is kept for consumers that need a stable
 * dependency on "something changed".
 */

import { create } from 'zustand';
import { temporal } from 'zundo';
import { devtools } from 'zustand/middleware';
import type { DrawnArea, AreaVisualState } from '@/types/area-drawing';
import { AREA_DRAWING } from '@/utils/constants';
import { UNDO_HISTORY_LIMIT, undoEquality, type RegisterTemporalStoreOptions } from './undoRedoRegistry';

// ─── Partialize ───────────────────────────────────────────────────────────────

// Only the drawn polygons are undoable. Visual states ('generated' highlight)
// and drawing-mode flags are runtime. Actions always replace the Map, so
// keeping references in history is safe.
export const areaDrawingPartialize = (state: AreaDrawingStoreState) => ({
  drawnAreas: state.drawnAreas,
});

export const areaDrawingUndo: RegisterTemporalStoreOptions<
  AreaDrawingStoreState,
  ReturnType<typeof areaDrawingPartialize>
> = {
  partialize: areaDrawingPartialize,
  apply: (snapshot) => {
    useAreaDrawingStore.setState((s) => {
      const areaVisualStates = new Map<number, AreaVisualState>();
      for (const key of snapshot.drawnAreas.keys()) {
        areaVisualStates.set(key, s.areaVisualStates.get(key) ?? 'default');
      }
      // Bump version so the scene re-syncs its polygon visuals.
      return { drawnAreas: snapshot.drawnAreas, areaVisualStates, version: s.version + 1 };
    });
  },
};

export interface AreaDrawingStoreState {
  drawnAreas: Map<number, DrawnArea>;
  areaVisualStates: Map<number, AreaVisualState>;
  isDrawing: boolean;
  drawingCardIndex: number | null;
  /**
   * Grid listener being drawn for (mutually exclusive with drawingCardIndex).
   * Its polygon is stored on the grid listener itself, not in drawnAreas.
   */
  drawingGridListenerId: string | null;
  /**
   * The scene composer is drawing its scope area (mutually exclusive with the two targets above). The closed polygon
   * is kept in `drawnAreas` under `AREA_DRAWING.COMPOSER_DRAFT_INDEX`; the composer reads it from there.
   */
  drawingComposerDraft: boolean;
  /** The scene composer is picking objects in the viewer: its panel must stay open while the user clicks the model. */
  composerScopePicking: boolean;
  /** Increments on any state change — use as useEffect dependency. */
  version: number;
  /** Set to true when the sidebar "Validate" button or Enter key requests polygon close. */
  pendingConfirm: boolean;
  /** Points placed on the polygon being drawn — gates the sidebar "Validate" button. */
  drawingPointCount: number;

  startDrawing: (cardIndex: number) => void;
  /** Start drawing a boundary polygon for a grid listener. */
  startGridDrawing: (gridListenerId: string) => void;
  /** Start drawing the scene composer's scope area. */
  startComposerDraftDrawing: () => void;
  setComposerScopePicking: (picking: boolean) => void;
  /** Leave drawing mode (also used once a grid-listener polygon is committed). */
  cancelDrawing: () => void;
  finishDrawing: (cardIndex: number, area: DrawnArea) => void;
  removeArea: (cardIndex: number) => void;
  setAreaVisualState: (cardIndex: number, state: AreaVisualState) => void;
  getArea: (cardIndex: number) => DrawnArea | undefined;
  hasArea: (cardIndex: number) => boolean;
  requestConfirmDrawing: () => void;
  /** Mirror the viewer's point count (does not bump `version`: that would restart drawing). */
  setDrawingPointCount: (count: number) => void;
  clearConfirmDrawing: () => void;
  /**
   * Rebuild the runtime area map from persisted analysis configs. Called after
   * a soundscape restore so drawn areas survive a page refresh (they are stored
   * per text-card config in soundscape.json).
   */
  hydrateFromConfigs: (configs: Array<{ type: string; drawnArea?: DrawnArea | null }>) => void;
}

export const useAreaDrawingStore = create<AreaDrawingStoreState>()(
  temporal(
    devtools(
      (set, get) => ({
        drawnAreas: new Map(),
        areaVisualStates: new Map(),
        isDrawing: false,
        drawingCardIndex: null,
        drawingGridListenerId: null,
        drawingComposerDraft: false,
        composerScopePicking: false,
        version: 0,
        pendingConfirm: false,
        drawingPointCount: 0,

        startDrawing: (cardIndex) =>
          set(
            (s) => ({
              isDrawing: true,
              drawingCardIndex: cardIndex,
              drawingGridListenerId: null,
              drawingComposerDraft: false,
              pendingConfirm: false,
              drawingPointCount: 0,
              version: s.version + 1,
            }),
            false,
            'areaDrawing/startDrawing',
          ),

        startGridDrawing: (gridListenerId) =>
          set(
            (s) => ({
              isDrawing: true,
              drawingCardIndex: null,
              drawingGridListenerId: gridListenerId,
              drawingComposerDraft: false,
              pendingConfirm: false,
              drawingPointCount: 0,
              version: s.version + 1,
            }),
            false,
            'areaDrawing/startGridDrawing',
          ),

        startComposerDraftDrawing: () =>
          set(
            (s) => ({
              isDrawing: true,
              drawingCardIndex: null,
              drawingGridListenerId: null,
              drawingComposerDraft: true,
              pendingConfirm: false,
              drawingPointCount: 0,
              version: s.version + 1,
            }),
            false,
            'areaDrawing/startComposerDraftDrawing',
          ),

        setComposerScopePicking: (picking) =>
          set({ composerScopePicking: picking }, false, 'areaDrawing/setComposerScopePicking'),

        cancelDrawing: () =>
          set(
            (s) => ({
              isDrawing: false,
              drawingCardIndex: null,
              drawingGridListenerId: null,
              drawingComposerDraft: false,
              pendingConfirm: false,
              drawingPointCount: 0,
              version: s.version + 1,
            }),
            false,
            'areaDrawing/cancelDrawing',
          ),

        finishDrawing: (cardIndex, area) =>
          set(
            (s) => {
              const drawnAreas = new Map(s.drawnAreas).set(cardIndex, area);
              const areaVisualStates = new Map(s.areaVisualStates).set(cardIndex, 'default');
              return {
                drawnAreas,
                areaVisualStates,
                isDrawing: false,
                drawingCardIndex: null,
                drawingGridListenerId: null,
                drawingComposerDraft: false,
                drawingPointCount: 0,
                version: s.version + 1,
              };
            },
            false,
            'areaDrawing/finishDrawing',
          ),

        removeArea: (cardIndex) =>
          set(
            (s) => {
              const drawnAreas = new Map(s.drawnAreas);
              drawnAreas.delete(cardIndex);
              const areaVisualStates = new Map(s.areaVisualStates);
              areaVisualStates.delete(cardIndex);
              return { drawnAreas, areaVisualStates, version: s.version + 1 };
            },
            false,
            'areaDrawing/removeArea',
          ),

        setAreaVisualState: (cardIndex, state) =>
          set(
            (s) => {
              const areaVisualStates = new Map(s.areaVisualStates).set(cardIndex, state);
              return { areaVisualStates, version: s.version + 1 };
            },
            false,
            'areaDrawing/setAreaVisualState',
          ),

        getArea: (cardIndex) => get().drawnAreas.get(cardIndex),

        hasArea: (cardIndex) => get().drawnAreas.has(cardIndex),

        setDrawingPointCount: (count) =>
          set({ drawingPointCount: count }, false, 'areaDrawing/setDrawingPointCount'),

        requestConfirmDrawing: () =>
          set({ pendingConfirm: true }, false, 'areaDrawing/requestConfirmDrawing'),

        clearConfirmDrawing: () =>
          set({ pendingConfirm: false }, false, 'areaDrawing/clearConfirmDrawing'),

        hydrateFromConfigs: (configs) => {
          const drawnAreas = new Map<number, DrawnArea>();
          // The composer's area is not part of a saved scene: a restore keeps the one being prepared.
          const draft = get().drawnAreas.get(AREA_DRAWING.COMPOSER_DRAFT_INDEX);
          if (draft) drawnAreas.set(AREA_DRAWING.COMPOSER_DRAFT_INDEX, draft);
          configs.forEach((config, index) => {
            if (config.type === 'text' && config.drawnArea) {
              drawnAreas.set(index, config.drawnArea);
            }
          });
          set(
            (s) => ({ drawnAreas, version: s.version + 1 }),
            false,
            'areaDrawing/hydrateFromConfigs',
          );
        },
      }),
      { name: 'areaDrawingStore' },
    ),
    { partialize: areaDrawingPartialize, equality: undoEquality, limit: UNDO_HISTORY_LIMIT },
  ),
);
