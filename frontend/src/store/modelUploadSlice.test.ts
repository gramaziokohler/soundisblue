import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
import { apiService } from '@/services/api';
import { selectIsUploading, selectPendingRevision, useModelStore } from '@/store';
import type { ModelImportJob, ModelImportResult, ProjectInfo, UploadStatusResponse } from '@/types';
import { ApiError } from '@/utils/api-error';

const file = new File(['abcdef'], 'hall.3dm');
const project: ProjectInfo = {
  project_id: 'p1', name: 'Hall', save_revision: 1, model_revision: 5, import_units: null, import_up_axis: null,
  model_bytes: 0, created_at: '', updated_at: '',
};
const committed: ModelImportResult = {
  status: 'committed', project_id: 'p1', revision: 6, version: 6, n_objects: 1, n_triangles: 1, n_skipped: 0,
  warnings: [{ code: 'no_render_mesh', source_type: 'Brep', count: 2, remedy: 'Save with shaded meshes.' }],
};
const needsSpace: ModelImportResult = {
  status: 'needs_space', project_id: 'p1', upload_id: 'u1', needed_bytes: 5, used_bytes: 9, limit_bytes: 10,
};
const job = (change: Partial<ModelImportJob> = {}): ModelImportJob => ({
  status: 'running', progress: 30, status_text: 'Reading the file', queue_position: null, queue_total: null,
  result: null, error: null, ...change,
});
const done = (result: ModelImportResult) => job({ status: 'completed', progress: 100, result });

const store = () => useModelStore.getState();

const api = {
  versions: vi.spyOn(apiService, 'getProjectVersions'),
  start: vi.spyOn(apiService, 'startUpload'),
  status: vi.spyOn(apiService, 'getUpload'),
  part: vi.spyOn(apiService, 'putUploadPart'),
  complete: vi.spyOn(apiService, 'completeUpload'),
  job: vi.spyOn(apiService, 'getModelImportJob'),
  cancel: vi.spyOn(apiService, 'cancelModelImport'),
  reimport: vi.spyOn(apiService, 'reimportModel'),
  discard: vi.spyOn(apiService, 'discardUpload'),
};

let received: number[] = [];
const status = (): UploadStatusResponse => ({
  upload_id: 'u1', chunk_bytes: 4, n_parts: 2, file_name: 'hall.3dm', size: 6, received, project_id: 'p1', job_id: null,
});

beforeEach(() => {
  vi.useFakeTimers();
  received = [];
  for (const spy of Object.values(api)) spy.mockReset();
  api.versions.mockResolvedValue([]);
  api.start.mockImplementation(async () => status());
  api.status.mockImplementation(async () => status());
  api.part.mockImplementation(async (_id, part) => {
    received = [...received, part];
    return status();
  });
  api.complete.mockResolvedValue({ job_id: 'job1', position: 2, total: 3, project_id: 'p1' });
  api.job.mockResolvedValue(done(committed));
  api.cancel.mockResolvedValue();
  api.discard.mockResolvedValue();
  store().cancelUpload();
  store().setModelDialog(null);
  api.discard.mockClear();
  store().openProject(null);
  store().openProject(project);
});
afterEach(() => { vi.useRealTimers(); });

async function finish<T>(promise: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return promise;
}

