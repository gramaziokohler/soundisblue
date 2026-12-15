/** Hook that saves the open project and sends selected sound scenes to another project via the backend. */

import { useCallback, useState } from 'react';
import { apiService } from '@/services/api';
import type { SendScenesResponse } from '@/types/sceneTransfer';
import { SCENE_TRANSFER } from '@/utils/constants';

interface SendScenesOptions {
  /** Project the scenes are copied from (the open one). */
  projectId: string | null;
  /** Save the open project, because the server copies the saved scenes. Resolves with its last save, null when it failed. */
  flushSave: () => Promise<number | null>;
}

interface SendScenes {
  isSending: boolean;
  error: string | null;
  /** Resolves with the server's answer, or null when nothing was sent. */
  send: (targetProjectId: string, usageIndices: number[], keepPositions: boolean) => Promise<SendScenesResponse | null>;
}

/**
 * Usage:
 * ```tsx
 * const { send, isSending, error } = useSendScenes({ projectId, flushSave });
 * await send(target.project_id, [usageIndex], false);
 * ```
 */
export function useSendScenes({ projectId, flushSave }: SendScenesOptions): SendScenes {
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = useCallback(
    async (targetProjectId: string, usageIndices: number[], keepPositions: boolean) => {
      if (!projectId || usageIndices.length === 0) return null;
      setIsSending(true);
      setError(null);
      try {
        const saveRevision = await flushSave();
        if (saveRevision === null) {
          setError(SCENE_TRANSFER.SAVE_FAILED);
          return null;
        }
        return await apiService.sendScenes(projectId, {
          target_project_id: targetProjectId,
          usage_indices: usageIndices,
          keep_positions: keepPositions,
          base_revision: saveRevision,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to send scenes');
        return null;
      } finally {
        setIsSending(false);
      }
    },
    [projectId, flushSave],
  );

  return { isSending, error, send };
}
