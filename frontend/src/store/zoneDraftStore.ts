/** Transient store of the zones step being answered: kept zones and titles per run, and the zone under the pointer. */

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { EMPTY_ZONE_DRAFT, type ZoneDraft } from '@/utils/zoneDraft';

/**
 * The zones step of a scene run waiting for the user (plan 2026-12-18 § Design 5) — transient UI state, not persisted
 * and not undoable (the wait itself does not survive a refresh). The checklist in the scene panel and the zone labels
 * in the 3D view read and write the same draft, keyed by `SceneRun.runId` (stable while card indices shift).
 */
export interface ZoneDraftStoreState {
  drafts: Record<string, ZoneDraft>;
  /** The zone highlighted in 3D (a checklist row or a label under the pointer). */
  hovered: { runId: string; zoneId: string } | null;
  setZoneKept: (runId: string, zoneId: string, kept: boolean) => void;
  setZoneTitle: (runId: string, zoneId: string, title: string) => void;
  setHoveredZone: (hovered: { runId: string; zoneId: string } | null) => void;
  /** Forget a run's draft once the zones step is answered. */
  clearDraft: (runId: string) => void;
}

export const useZoneDraftStore = create<ZoneDraftStoreState>()(
  devtools(
    (set) => {
      const patchDraft = (runId: string, patch: (draft: ZoneDraft) => ZoneDraft, action: string) =>
        set((s) => ({ drafts: { ...s.drafts, [runId]: patch(s.drafts[runId] ?? EMPTY_ZONE_DRAFT) } }), false, action);
      return {
        drafts: {},
        hovered: null,
        setZoneKept: (runId, zoneId, kept) =>
          patchDraft(runId, (d) => ({ ...d, kept: { ...d.kept, [zoneId]: kept } }), 'zoneDraft/setKept'),
        setZoneTitle: (runId, zoneId, title) =>
          patchDraft(runId, (d) => ({ ...d, titles: { ...d.titles, [zoneId]: title } }), 'zoneDraft/setTitle'),
        setHoveredZone: (hovered) => set({ hovered }, false, 'zoneDraft/setHovered'),
        clearDraft: (runId) =>
          set(
            (s) => {
              const { [runId]: _dropped, ...drafts } = s.drafts;
              return { drafts, hovered: s.hovered?.runId === runId ? null : s.hovered };
            },
            false,
            'zoneDraft/clear',
          ),
      };
    },
    { name: 'zoneDraftStore' },
  ),
);
