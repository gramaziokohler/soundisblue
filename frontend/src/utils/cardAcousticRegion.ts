/** The acoustic region a simulation card ran with: what its results belong to, whatever is selected now. */

import { useAcousticLayerStore } from '@/store/acousticLayerStore';
import type { SimulationAcousticSelection, SimulationConfig } from '@/types/acoustics';

/** The region selected now. */
export function liveAcousticSelection(): SimulationAcousticSelection {
  const live = useAcousticLayerStore.getState();
  return {
    nodeIds: [...live.selectedAcousticLayerIds],
    nodeNames: [...live.selectedAcousticLayerNames],
    geometryIds: [...live.selectedAcousticGeometryIds],
    isWholeModel: live.isWholeModel,
    autoDetected: live.autoDetected,
  };
}

function sameAssignments(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/**
 * Region to store with a card's materials: the live one, except on a finished card whose materials did not change.
 * Opening such a card sends its materials again, and its results still belong to the region it ran with.
 */
export function regionForAssignments(
  config: SimulationConfig | undefined,
  assignments: Record<string, string>,
): SimulationAcousticSelection {
  const stored = (config as { speckleMaterialAssignments?: Record<string, string> } | undefined)?.speckleMaterialAssignments;
  const ranWith = config?.state === 'completed' ? config.speckleAcousticSelection : undefined;
  return ranWith && sameAssignments(stored ?? {}, assignments) ? ranWith : liveAcousticSelection();
}