describe('model upload', () => {
  it('goes from the first part to the new version, and shows it even when an older one is viewed', async () => {
    store().viewRevision(4);
    api.job.mockResolvedValueOnce(job());
    const upload = store().uploadModel(file, 'p1');
    expect(store().upload).toMatchObject({ phase: 'uploading', fileName: 'hall.3dm', sentBytes: 0, totalBytes: 6 });
    expect(selectIsUploading(store())).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(store().upload).toMatchObject({
      phase: 'importing', uploadId: 'u1', sentBytes: 6, jobId: 'job1', job: { progress: 30, status_text: 'Reading the file' },
    });

    expect(await finish(upload)).toEqual(committed);
    expect(store()).toMatchObject({ upload: { phase: 'committed', result: committed }, viewedRevision: null, headRevision: 6 });
    expect(selectIsUploading(store())).toBe(false);
    expect(selectPendingRevision(store())).toBe(6);
  });

  it('imports a project file as a new project, also one without a model, and again with the same kind', async () => {
    const imported: ModelImportResult = {
      status: 'committed', project_id: 'p2', name: 'Hall', revision: null, version: null, n_objects: 0, n_triangles: 0,
    };
    api.job.mockResolvedValueOnce(done(needsSpace)).mockResolvedValue(done(imported));
    api.complete.mockResolvedValue({ job_id: 'job1', position: 1, total: 1, project_id: 'p2' });
    expect(await finish(store().importProject(new File(['abcdef'], 'hall.sibproj')))).toBeNull();
    api.complete.mockRejectedValueOnce(new ApiError('Gone.', 404)); // expired: `continueUpload` starts again
    expect(await finish(store().continueUpload())).toEqual(imported);
    const request = { kind: 'project', file_name: 'hall.sibproj', size: 6, project_id: undefined };
    expect(api.start.mock.calls).toEqual([[request], [request]]);
    expect(store()).toMatchObject({ headRevision: 5, upload: { kind: 'project', projectId: 'p2' } });
  });

  it('ignores a second file while one is on its way', async () => {
    const first = store().uploadModel(file, 'p1');
    expect(await store().uploadModel(new File(['x'], 'other.obj'))).toBeNull();
    expect(store().upload?.fileName).toBe('hall.3dm');
    await finish(first);
    expect(api.start).toHaveBeenCalledTimes(1);
  });

  it('imports the same upload again after needs_space, without sending a part twice', async () => {
    api.job.mockResolvedValueOnce(done(needsSpace));
    expect(await finish(store().uploadModel(file, 'p1'))).toBeNull();
    expect(store().upload).toMatchObject({ phase: 'needs_space', needsSpace, uploadId: 'u1' });
    expect(store().modelDialog).toBe('storage');

    expect(await finish(store().continueUpload())).toEqual(committed);
    expect(store().upload).toMatchObject({ phase: 'committed', needsSpace: null });
    expect(api.start).toHaveBeenCalledTimes(1);
    expect(api.part).toHaveBeenCalledTimes(2);
    expect(api.complete).toHaveBeenCalledTimes(2);
  });

  it('makes another project when the one it had made was deleted while it waited', async () => {
    api.job.mockResolvedValueOnce(done(needsSpace));
    await finish(store().uploadModel(file));
    api.complete.mockRejectedValueOnce(new ApiError('This project does not exist.', 404));
    expect(await finish(store().continueUpload())).toEqual(committed);
    expect(api.start.mock.calls.map(([request]) => request.project_id)).toEqual([undefined, undefined]);
  });

  it('keeps reason and status of a failure, and continues from the parts that arrived', async () => {
    api.part.mockImplementation(async (_id, part) => {
      if (part === 1) throw new ApiError('Part 1 arrived incomplete.', 400);
      received = [part];
      return status();
    });
    expect(await finish(store().uploadModel(file, 'p1'))).toBeNull();
    expect(store().upload).toMatchObject({ phase: 'error', error: 'Part 1 arrived incomplete.', errorStatus: 400 });

    api.part.mockClear().mockImplementation(async () => status());
    expect(await finish(store().continueUpload())).toEqual(committed);
    expect(api.part.mock.calls.map(([, part]) => part)).toEqual([1]);
    expect(store().upload).toMatchObject({ phase: 'committed', error: null, errorStatus: null });
  });

  it('reports full storage before the upload begins', async () => {
    api.start.mockRejectedValueOnce(new ApiError('Your model storage is full.', 507));
    await finish(store().uploadModel(file, 'p1'));
    expect(store().upload).toMatchObject({ phase: 'error', errorStatus: 507, uploadId: null });
    expect(store().modelDialog).toBe('storage');
    expect(api.part).not.toHaveBeenCalled();

    // Nothing is on the server yet: going on starts the upload.
    expect(await finish(store().continueUpload())).toEqual(committed);
    expect(api.start).toHaveBeenCalledTimes(2);
    expect(api.complete).toHaveBeenCalledTimes(1);
  });

  it('opens no storage dialog for another failure', async () => {
    api.start.mockRejectedValueOnce(new ApiError('The disk of the server is nearly full.', 503));
    api.start.mockRejectedValue(new ApiError('No.', 400));
    await finish(store().uploadModel(file, 'p1'));
    expect(store()).toMatchObject({ upload: { phase: 'error' }, modelDialog: null });
  });

  it('discards an upload that waits for space, and one that makes way for another', async () => {
    api.job.mockResolvedValueOnce(done(needsSpace)).mockResolvedValueOnce(done(needsSpace));
    await finish(store().uploadModel(file, 'p1'));
    await finish(store().uploadModel(file, 'p1'));
    expect(api.discard.mock.calls).toEqual([['u1']]);
    api.discard.mockRejectedValueOnce(new ApiError('Busy.', 409)); // the server removes it later
    store().cancelUpload();
    await finish(Promise.resolve());
    expect(api.discard).toHaveBeenCalledTimes(2);
    expect(store().upload).toBeNull();
  });

  it('leaves a finished upload alone when its notice is closed', async () => {
    await finish(store().uploadModel(file, 'p1'));
    store().cancelUpload();
    expect(api.discard).not.toHaveBeenCalled();
  });

  it('cancels while parts are on their way', async () => {
    api.part.mockImplementation((_id, _part, _body, signal) =>
      new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason))));
    const upload = store().uploadModel(file, 'p1');
    await vi.advanceTimersByTimeAsync(0);
    store().cancelUpload();
    expect(store().upload).toBeNull();
    expect(await finish(upload)).toBeNull();
    expect(store().upload).toBeNull();
    expect(api.complete).not.toHaveBeenCalled();
  });

  it('cancels the job of a running import', async () => {
    api.job.mockResolvedValue(job());
    const upload = store().uploadModel(file, 'p1');
    await vi.advanceTimersByTimeAsync(0);
    store().cancelUpload();
    expect(await finish(upload)).toBeNull();
    expect(api.cancel.mock.calls).toEqual([['job1']]);
    expect(api.discard).toHaveBeenLastCalledWith('u1');
    expect(store().upload).toBeNull();
  });

  it('cancels a job that was queued while the user cancelled', async () => {
    api.complete.mockImplementationOnce(async () => {
      store().cancelUpload();
      return { job_id: 'job1', position: 1, total: 1, project_id: 'p1' };
    });
    expect(await finish(store().uploadModel(file, 'p1'))).toBeNull();
    expect(api.cancel.mock.calls).toEqual([['job1']]);
    expect(api.discard).toHaveBeenLastCalledWith('u1');
    expect(api.job).not.toHaveBeenCalled();
  });

  it('goes on while another project is opened, and leaves that one alone', async () => {
    const upload = store().uploadModel(file);
    store().openProject({ ...project, project_id: 'p2', model_revision: 1 });
    expect(await finish(upload)).toEqual(committed);
    expect(store()).toMatchObject({ headRevision: 1, upload: { phase: 'committed', projectId: 'p1' } });
  });
});

