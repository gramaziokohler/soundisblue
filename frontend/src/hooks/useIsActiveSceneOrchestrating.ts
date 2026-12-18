'use client';

/** Hook telling whether the orchestrator is still arranging the powered sound scene (the one the transport plays). */

import { useAnalysisStore, useSoundscapeStore, useUIStore } from '@/store';
import { sceneScenarioIds } from '@/utils/sceneZones';

/** Joins the scene's scenario ids into one selector value (a string compares by value: no re-render loop). */
const ID_SEPARATOR = '|';

/**
 * True while the LLM orchestrator is still running on the powered scene (the one
 * shown in 3D + DAW): its scenario (any zone's, for a split scene) is being orchestrated, or a re-orchestration of
 * the timeline is in progress. Its sounds are not placed yet, so play waits.
 *
 * Usage:
 * ```tsx
 * const isOrchestrating = useIsActiveSceneOrchestrating();
 * ```
 */
export function useIsActiveSceneOrchestrating(): boolean {
  const activeSoundParentIndex = useUIStore((s) => s.activeSoundParentIndex);
  const scenarioIdsKey = useAnalysisStore((s) => {
    if (activeSoundParentIndex === null) return '';
    const cfg = s.analysisConfigs[activeSoundParentIndex];
    return cfg?.type === 'scenario' ? sceneScenarioIds(cfg).join(ID_SEPARATOR) : '';
  });
  return useSoundscapeStore(
    (s) => s.isReorchestrating
      || (!!scenarioIdsKey && scenarioIdsKey.split(ID_SEPARATOR).some((id) => s.orchestratingScenarioIds.includes(id))),
  );
}
