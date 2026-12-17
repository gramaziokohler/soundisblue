'use client';

/** Strips at the top of the viewer about the model: a failed update, the upload and its result, the version banner, and paused live updates. */

import { CloseIcon } from '@/components/ui/Card';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { isWaitingForSpace, resumeStep } from '@/lib/model/upload-resume';
import { uploadProblem } from '@/lib/project/upload-problem';
import { describeUploadProgress } from '@/lib/project/upload-progress';
import { revisionLabel, selectIsUploading, selectTargetRevision, useModelStore } from '@/store';
import { LOCAL_PROJECT, PROJECT_EVENTS } from '@/utils/constants';
import { ModelVersionBanner } from './ModelVersionBanner';

function CloseButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="mv-btn mv-btn--icon" aria-label={label} onClick={onClick}>
      <CloseIcon />
    </button>
  );
}

/** A version that did not load. It stays until it loads: only an older one, which was given up, can be dismissed. */
function UpdateFailedNotice() {
  const error = useModelStore((s) => s.updateError);
  const failedRevision = useModelStore((s) => s.failedRevision);
  const loadedRevision = useModelStore((s) => s.loadedRevision);
  const versions = useModelStore((s) => s.versions);
  const canDismiss = useModelStore((s) => selectTargetRevision(s) === s.loadedRevision);
  if (error === null) return null;
  const { retryUpdate, dismissUpdateError } = useModelStore.getState();
  const what =
    loadedRevision === null
      ? LOCAL_PROJECT.MODEL_LOAD_FAILED
      : `${revisionLabel(versions, failedRevision)} could not be loaded; ${revisionLabel(versions, loadedRevision)} stays on screen`;

  return (
    <div className="mv-banner pointer-events-auto" role="alert">
      <span className="flex-1">{what}: {error}</span>
      <button type="button" className="mv-btn mv-btn--on-warning" onClick={retryUpdate}>Try again</button>
      {canDismiss && <CloseButton label="Dismiss" onClick={dismissUpdateError} />}
    </div>
  );
}

/**
 * The server refused this tab's event stream: live updates are paused until it opens again, which ends the notice.
 * It blocks nothing: saving, playing and editing go on.
 */
function LiveUpdatesPausedNotice() {
  const reason = useModelStore((s) => s.eventsBusy);
  if (reason === null) return null;
  return (
    <div className="mv-banner mv-banner--info pointer-events-auto" role="status">
      <span className="flex-1">{PROJECT_EVENTS.BUSY_NOTICE[reason]}</span>
    </div>
  );
}

/** The upload of a new version behind the model on screen, why one stopped, and what the import left out. */
function UploadNotice({ onContinueUpload }: ModelNoticesProps) {
  const upload = useModelStore((s) => s.upload);
  const projectId = useModelStore((s) => s.project?.project_id ?? null);
  const loadedRevision = useModelStore((s) => s.loadedRevision);
  if (!upload) return null;
  const { cancelUpload, setModelDialog } = useModelStore.getState();

  if (selectIsUploading({ upload })) {
    if (loadedRevision === null) return null; // the overlay shows it
    const { title, fraction, detail } = describeUploadProgress(upload);
    return (
      <div className="mv-banner mv-banner--info pointer-events-auto" role="status">
        <span className="mv-notice__progress">
          {title} <span className="tabular-nums">{Math.round(fraction * 100)}%</span>
          {detail && <span className="mv-hint"> {detail}</span>}
          <ProgressBar value={fraction} label={title} />
        </span>
        <button type="button" className="mv-btn" onClick={cancelUpload}>Cancel</button>
      </div>
    );
  }

  const problem = uploadProblem(upload);
  if (problem) {
    return (
      <div className="mv-banner pointer-events-auto" role="alert">
        <span className="flex-1">{problem}</span>
        {isWaitingForSpace(upload) && (
          <button type="button" className="mv-btn mv-btn--on-warning" onClick={() => setModelDialog('storage')}>
            Free space…
          </button>
        )}
        {resumeStep(upload) && (
          <button type="button" className="mv-btn mv-btn--on-warning" onClick={onContinueUpload}>Try again</button>
        )}
        <CloseButton label="Discard this upload" onClick={cancelUpload} />
      </div>
    );
  }

  const { result } = upload;
  // A project file import reports no warnings.
  if (!result || !('warnings' in result) || result.warnings.length === 0 || result.project_id !== projectId || result.revision !== loadedRevision) {
    return null;
  }
  const affected = result.warnings.reduce((sum, group) => sum + group.count, 0);
  const summary =
    result.n_skipped > 0
      ? `${result.n_skipped.toLocaleString('en')} object${result.n_skipped === 1 ? ' was' : 's were'} skipped`
      : `${affected.toLocaleString('en')} object${affected === 1 ? ' has' : 's have'} a problem`;
  return (
    <div className="mv-banner pointer-events-auto" role="status">
      <span className="flex-1">v{result.version} was imported, but {summary}.</span>
      <button type="button" className="mv-btn mv-btn--on-warning" onClick={() => setModelDialog('warnings')}>
        Show warnings
      </button>
      <CloseButton label="Dismiss" onClick={cancelUpload} />
    </div>
  );
}

interface ModelNoticesProps {
  /** Go on with the upload that stopped, and open what it makes. */
  onContinueUpload?: () => void;
}

/**
 * ModelNotices
 *
 * Mount once over the viewer, also while it has no model: a first load can fail too.
 *
 * Usage:
 * ```tsx
 * <ModelNotices onContinueUpload={continueUpload} />
 * ```
 */
export function ModelNotices({ onContinueUpload }: ModelNoticesProps) {
  return (
    <div className="mv-notices">
      <UpdateFailedNotice />
      <UploadNotice onContinueUpload={onContinueUpload} />
      <ModelVersionBanner />
      <LiveUpdatesPausedNotice />
    </div>
  );
}
