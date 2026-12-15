"use client";

/** Live status of the model upload (bytes sent, then the import job) for the scene loading overlay. */

import { ProgressBar } from '@/components/ui/ProgressBar';
import { describeUploadProgress } from '@/lib/project/upload-progress';
import { useModelStore } from '@/store';

/** Renders nothing without an upload. */
export function ModelUploadProgress() {
  const upload = useModelStore((s) => s.upload);
  if (!upload) return null;

  const { title, fraction, detail } = describeUploadProgress(upload);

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
