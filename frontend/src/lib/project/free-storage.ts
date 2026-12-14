/** Deleting the storage dialog's selection, what the page does about it, and going on with the upload that waits. */

import { bytesStillNeeded, isEmptySelection, waitingUpload } from '@/lib/project/storage-selection';
import { useModelStore, useStorageStore } from '@/store';

interface FreeStorageActions {
  /** Go on with the stopped upload and open what it makes. */
  continueUpload: () => Promise<void>;
  /** The project that is open in this page was deleted. */
  onOpenProjectDeleted: () => void;
}

/**
 * Delete what is selected, then go on with the upload that waits for space, if there is one. Does nothing while the
 * server has not confirmed that the selection makes enough room for it. With nothing selected it only goes on: the
 * space may have been freed elsewhere. A refusal is in `storageStore.selectionError`, and the upload keeps waiting.
 */
export async function freeStorage({ continueUpload, onOpenProjectDeleted }: FreeStorageActions): Promise<void> {
  const { usage, selection, freedBytes, deleteSelection } = useStorageStore.getState();
  const { upload, project, versionsDeleted, setModelDialog } = useModelStore.getState();
  const waiting = waitingUpload(upload);
  if (!usage || freedBytes === null) return;
  if (waiting && bytesStillNeeded(waiting, usage, selection, freedBytes) > 0) return;

  if (!isEmptySelection(selection)) {
    const deleted = await deleteSelection();
    if (!deleted) return;
    const openId = project?.project_id;
    if (openId && deleted.project_ids.includes(openId)) {
      onOpenProjectDeleted();
      return;
    }
    const versions = deleted.versions.filter((v) => v.project_id === openId).map((v) => v.version);
    if (openId && versions.length > 0) versionsDeleted(openId, versions);
  }
  if (!waiting) return;
  setModelDialog(null);
  await continueUpload();
}
