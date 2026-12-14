"use client";

/** Live status of the model upload (bytes sent, then the import job) for the scene loading overlay. */

import { ProgressBar } from '@/components/ui/ProgressBar';
import { useModelStore } from '@/store';
import { MODEL_UPLOAD_LABELS } from '@/utils/constants';
import { formatBytes } from '@/utils/formatBytes';

/** Renders nothing without an upload. */
export function ModelUploadProgress() {
  const upload = useModelStore((s) => s.upload);
  if (!upload) return null;

  const { kind, phase, job, sentBytes, totalBytes } = upload;
  const isProject = kind === 'project';
  let title: string = isProject ? MODEL_UPLOAD_LABELS.UPLOADING_PROJECT : MODEL_UPLOAD_LABELS.UPLOADING;
  let fraction = totalBytes > 0 ? sentBytes / totalBytes : 0;
  let detail = `${formatBytes(sentBytes)} of ${formatBytes(totalBytes)}`;
  if (phase !== 'uploading') {
    const isQueued = !!job?.queue_position && job.progress === 0;
    title = isQueued ? `${MODEL_UPLOAD_LABELS.QUEUED} (${job.queue_position} of ${job.queue_total})` : isProject ? MODEL_UPLOAD_LABELS.IMPORTING_PROJECT : MODEL_UPLOAD_LABELS.IMPORTING;
    fraction = (job?.progress ?? 0) / 100;
    detail = job?.status_text ?? '';
  }

  return (
    <div className="flex w-64 flex-col items-center gap-2 text-center">
      <p className="text-xs text-primary">
        {title}
        <span className="ml-1 tabular-nums">{Math.round(fraction * 100)}%</span>
      </p>
      <ProgressBar value={fraction} label={title} />
      {detail && <p className="text-xxs tabular-nums text-secondary-hover">{detail}</p>}
    </div>
  );
}