describe('re-import of the kept file', () => {
  const queued = { job_id: 'job1', position: 1, total: 1, project_id: 'p1', upload_id: 'u1' };

  it('makes a new version without sending the file, and remembers the options', async () => {
    api.reimport.mockResolvedValueOnce(queued);
    store().viewRevision(4);
    const reimport = store().reimportModel({ import_units: 'cm', import_up_axis: null });
    expect(selectIsUploading(store())).toBe(true);
    expect(await finish(reimport)).toEqual(committed);
    expect(api.reimport).toHaveBeenCalledWith('p1', { import_units: 'cm', import_up_axis: null });
    expect(api.start).not.toHaveBeenCalled();
    expect(store()).toMatchObject({
      project: { import_units: 'cm' }, headRevision: 6, viewedRevision: null, upload: { phase: 'committed', isReimport: true },
    });
  });

  it('goes on after needs_space', async () => {
    api.reimport.mockResolvedValueOnce(queued);
    api.job.mockResolvedValueOnce(done(needsSpace));
    expect(await finish(store().reimportModel({ import_units: 'cm' }))).toBeNull();
    expect(store().upload).toMatchObject({ phase: 'needs_space', uploadId: 'u1' });
    expect(await finish(store().continueUpload())).toEqual(committed);
    expect(api.complete.mock.calls).toEqual([['u1']]);
    expect(api.part).not.toHaveBeenCalled();
  });

  it('has nothing to continue when the server refused it, and leaves the options alone', async () => {
    api.reimport.mockRejectedValueOnce(new ApiError('This project has no uploaded model file.', 404));
    expect(await finish(store().reimportModel({ import_units: 'cm' }))).toBeNull();
    expect(store()).toMatchObject({ project: { import_units: null }, upload: { phase: 'error', errorStatus: 404 } });
    expect(await store().continueUpload()).toBeNull();
    expect(store().upload?.phase).toBe('error');
  });
});
