'use client';

/** Dialog about the user's model storage: delete versions and projects, also to make room for an upload that waits. */

import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { StorageProjectRow } from '@/components/scene/StorageProjectRow';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { ModalShell } from '@/components/ui/ModalShell';
import { Notice } from '@/components/ui/Notice';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { Spinner } from '@/components/ui/Spinner';
import { freeStorage } from '@/lib/project/free-storage';
import {
  bytesStillNeeded,
  describeSelection,
  isEmptySelection,
  sortedProjects,
  waitingUpload,
} from '@/lib/project/storage-selection';
import { useModelStore, useStorageStore } from '@/store';
import { LOCAL_PROJECT, MODEL_STORAGE } from '@/utils/constants';
import { formatBytes, formatUsage } from '@/utils/formatBytes';

interface StorageDialogProps {
  onClose: () => void;
  /** Go on with the stopped upload and open what it makes. */
  onContinueUpload: () => Promise<void>;
  /** The project that is open in this page was deleted. */
  onOpenProjectDeleted: () => void;
}

/** Why the dialog opened by itself: what the upload needs and what there is. */
function WaitingUploadText() {
  const upload = useModelStore((s) => waitingUpload(s.upload));
  const usage = useStorageStore((s) => s.usage);
  if (!upload) return null;
  const { needsSpace, fileName } = upload;
  const used = usage ?? needsSpace;
  const inUse = used && `${formatUsage(used.used_bytes, used.limit_bytes)} are in use`;
  if (!needsSpace) {
    return (
      <p className="mv-warning-box">
        “{fileName}” was not uploaded, because your model storage is full{inUse && `: ${inUse}`}. How much the model
        needs is known only after its import. Delete what you no longer need to start the upload.
      </p>
    );
  }
  return (
    <p className="mv-warning-box">
      “{fileName}” does not fit: it needs {formatBytes(needsSpace.needed_bytes)}, and {inUse}. Delete what you no
      longer need to finish the import. The file is not uploaded again.
    </p>
  );
}

/**
 * Mount while open. With an upload that waits for space (`modelStore.upload`), deleting enough goes on with it, and
 * "Cancel" discards it; closing the dialog keeps it waiting.
 *
 * Usage:
 * ```tsx
 * {isStorageOpen && <StorageDialog onClose={close} onContinueUpload={goOn} onOpenProjectDeleted={goHome} />}
 * ```
 */
export function StorageDialog({ onClose, onContinueUpload, onOpenProjectDeleted }: StorageDialogProps) {
  const { usage, isLoading, loadError, selection, freedBytes, selectionError, isDeleting } = useStorageStore(
    useShallow((s) => ({
      usage: s.usage, isLoading: s.isLoading, loadError: s.loadError, selection: s.selection,
      freedBytes: s.freedBytes, selectionError: s.selectionError, isDeleting: s.isDeleting,
    })),
  );
  const upload = useModelStore((s) => waitingUpload(s.upload));
  const openProjectId = useModelStore((s) => s.project?.project_id ?? null);
  // The selection the question was asked about: any other one closes it.
  const [confirmed, setConfirmed] = useState<typeof selection | null>(null);
  const isConfirming = confirmed === selection;

  useEffect(() => {
    useStorageStore.getState().clearSelection();
    void useStorageStore.getState().load();
    return () => useStorageStore.getState().clearSelection();
  }, []);

  const projects = useMemo(() => (usage ? sortedProjects(usage) : []), [usage]);
  const isEmpty = isEmptySelection(selection);
  const missing = upload && usage && freedBytes !== null ? bytesStillNeeded(upload, usage, selection, freedBytes) : 0;
  const isReady = usage !== null && freedBytes !== null && !isDeleting && missing === 0;

  const run = () => void freeStorage({ continueUpload: onContinueUpload, onOpenProjectDeleted });
  const cancelUpload = () => {
    useModelStore.getState().cancelUpload();
    onClose();
  };

  let total = 'Nothing selected';
  if (!isEmpty) total = freedBytes === null ? 'Calculating…' : `Selected: frees ${formatBytes(freedBytes)}`;
  if (selectionError) total = 'The selection cannot be deleted';

  const question =
    usage && freedBytes !== null
      ? `Delete ${describeSelection(selection, usage)}? This frees ${formatBytes(freedBytes)} and cannot be undone.` +
        (selection.project_ids.length > 0 ? ` ${LOCAL_PROJECT.DELETE_WARNING}` : '') +
        (openProjectId && selection.project_ids.includes(openProjectId) ? ' The open project is among them.' : '')
      : '';

  return (
    <ModalShell title="Model storage" onClose={onClose} width={MODEL_STORAGE.DIALOG_WIDTH}>
      <div className="card-stack--md text-xs">
        <WaitingUploadText />
        {usage && (
          <div className="card-field">
            <span className="mv-muted">{formatUsage(usage.used_bytes, usage.limit_bytes)} used</span>
            <ProgressBar value={usage.used_bytes / usage.limit_bytes} label="Model storage used" />
          </div>
        )}
        {loadError && <Notice type="error" message={`The storage could not be read: ${loadError}`} />}
        {loadError && (
          <button type="button" className="mv-btn self-start" onClick={() => void useStorageStore.getState().load()}>
            Try again
          </button>
        )}
        {!usage && isLoading && <div className="flex justify-center py-3"><Spinner size={18} /></div>}
        {usage && projects.length === 0 && <EmptyState message="No models are stored." />}
        {projects.length > 0 && (
          <>
            <ul className="storage-list">
              {projects.map((project) => <StorageProjectRow key={project.project_id} project={project} />)}
            </ul>
            <p className="mv-hint">
              Versions share the objects that did not change, so several together can free more than their single sizes.
              Simulation results stay when a version is deleted.
            </p>
          </>
        )}
        {selectionError && <Notice type="error" message={selectionError} />}

        {isConfirming && !isEmpty && question ? (
          <ConfirmDialog
            message={question}
            variant="danger"
            confirmLabel={upload ? 'Delete and continue' : 'Delete'}
            disabled={isDeleting}
            disableConfirm={!isReady}
            onConfirm={run}
            onCancel={() => setConfirmed(null)}
          />
        ) : (
          <div className="flex items-center gap-2">
            <span className="flex-1 tabular-nums" role="status">
              {total}
              {upload && missing > 0 && (
                <span className="mv-hint block">
                  {upload.needsSpace ? `${formatBytes(missing)} more are needed` : 'Free some space to go on'}
                </span>
              )}
            </span>
            <button type="button" className="mv-btn" onClick={upload ? cancelUpload : onClose}>
              {upload ? 'Cancel' : 'Close'}
            </button>
            <button
              type="button"
              className="mv-btn mv-btn--primary"
              disabled={!isReady || (isEmpty && !upload)}
              onClick={isEmpty ? run : () => setConfirmed(selection)}
            >
              {upload ? (isEmpty && isReady ? 'Continue' : 'Delete and continue…') : 'Delete…'}
            </button>
          </div>
        )}
      </div>
    </ModalShell>
  );
}
