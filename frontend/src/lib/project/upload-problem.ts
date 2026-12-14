/** Why a model upload ended without a new version, as one sentence for the user. */

import type { ModelStoreState } from '@/store/modelStore';
import { formatBytes } from '@/utils/formatBytes';

const STORAGE_FULL_STATUS = 507;
const FREE_SPACE = 'Delete projects you no longer need, then upload the file again.';

/** Null when there is nothing to tell: no upload, or the user cancelled it. */
export function uploadProblem(upload: ModelStoreState['upload']): string | null {
  if (upload?.phase === 'needs_space' && upload.needsSpace) {
    const { needed_bytes, used_bytes, limit_bytes } = upload.needsSpace;
    return (
      `“${upload.fileName}” does not fit into your model storage: it needs ${formatBytes(needed_bytes)}, and ` +
      `${formatBytes(used_bytes)} of ${formatBytes(limit_bytes)} are in use. ${FREE_SPACE}`
    );
  }
  if (upload?.phase !== 'error') return null;
  if (upload.errorStatus === STORAGE_FULL_STATUS) return `Your model storage is full. ${FREE_SPACE}`;
  return `“${upload.fileName}” could not be imported: ${upload.error ?? 'unknown reason'}`;
}
