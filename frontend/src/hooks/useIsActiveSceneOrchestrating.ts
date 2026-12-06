'use client';

/** Hook telling whether the orchestrator is still arranging the powered sound scene (the one the transport plays). */

import { useAnalysisStore, useSoundscapeStore, useUIStore } from '@/store';

/**
 * True while the LLM orchestrator is still running on the powered scene (the one
 * shown in 3D + DAW): its scenario is being orchestrated, or a re-orchestration of
 * the timeline is in progress. Its sounds are not placed yet, so play waits.
 *
 * Usage:
 * ```tsx
 * const isOrchestrating = useIsActiveSceneOrchestrating();
 * ```
 */
export function useIsActiveSceneOrchestrating(): boolean {
  const activeSoundParentIndex = useUIStore((s) => s.activeSoundParentIndex);
  const scenarioId = useAnalysisStore((s) => {
    if (activeSoundParentIndex === null) return null;
    const cfg = s.analysisConfigs[activeSoundParentIndex];
    return cfg?.type === 'scenario' ? cfg.scenarioId ?? null : null;
  });
  return useSoundscapeStore(
    (s) => s.isReorchestrating || (!!scenarioId && s.orchestratingScenarioIds.includes(scenarioId)),
  );
}
