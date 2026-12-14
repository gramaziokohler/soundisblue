'use client';

/** Hook that requests and returns the impact of a new model version on simulations, materials, receivers and sounds. */

import { useEffect, useMemo } from 'react';
import { useCanEdit } from '@/hooks/useCanEdit';
import {
  useAcousticLayerStore,
  useAcousticMaterialStore,
  useModelStore,
  useReceiversStore,
  useSoundscapeStore,
  revisionImpactKey,
} from '@/store';
import type { RevisionImpactEntry } from '@/store';
import { buildLiveRegion, buildPlacementPoints, buildSimulationImpactRequest, simulationModelState, type SimulationModelState } from '@/utils/modelVersionImpact';
import type { ModelRevisionImpactRequest } from '@/types';
import type { SimulationConfig } from '@/types/acoustics';

const IDLE: RevisionImpactEntry = { status: 'loading', report: null, error: null };

function useImpactEntry(request: ModelRevisionImpactRequest | null): RevisionImpactEntry | null {
  const key = request ? revisionImpactKey(request) : null;
  const entry = useModelStore((s) => (key ? s.impacts[key] : undefined));
  useEffect(() => {
    if (request) useModelStore.getState().ensureImpact(request);
    // `key` identifies the request; the object itself is rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!request) return null;
  return entry ?? IDLE;
}

/**
 * Impact of `from → to` on the LIVE scene: the current acoustic region and
 * materials, and the current listener / free-sound positions (placement checks).
 * Re-requested when any of them changes, so fixing an issue updates the report.
 */
export function useLiveVersionImpact(fromRevision: number | null, toRevision: number | null): RevisionImpactEntry | null {
  const tolerance = useModelStore((s) => s.tolerance);
  const geometryIds = useAcousticLayerStore((s) => s.selectedAcousticGeometryIds);
  const layerNames = useAcousticLayerStore((s) => s.selectedAcousticLayerNames);
  const isWholeModel = useAcousticLayerStore((s) => s.isWholeModel);
  const materialAssignments = useAcousticMaterialStore((s) => s.materialAssignments);
  const receivers = useReceiversStore((s) => s.receivers);
  const generatedSounds = useSoundscapeStore((s) => s.generatedSounds);
  const soundConfigs = useSoundscapeStore((s) => s.soundConfigs);

  const request = useMemo<ModelRevisionImpactRequest | null>(() => {
    if (fromRevision === null || toRevision === null || fromRevision === toRevision) return null;
    return {
      from_revision: fromRevision,
      to_revision: toRevision,
      tolerance,
      region: buildLiveRegion(),
      points: buildPlacementPoints(),
    };
    // The builders read these stores; listing them re-runs the memo on change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromRevision, toRevision, tolerance, geometryIds, layerNames, isWholeModel, materialAssignments, receivers, generatedSounds, soundConfigs]);

  return useImpactEntry(request);
}

/**
 * How a completed simulation card stands to the model on screen, and the report behind it: the region it was simulated
 * with, from the revision it ran on to the loaded one. In the share view always `current`: the comparison and what to
 * do about it are the owner's.
 */
export function useSimulationModelState(
  config: SimulationConfig,
): { state: SimulationModelState; impact: RevisionImpactEntry | null; checkAgain: () => void } {
  const tolerance = useModelStore((s) => s.tolerance);
  const loadedRevision = useModelStore((s) => s.loadedRevision);
  const canEdit = useCanEdit();
  const selection = config.speckleAcousticSelection;
  const assignments = (config as { speckleMaterialAssignments?: Record<string, string> }).speckleMaterialAssignments;

  const request = useMemo(
    () => (canEdit ? buildSimulationImpactRequest(config, loadedRevision, tolerance) : null),
    // Only the fields the request is built from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canEdit, config.state, config.simulatedRevision, loadedRevision, tolerance, selection, assignments],
  );
  const impact = useImpactEntry(request);

  return {
    state: canEdit ? simulationModelState(config, loadedRevision, impact) : 'current',
    impact,
    checkAgain: () => { if (request) useModelStore.getState().ensureImpact(request); },
  };
}
