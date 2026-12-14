/** How far a running model upload is, in words and as a fraction. */

import type { ModelStoreState } from '@/store/modelStore';
import { MODEL_UPLOAD_LABELS } from '@/utils/constants';
import { formatBytes } from '@/utils/formatBytes';

interface UploadProgress {
  title: string;
  /** 0 to 1, of the present phase: sending the file, then its import. */
  fraction: number;
  detail: string;
}

export function describeUploadProgress(upload: NonNullable<ModelStoreState['upload']>): UploadProgress {
  const { kind, phase, job, sentBytes, totalBytes } = upload;
  const isProject = kind === 'project';
  if (phase === 'uploading') {
    return {
      title: isProject ? MODEL_UPLOAD_LABELS.UPLOADING_PROJECT : MODEL_UPLOAD_LABELS.UPLOADING,
      fraction: totalBytes > 0 ? sentBytes / totalBytes : 0,
      detail: `${formatBytes(sentBytes)} of ${formatBytes(totalBytes)}`,
    };
  }
  const isQueued = !!job?.queue_position && job.progress === 0;
  const importing = isProject ? MODEL_UPLOAD_LABELS.IMPORTING_PROJECT : MODEL_UPLOAD_LABELS.IMPORTING;
  return {
    title: isQueued ? `${MODEL_UPLOAD_LABELS.QUEUED} (${job.queue_position} of ${job.queue_total})` : importing,
    fraction: (job?.progress ?? 0) / 100,
    detail: job?.status_text ?? '',
  };
}
