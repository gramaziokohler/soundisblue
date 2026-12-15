/** Exporting a project as a project file: save what is owed, run the job, download the result (plan §2.10). */

import { waitForJob } from '@/lib/model/model-upload';
import type { ProjectExportResult, ProjectExportStart, ProjectJob } from '@/types';
import { LOCAL_PROJECT } from '@/utils/constants';

/** The export calls of `apiService`. */
export interface ProjectExportApi {
  startProjectExport: (projectId: string) => Promise<ProjectExportStart>;
  getProjectExportJob: (jobId: string) => Promise<ProjectJob<ProjectExportResult>>;
  projectExportUrl: (exportId: string) => string;
}

export type ProjectExportStatus =
  Pick<ProjectJob<ProjectExportResult>, 'progress' | 'status_text' | 'queue_position' | 'queue_total'>;

export interface ExportProjectOptions {
  /**
   * For the project that is open: save what autosave still owes, and resolve with null when that is not
   * possible. Left out for every other project.
   */
  flushSave?: () => Promise<number | null>;
  onStatus?: (status: ProjectExportStatus) => void;
  /** Hand the finished file to the browser. */
  download: (url: string, fileName: string) => void;
}

const JOB_MESSAGES = {
  failed: 'The export failed.',
  cancelled: 'The export was cancelled.',
  noResult: 'The export ended without a file.',
};

/** Resolves once the download has started; rejects with the reason for the user. */
export async function exportProjectFile(
  api: ProjectExportApi,
  projectId: string,
  { flushSave, onStatus, download }: ExportProjectOptions,
): Promise<ProjectExportResult> {
  if (flushSave && (await flushSave()) === null) throw new Error(LOCAL_PROJECT.EXPORT_NOT_SAVED);
  const { job_id, position, total } = await api.startProjectExport(projectId);
  onStatus?.({ progress: 0, status_text: '', queue_position: position, queue_total: total });
  const result = await waitForJob(api.getProjectExportJob, job_id, { onStatus, messages: JOB_MESSAGES });
  download(api.projectExportUrl(result.export_id), result.file_name);
  return result;
}

/**
 * Start a download without reading the file into memory (it can be 2 GB). The server's answer is an
 * attachment with the file's name; `download` covers a same-origin server that would not say so.
 */
export function downloadFromUrl(url: string, fileName: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
}
