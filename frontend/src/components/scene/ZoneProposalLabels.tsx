"use client";

/** Labels floating over each proposed zone in the 3D view on the zones step: a click includes or skips the zone. */

import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { useZoneDraftStore } from '@/store';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
import { useAwaitingZonesRun } from '@/hooks/useAwaitingZonesRun';
import type { AnalysisZone } from '@/types/analysis';
import { SCENE_ZONES } from '@/utils/constants';
import {
  EMPTY_ZONE_DRAFT,
  isZoneKept,
  zoneDraftTitle,
  zoneLabelPosition,
  zoneProposalColorVar,
} from '@/utils/zoneDraft';

/**
 * ZoneProposalLabels
 *
 * While the focus scene waits on the zones step (`useAwaitingZonesRun`), one pill per proposed zone, held over the
 * centre of its outline on screen every frame (no React re-render, like `SoundLinkToolbar`). It shows the zone's
 * colour and title (the checklist's, edited there); a click includes or skips the zone, a skipped zone is dimmed;
 * hovering one highlights its outline. The draft is shared with the checklist (`useZoneDraftStore`).
 *
 * Usage:
 * ```tsx
 * {isViewerReady && <ZoneProposalLabels />}
 * ```
 */
export function ZoneProposalLabels() {
  const run = useAwaitingZonesRun();
  const runId = run?.runId ?? null;
  const proposals = run?.zoneProposals;
  const draft = useZoneDraftStore((s) => (runId ? s.drafts[runId] : undefined)) ?? EMPTY_ZONE_DRAFT;
  const labelRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Follow each zone centre on screen every frame.
  useEffect(() => {
    if (!proposals) return;
    const points = proposals.map((z) => new THREE.Vector3(...zoneLabelPosition(z.outline)));
    const ndc = new THREE.Vector3();
    let frame = 0;
    const place = () => {
      frame = requestAnimationFrame(place);
      const { viewer } = useSpeckleEngineStore.getState();
      const renderer = viewer?.getRenderer();
      const camera = renderer?.renderingCamera;
      const rect = renderer?.renderer.domElement.getBoundingClientRect();
      points.forEach((point, i) => {
        const el = labelRefs.current[i];
        if (!el) return;
        if (!camera || !rect) {
          el.style.visibility = 'hidden';
          return;
        }
        ndc.copy(point).project(camera as THREE.Camera);
        const x = rect.left + ((ndc.x + 1) / 2) * rect.width;
        const y = rect.top + ((1 - ndc.y) / 2) * rect.height;
        const onScreen = ndc.z < 1 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
        el.style.visibility = onScreen ? 'visible' : 'hidden';
        el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, -50%)`;
      });
    };
    place();
    return () => cancelAnimationFrame(frame);
  }, [proposals]);

  if (!runId || !proposals) return null;
  const { setZoneKept, setHoveredZone } = useZoneDraftStore.getState();

  return (
    <>
      {proposals.map((zone: AnalysisZone, i) => {
        const kept = isZoneKept(draft, zone.id);
        const title = zoneDraftTitle(draft, zone);
        return (
          <button
            key={zone.id}
            ref={(el) => { labelRefs.current[i] = el; }}
            type="button"
            aria-pressed={kept}
            aria-label={`${title}: ${kept ? 'included, click to skip' : 'skipped, click to include'}`}
            className={`fixed left-0 top-0 flex items-center gap-1.5 h-6 px-2 rounded-full border border-border-strong shadow-sm text-xs font-medium text-foreground backdrop-blur-lg transition-opacity ${kept ? '' : 'opacity-50 line-through'}`}
            style={{ zIndex: SCENE_ZONES.LABEL_Z_INDEX, background: 'var(--color-overlay-bg)', visibility: 'hidden' }}
            onClick={() => setZoneKept(runId, zone.id, !kept)}
            onMouseEnter={() => setHoveredZone({ runId, zoneId: zone.id })}
            onMouseLeave={() => setHoveredZone(null)}
          >
            <span
              className="bubble-step__swatch"
              style={{ backgroundColor: `var(${zoneProposalColorVar(proposals, zone.id)})` }}
              aria-hidden="true"
            />
            <span className="max-w-[16ch] truncate">{title}</span>
          </button>
        );
      })}
    </>
  );
}
