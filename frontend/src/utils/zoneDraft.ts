/**
 * The user's choice on the zones step while it is being made (stateless helpers): which proposed zones are kept and
 * the titles they get. Shared by the checklist in the scene panel and the zone labels in the 3D view
 * (`store/zoneDraftStore.ts` holds the draft per run). A draft stores only what the user changed: every zone is kept
 * with its own title until then.
 */

import type { AnalysisZone } from '@/types/analysis';
import type { ZoneOutline } from '@/types/sceneGroup';
import type { ZonesDecision } from '@/utils/sceneZones';
import { sceneGroupColorVar } from '@/lib/audio/utils/scene-groups';
import { AREA_DRAWING } from '@/utils/constants';

export interface ZoneDraft {
  /** Zone id → kept (absent = kept). */
  kept: Record<string, boolean>;
  /** Zone id → the title the user wrote (absent or blank = the zone's own). */
  titles: Record<string, string>;
}

export const EMPTY_ZONE_DRAFT: ZoneDraft = { kept: {}, titles: {} };

export function isZoneKept(draft: ZoneDraft, zoneId: string): boolean {
  return draft.kept[zoneId] !== false;
}

/** The title a zone shows: the user's, else the analysis title. */
export function zoneDraftTitle(draft: ZoneDraft, zone: Pick<AnalysisZone, 'id' | 'title'>): string {
  return draft.titles[zone.id]?.trim() || zone.title;
}

export function keptZoneCount(proposals: ReadonlyArray<Pick<AnalysisZone, 'id'>>, draft: ZoneDraft): number {
  return proposals.filter((z) => isZoneKept(draft, z.id)).length;
}

/** The `confirmZones` answer for "Create scene with N zones": the kept zones in analysis order, with their titles. */
export function zoneDraftDecision(proposals: ReadonlyArray<AnalysisZone>, draft: ZoneDraft): ZonesDecision {
  return {
    kept: proposals
      .filter((z) => isZoneKept(draft, z.id))
      .map((z) => ({ zoneId: z.id, title: zoneDraftTitle(draft, z) })),
  };
}

/**
 * CSS custom property (without `var()`) of a proposed zone's swatch: the colour its group gets when every zone is
 * kept, stable while the user toggles the others.
 */
export function zoneProposalColorVar(proposals: ReadonlyArray<Pick<AnalysisZone, 'id' | 'title'>>, zoneId: string): string {
  return sceneGroupColorVar(proposals.map((z) => ({ id: z.id, name: z.title, kind: 'zone' as const })), zoneId);
}

/** Area-renderer key of the proposal at this position (`AREA_DRAWING.ZONE_PROPOSAL_INDEX_BASE`, then down). */
export function zoneProposalAreaIndex(position: number): number {
  return AREA_DRAWING.ZONE_PROPOSAL_INDEX_BASE - position;
}

/** Area-renderer keys the area store never holds: the hovered zone group's outline and the zone proposals. */
export function isTransientZoneAreaIndex(cardIndex: number): boolean {
  return cardIndex === AREA_DRAWING.ZONE_HOVER_INDEX || cardIndex <= AREA_DRAWING.ZONE_PROPOSAL_INDEX_BASE;
}

/** World point of a zone's label: the centre of its outline (vertex mean), on its floor. */
export function zoneLabelPosition(outline: ZoneOutline): [number, number, number] {
  const n = Math.max(outline.polygon.length, 1);
  const x = outline.polygon.reduce((s, p) => s + p[0], 0) / n;
  const y = outline.polygon.reduce((s, p) => s + p[1], 0) / n;
  return [x, y, outline.z_min];
}
