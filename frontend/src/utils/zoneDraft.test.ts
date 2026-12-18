import { describe, expect, it } from 'vitest';
import type { AnalysisZone } from '@/types/analysis';
import { AREA_DRAWING, GRID_LISTENER_CONFIG } from '@/utils/constants';
import {
  EMPTY_ZONE_DRAFT,
  isTransientZoneAreaIndex,
  isZoneKept,
  keptZoneCount,
  zoneDraftDecision,
  zoneDraftTitle,
  zoneLabelPosition,
  zoneProposalAreaIndex,
  zoneProposalColorVar,
} from './zoneDraft';

const zone = (id: string, title: string): AnalysisZone => ({
  id,
  title,
  typology: title,
  object_ids: [],
  people_share: 0.5,
  outline: { polygon: [[0, 0], [4, 0], [4, 2], [0, 2]], z_min: 1, z_max: 4 },
});
const proposals = [zone('zone_1', 'Kitchen'), zone('zone_2', 'Dining'), zone('zone_3', 'Bar')];

describe('zone draft', () => {
  it('keeps every zone and its own title until the user changes them', () => {
    expect(proposals.every((p) => isZoneKept(EMPTY_ZONE_DRAFT, p.id))).toBe(true);
    expect(zoneDraftTitle(EMPTY_ZONE_DRAFT, proposals[1])).toBe('Dining');
    expect(keptZoneCount(proposals, EMPTY_ZONE_DRAFT)).toBe(3);
  });

  it('answers with the kept zones in analysis order and the titles the user wrote', () => {
    const draft = { kept: { zone_2: false }, titles: { zone_3: 'Cocktail bar' } };
    expect(keptZoneCount(proposals, draft)).toBe(2);
    expect(zoneDraftDecision(proposals, draft)).toEqual({
      kept: [
        { zoneId: 'zone_1', title: 'Kitchen' },
        { zoneId: 'zone_3', title: 'Cocktail bar' },
      ],
    });
  });

  it('keeps one zone as a one-zone answer and none as an empty one', () => {
    const one = { kept: { zone_1: false, zone_3: false }, titles: {} };
    expect(zoneDraftDecision(proposals, one)).toEqual({ kept: [{ zoneId: 'zone_2', title: 'Dining' }] });
    const none = { kept: { zone_1: false, zone_2: false, zone_3: false }, titles: {} };
    expect(zoneDraftDecision(proposals, none)).toEqual({ kept: [] });
  });

  it('shows a cleared title as the zone title', () => {
    expect(zoneDraftTitle({ kept: {}, titles: { zone_1: '  ' } }, proposals[0])).toBe('Kitchen');
  });

  it('places the label at the outline centre, on its floor', () => {
    expect(zoneLabelPosition(proposals[0].outline)).toEqual([2, 1, 1]);
  });

  it('colours a zone by its analysis position and keys its outline below the other area sentinels', () => {
    expect(proposals.map((p) => zoneProposalColorVar(proposals, p.id))).toEqual(['--series-1', '--series-2', '--series-3']);
    const keys = proposals.map((_, i) => zoneProposalAreaIndex(i));
    expect(new Set(keys).size).toBe(3);
    expect(keys.every(isTransientZoneAreaIndex)).toBe(true);
    expect(isTransientZoneAreaIndex(AREA_DRAWING.ZONE_HOVER_INDEX)).toBe(true);
    expect([0, 4, AREA_DRAWING.COMPOSER_DRAFT_INDEX, GRID_LISTENER_CONFIG.AREA_CARD_INDEX].some(isTransientZoneAreaIndex)).toBe(false);
  });
});
