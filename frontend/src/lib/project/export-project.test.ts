import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportProjectFile, type ProjectExportApi } from '@/lib/project/export-project';
import type { ProjectExportResult, ProjectJob } from '@/types';
import { MODEL_UPLOAD } from '@/utils/constants';

const result: ProjectExportResult = {
  status: 'exported', export_id: 'e1', file_name: 'Hall.sibproj', size_bytes: 10, n_skipped: 0, skipped: [],
};
const job = (change: Partial<ProjectJob<ProjectExportResult>>): ProjectJob<ProjectExportResult> => ({
  status: 'running', progress: 50, status_text: '', queue_position: null, queue_total: null,
  result: null, error: null, ...change,
});

function fakeApi(...jobs: ProjectJob<ProjectExportResult>[]) {
  const getProjectExportJob = vi.fn<ProjectExportApi['getProjectExportJob']>();
  jobs.forEach((next) => getProjectExportJob.mockResolvedValueOnce(next));
  return {
    startProjectExport: vi.fn<ProjectExportApi['startProjectExport']>(async () => ({ job_id: 'j1', position: 1, total: 1 })),
    getProjectExportJob,
    projectExportUrl: (exportId: string) => `/exports/${exportId}`,
  };
}

/** Let every poll pass, then give the outcome. */
async function settle<T>(promise: Promise<T>): Promise<PromiseSettledResult<T>> {
  const outcome = Promise.allSettled([promise]);
  await vi.advanceTimersByTimeAsync(MODEL_UPLOAD.JOB_POLL_INTERVAL_MS * 3);
  return (await outcome)[0];
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('exportProjectFile', () => {
  it('saves first, follows the job and downloads the file under the server’s name', async () => {
    const api = fakeApi(job({}), job({ status: 'completed', progress: 100, result }));
    const flushSave = vi.fn(async () => {
      expect(api.startProjectExport).not.toHaveBeenCalled();
      return 3;
    });
    const download = vi.fn();
    const onStatus = vi.fn();
    const outcome = await settle(exportProjectFile(api, 'p1', { flushSave, download, onStatus }));
    expect(outcome).toEqual({ status: 'fulfilled', value: result });
    expect(flushSave).toHaveBeenCalledOnce();
    expect(api.startProjectExport).toHaveBeenCalledWith('p1');
    expect(onStatus).toHaveBeenCalledTimes(3);
    expect(download).toHaveBeenCalledWith('/exports/e1', 'Hall.sibproj');
  });

  it('exports nothing when the open project cannot be saved', async () => {
    const api = fakeApi();
    const download = vi.fn();
    const outcome = await settle(exportProjectFile(api, 'p1', { flushSave: async () => null, download }));
    expect(outcome.status).toBe('rejected');
    expect(api.startProjectExport).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it('rejects with the job’s reason and downloads nothing', async () => {
    const api = fakeApi(job({ status: 'error', error: 'Disk is full.' }));
    const download = vi.fn();
    const outcome = await settle(exportProjectFile(api, 'p1', { download }));
    expect(outcome).toMatchObject({ status: 'rejected', reason: new Error('Disk is full.') });
    expect(download).not.toHaveBeenCalled();
  });
});
