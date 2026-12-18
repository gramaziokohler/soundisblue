/** Hook returning the focus scene's run while it waits on the zones step (Simple mode), else null. */

import { selectFocusRun, useSceneWorkflowStore, useUIStore } from '@/store';
import type { SceneRun } from '@/types/sceneWorkflow';

/**
 * useAwaitingZonesRun Hook
 *
 * The run the 3D view shows zone proposals for: the focus scene (`selectFocusRun`, the scene whose panel is open,
 * else the latest started) when it is `awaiting` on the zones step with proposals. Simple mode only, where the scene
 * panel holds the checklist that answers the step. Returns the store's own run object (stable between renders).
 *
 * Usage:
 * ```tsx
 * const run = useAwaitingZonesRun();
 * const proposals = run?.zoneProposals ?? [];
 * ```
 */
export function useAwaitingZonesRun(): SceneRun | null {
  const simple = useUIStore((s) => s.uiMode === 'simple');
  const run = useSceneWorkflowStore(selectFocusRun);
  if (!simple || !run || run.status !== 'awaiting' || run.step !== 'zones') return null;
  return (run.zoneProposals?.length ?? 0) > 0 ? run : null;
}
