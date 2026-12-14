/** What to do with a model upload that stopped, from the state the store keeps of it (plan §2.13). */

import type { ModelUpload } from '@/store/modelUploadSlice';
import { STORAGE_FULL_STATUS } from '@/utils/constants';

/**
 * - `complete`: the server has the whole file, so its import is queued again.
 * - `send`: parts are missing, or nothing was sent because the storage was full before the upload began (507).
 */
type ResumeStep = { kind: 'complete'; uploadId: string } | { kind: 'send' };

/** The upload stopped because the user's model storage is full, before it began or after the import. */
export function isWaitingForSpace(upload: Pick<ModelUpload, 'phase' | 'errorStatus'> | null): boolean {
  return upload?.phase === 'needs_space' || (upload?.phase === 'error' && upload.errorStatus === STORAGE_FULL_STATUS);
}

/** Null when there is nothing to go on with: it still runs, is done, or the server never took the re-import. */
export function resumeStep(upload: Pick<ModelUpload, 'phase' | 'uploadId' | 'isReimport'>): ResumeStep | null {
  const { phase, uploadId, isReimport } = upload;
  if (phase !== 'needs_space' && phase !== 'error') return null;
  // A re-import has no file here: the server copied the kept one.
  if (uploadId && (phase === 'needs_space' || isReimport)) return { kind: 'complete', uploadId };
  return isReimport ? null : { kind: 'send' };
}
