import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
import { apiService } from '@/services/api';
import { useModelStore, useStorageStore } from '@/store';
import type { ModelImportJob, ModelImportResult, ProjectInfo, StorageUsageResponse, UploadStatusResponse } from '@/types';
import { ApiError } from '@/utils/api-error';
import { freeStorage } from './free-storage';

const file = new File(['abcdef'], 'hall.3dm');
const project: ProjectInfo = {
  project_id: 'p1', name: 'Hall', save_revision: 1, model_revision: 3, import_units: null, import_up_axis: null,
  model_bytes: 60, created_at: '', updated_at: '',
};
const version = (n: number) => ({
  version: n, revision: n, created_at: '', file_name: null, bytes: 40, freeable_bytes: 5, in_use: false, n_simulations: 0,
});
const full: StorageUsageResponse = {
  used_bytes: 100, limit_bytes: 100,
  projects: [
    { project_id: 'p1', name: 'Hall', model_bytes: 60, source_bytes: 0, versions: [3, 2, 1].map(version) },
    { project_id: 'p2', name: 'Old', model_bytes: 40, source_bytes: 0, versions: [version(1)] },
  ],
};
const done = (result: ModelImportResult): ModelImportJob => ({
  status: 'completed', progress: 100, status_text: '', queue_position: null, queue_total: null, error: null, result,
});
const needsSpace = done({
  status: 'needs_space', project_id: 'p1', upload_id: 'u1', needed_bytes: 30, used_bytes: 100, limit_bytes: 100,
});
const committed = done({
  status: 'committed', project_id: 'p1', revision: 4, version: 4, n_objects: 1, n_triangles: 1, n_skipped: 0, warnings: [],
});
const sent: UploadStatusResponse = {
  upload_id: 'u1', chunk_bytes: 6, n_parts: 1, file_name: 'hall.3dm', size: 6, received: [], project_id: 'p1', job_id: null,
};

const api = {
  usage: vi.spyOn(apiService, 'getStorageUsage'),
  free: vi.spyOn(apiService, 'freeStorage'),
  versions: vi.spyOn(apiService, 'getProjectVersions'),
  start: vi.spyOn(apiService, 'startUpload'),
  part: vi.spyOn(apiService, 'putUploadPart'),
  complete: vi.spyOn(apiService, 'completeUpload'),
  job: vi.spyOn(apiService, 'getModelImportJob'),
  discard: vi.spyOn(apiService, 'discardUpload'),
};
const storage = () => useStorageStore.getState();
const model = () => useModelStore.getState();
const actions = {
  continueUpload: vi.fn(async () => { await model().continueUpload(); }),
  onOpenProjectDeleted: vi.fn(),
};
const settle = () => vi.runAllTimersAsync();
async function free() {
  const running = freeStorage(actions);
  await settle();
  await running;
}

