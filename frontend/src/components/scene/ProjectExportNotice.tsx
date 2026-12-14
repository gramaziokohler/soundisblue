'use client';

/** Progress and outcome of one project's export, below its card in the project list. */

import { Notice } from '@/components/ui/Notice';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { useProjectExportStore } from '@/store';
import { LOCAL_PROJECT } from '@/utils/constants';

/** Renders nothing while there is nothing to tell. */
export function ProjectExportNotice({ projectId }: { projectId: string }) {
  const entry = useProjectExportStore((s) => s.exports[projectId]);
  if (!entry) return null;
  const dismiss = () => useProjectExportStore.getState().dismissExport(projectId);

  if (entry.phase === 'error') {
    return <Notice type="error" message={`${LOCAL_PROJECT.EXPORT_FAILED}: ${entry.error}`} onDismiss={dismiss} />;
  }
  if (entry.skipped) {
    const { count, names } = entry.skipped;
    const more = count > names.length ? ', …' : '';
    return (
      <Notice type="warning" message={`${count} ${LOCAL_PROJECT.EXPORT_SKIPPED}: ${names.join(', ')}${more}`} onDismiss={dismiss} />
    );
  }

  const { status } = entry;
  const isQueued = !!status?.queue_position && status.progress === 0;
  const title = isQueued
    ? `${LOCAL_PROJECT.EXPORT_QUEUED} (${status.queue_position} of ${status.queue_total})`
    : LOCAL_PROJECT.EXPORTING;
  const fraction = (status?.progress ?? 0) / 100;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs text-primary">
        {title}
        <span className="ml-1 tabular-nums">{Math.round(fraction * 100)}%</span>
      </p>
      <ProgressBar value={fraction} label={title} />
      {status?.status_text && <p className="text-xxs text-secondary-hover">{status.status_text}</p>}
    </div>
  );
}
