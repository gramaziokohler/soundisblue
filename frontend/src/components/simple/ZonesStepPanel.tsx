'use client';

/** The zones step's checklist in a scene's workflow view: keep or skip each proposed zone, rename it, then answer. */

import { useEffect } from 'react';
import { useSceneWorkflowStore, useZoneDraftStore } from '@/store';
import { Checkbox } from '@/components/ui/Checkbox';
import type { AnalysisZone } from '@/types/analysis';
import type { ZonesDecision } from '@/utils/sceneZones';
import {
  EMPTY_ZONE_DRAFT,
  isZoneKept,
  keptZoneCount,
  zoneDraftDecision,
  zoneProposalColorVar,
} from '@/utils/zoneDraft';

const PERCENT = 100;

export interface ZonesStepPanelProps {
  /** Scenario (usage) card index of the scene. */
  usageIndex: number;
}

/**
 * ZonesStepPanel Component
 *
 * Shown under the Zones step while the scene's run waits for the user (`awaiting`): "N zones found", one row per
 * proposed zone (checkbox, colour, editable title, its share of the people, its typology), "Create scene with N
 * zones" (the kept ones; one kept zone makes one scene scoped to it) and "One scene for all". Hovering a row
 * highlights the zone in 3D; the same draft drives the labels over the zones (`ZoneProposalLabels`).
 *
 * Usage:
 * ```tsx
 * {run?.status === 'awaiting' && <ZonesStepPanel usageIndex={scene.usageIndex} />}
 * ```
 */
export function ZonesStepPanel({ usageIndex }: ZonesStepPanelProps) {
  const run = useSceneWorkflowStore((s) => s.runs[usageIndex]);
  const runId = run?.status === 'awaiting' ? run.runId : null;
  const proposals = run?.status === 'awaiting' ? run.zoneProposals : undefined;
  const draft = useZoneDraftStore((s) => (runId ? s.drafts[runId] : undefined)) ?? EMPTY_ZONE_DRAFT;

  // Leaving the panel drops the row hover (the 3D highlight follows it).
  useEffect(() => () => {
    const { hovered, setHoveredZone } = useZoneDraftStore.getState();
    if (hovered?.runId === runId) setHoveredZone(null);
  }, [runId]);

  if (!runId || !proposals || proposals.length === 0) return null;

  const { setZoneKept, setZoneTitle, setHoveredZone, clearDraft } = useZoneDraftStore.getState();
  const kept = keptZoneCount(proposals, draft);

  const answer = (decision: ZonesDecision) => {
    useSceneWorkflowStore.getState().confirmZones(usageIndex, decision);
    clearDraft(runId);
  };

  return (
    <div className="flex flex-col gap-1.5 mt-1">
      <div className="bubble-step__meta">{proposals.length} zones found. One scene with a group per zone?</div>
      <ul className="bubble-step__list" aria-label="Zones">
        {proposals.map((zone: AnalysisZone) => {
          const on = isZoneKept(draft, zone.id);
          const color = `var(${zoneProposalColorVar(proposals, zone.id)})`;
          return (
            <li
              key={zone.id}
              className={`bubble-step__list-row ${on ? '' : 'opacity-50'}`}
              onMouseEnter={() => setHoveredZone({ runId, zoneId: zone.id })}
              onMouseLeave={() => setHoveredZone(null)}
            >
              <Checkbox
                checked={on}
                size={12}
                accentColor={color}
                label={on ? `Skip ${zone.title}` : `Include ${zone.title}`}
                onChange={(next) => setZoneKept(runId, zone.id, next)}
              />
              <span className="bubble-step__swatch" style={{ backgroundColor: color }} aria-hidden="true" />
              <div className="min-w-0 flex-1 flex flex-col">
                <input
                  type="text"
                  className="w-full min-w-0 bg-transparent text-[11px] text-foreground outline-none rounded-sm focus:bg-secondary-lighter"
                  value={draft.titles[zone.id] ?? zone.title}
                  placeholder={zone.title}
                  aria-label={`Name of ${zone.title}`}
                  onChange={(e) => setZoneTitle(runId, zone.id, e.target.value)}
                />
                <span className="truncate">
                  {zone.people_share > 0 && `~${Math.round(zone.people_share * PERCENT)} % of the people`}
                  {zone.people_share > 0 && zone.typology && ' · '}
                  {zone.typology}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center gap-1.5 flex-wrap">
        <button
          type="button"
          className="bubble-chip bubble-chip--on"
          disabled={kept === 0}
          onClick={() => answer(zoneDraftDecision(proposals, draft))}
        >
          {kept === 0 ? 'Pick a zone' : `Create scene with ${kept} ${kept === 1 ? 'zone' : 'zones'}`}
        </button>
        <button type="button" className="bubble-chip" onClick={() => answer('single')}>
          One scene for all
        </button>
      </div>
    </div>
  );
}