beforeEach(async () => {
  vi.useFakeTimers();
  for (const spy of [...Object.values(api), ...Object.values(actions)]) spy.mockClear();
  api.usage.mockResolvedValue(full);
  api.free.mockResolvedValue({ freed_bytes: 7 });
  api.versions.mockResolvedValue([]);
  api.start.mockResolvedValue(sent);
  api.part.mockResolvedValue({ ...sent, received: [0] });
  api.complete.mockResolvedValue({ job_id: 'j1', position: 1, total: 1, project_id: 'p1' });
  api.job.mockResolvedValue(committed);
  api.discard.mockResolvedValue();
  useStorageStore.setState(useStorageStore.getInitialState());
  model().cancelUpload();
  model().setModelDialog(null);
  model().openProject(null);
  model().openProject(project);
  await storage().load();
  await settle();
  api.usage.mockClear();
  api.discard.mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe('the selection total', () => {
  it('comes from dry_run, never from adding up the versions', async () => {
    storage().toggleVersion('p1', 1);
    expect(storage().freedBytes).toBeNull();
    await settle();
    expect(storage().freedBytes).toBe(7); // the list says 5
    api.free.mockResolvedValue({ freed_bytes: 35 });
    storage().toggleVersion('p1', 2);
    await settle();
    expect(storage().freedBytes).toBe(35); // the list says 5 + 5
    expect(api.free.mock.calls.map(([request]) => request.dry_run)).toEqual([true, true]);
    expect(api.free).toHaveBeenLastCalledWith({
      versions: [{ project_id: 'p1', version: 1 }, { project_id: 'p1', version: 2 }], project_ids: [], dry_run: true,
    });
    storage().clearSelection();
    expect(storage().freedBytes).toBe(0);
    expect(api.free).toHaveBeenCalledTimes(2);
  });

  it('ignores the late answer for an earlier selection', async () => {
    let answerFirst: (value: { freed_bytes: number }) => void = () => {};
    api.free.mockReturnValueOnce(new Promise((resolve) => { answerFirst = resolve; }));
    storage().toggleVersion('p1', 1);
    storage().toggleProject('p2');
    await settle();
    answerFirst({ freed_bytes: 999 });
    await settle();
    expect(storage().freedBytes).toBe(7);
  });

  it('drops what cannot go any more when the server refuses it', async () => {
    api.free.mockRejectedValueOnce(new ApiError('version 1 is used by a simulation that is not finished', 409));
    const [hall, old] = full.projects;
    const inUse = { ...hall, versions: hall.versions.map((v) => ({ ...v, in_use: v.version === 1 })) };
    api.usage.mockResolvedValue({ ...full, projects: [inUse, old] });
    storage().toggleVersion('p1', 1);
    await settle();
    expect(storage()).toMatchObject({ selection: { versions: [], project_ids: [] }, freedBytes: 0 });
    expect(storage().usage?.projects[0].versions[2].in_use).toBe(true);
  });
});

describe('deleting', () => {
  it('reads usage and versions again, and leaves the open project open', async () => {
    const after = { ...full, used_bytes: 93 };
    storage().toggleVersion('p1', 1);
    await settle();
    api.usage.mockResolvedValue(after);
    api.versions.mockClear();
    await free();
    expect(api.free).toHaveBeenLastCalledWith({ versions: [{ project_id: 'p1', version: 1 }], project_ids: [], dry_run: false });
    expect(storage()).toMatchObject({ usage: after, selection: { versions: [] }, isDeleting: false });
    expect(api.versions).toHaveBeenCalledWith('p1');
    expect(actions.onOpenProjectDeleted).not.toHaveBeenCalled();
    expect(actions.continueUpload).not.toHaveBeenCalled();
  });

  it('goes Home when the open project is among them', async () => {
    storage().toggleProject('p1');
    await settle();
    await free();
    expect(actions.onOpenProjectDeleted).toHaveBeenCalledTimes(1);
  });

  it('keeps the selection and says why when it is refused', async () => {
    storage().toggleProject('p2');
    await settle();
    api.free.mockRejectedValueOnce(new ApiError('The server is busy.', 503));
    await free();
    expect(storage()).toMatchObject({ selectionError: 'The server is busy.', selection: { project_ids: ['p2'] }, isDeleting: false });
    expect(actions.onOpenProjectDeleted).not.toHaveBeenCalled();
  });
});

describe('delete and continue', () => {
  const upload = async () => {
    void model().uploadModel(file, 'p1');
    await settle();
  };

  it('completes the same upload again after needs_space, without a second upload', async () => {
    api.job.mockResolvedValueOnce(needsSpace);
    await upload();
    expect(model().modelDialog).toBe('storage');

    storage().toggleVersion('p1', 1); // frees 7 of 30
    await settle();
    await free();
    expect(api.free.mock.calls.filter(([request]) => !request.dry_run)).toEqual([]); // not enough: nothing is deleted
    expect(actions.continueUpload).not.toHaveBeenCalled();

    api.free.mockResolvedValue({ freed_bytes: 40 });
    storage().toggleProject('p2');
    await settle();
    await free();
    expect(model()).toMatchObject({ modelDialog: null, upload: { phase: 'committed' } });
    expect(api.complete.mock.calls).toEqual([['u1'], ['u1']]);
    expect(api.start).toHaveBeenCalledTimes(1);
    expect(api.part).toHaveBeenCalledTimes(1);
  });

  it('starts the upload after it was refused at the start: there is nothing to complete yet', async () => {
    api.start.mockRejectedValueOnce(new ApiError('Your model storage is full.', 507));
    await upload();
    expect(model().modelDialog).toBe('storage');
    expect(api.complete).not.toHaveBeenCalled();

    storage().toggleVersion('p1', 1);
    await settle();
    await free();
    expect(model().upload?.phase).toBe('committed');
    expect(api.start).toHaveBeenCalledTimes(2);
    expect(api.part).toHaveBeenCalledTimes(1);
    expect(api.complete).toHaveBeenCalledTimes(1);
  });

  it('only goes on when the space was freed elsewhere', async () => {
    api.job.mockResolvedValueOnce(needsSpace);
    await upload();
    api.usage.mockResolvedValue({ ...full, used_bytes: 60 });
    await storage().load();
    await free();
    expect(api.free).not.toHaveBeenCalled();
    expect(model().upload?.phase).toBe('committed');
  });

  it('keeps the upload waiting when the deletion is refused', async () => {
    api.job.mockResolvedValueOnce(needsSpace);
    await upload();
    api.free.mockResolvedValueOnce({ freed_bytes: 40 }).mockRejectedValueOnce(new ApiError('The server is busy.', 503));
    storage().toggleProject('p2');
    await settle();
    await free();
    expect(model()).toMatchObject({ modelDialog: 'storage', upload: { phase: 'needs_space' } });
    expect(api.complete).toHaveBeenCalledTimes(1);
  });
});

describe('the usage line', () => {
  it('follows an import into another project and the version list of the open one', async () => {
    api.versions.mockResolvedValue([]);
    await model().fetchVersions();
    await settle();
    expect(api.usage).toHaveBeenCalledTimes(1);
    model().openProject(null);
    api.usage.mockClear();
    void model().uploadModel(file);
    await settle();
    expect(api.usage).toHaveBeenCalledTimes(1);
  });

  it('asks for nothing until somebody looks at it', async () => {
    useStorageStore.setState(useStorageStore.getInitialState());
    await model().fetchVersions();
    await settle();
    expect(api.usage).not.toHaveBeenCalled();
  });
});
