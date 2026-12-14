import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uploadModelFile, waitForModelImport, type ModelUploadApi } from '@/lib/model/model-upload';
import type { ModelImportJob, UploadStatusResponse } from '@/types';
import { ApiError } from '@/utils/api-error';
import { MODEL_UPLOAD } from '@/utils/constants';

const CHUNK = 4;
/** 18 bytes: four parts of 4 bytes and one of 2. */
const file = new File(['abcdefghijklmnopqr'], 'hall.3dm');
const N_PARTS = 5;

/** In-memory upload server; `putUploadPart` etc. can be overridden per test. */
function fakeServer(received: number[] = []) {
  const parts = new Map<number, string>(received.map((n) => [n, 'kept']));
  const status = (): UploadStatusResponse => ({
    upload_id: 'u1', chunk_bytes: CHUNK, n_parts: N_PARTS, file_name: file.name, size: file.size,
    received: [...parts.keys()].sort((a, b) => a - b), project_id: 'p1', job_id: 'job-active',
  });
  const api = {
    startUpload: vi.fn<ModelUploadApi['startUpload']>(async () => status()),
    getUpload: vi.fn<ModelUploadApi['getUpload']>(async () => status()),
    putUploadPart: vi.fn<ModelUploadApi['putUploadPart']>(async (_id, part, body) => {
      parts.set(part, await body.text());
      return status();
    }),
    completeUpload: vi.fn<ModelUploadApi['completeUpload']>(async () => ({
      job_id: 'job1', position: 1, total: 2, project_id: 'p1',
    })),
  };
  const sentParts = () => api.putUploadPart.mock.calls.map(([, part]) => part);
  return { api, parts, sentParts };
}

/** Let every retry delay pass, then give the outcome. */
async function settle<T>(promise: Promise<T>): Promise<PromiseSettledResult<T>> {
  const outcome = Promise.allSettled([promise]);
  await vi.runAllTimersAsync();
  return (await outcome)[0];
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('uploadModelFile', () => {
  it('sends every part with its exact bytes, then queues the import', async () => {
    const { api, parts } = fakeServer();
    const onStarted = vi.fn();
    const result = await settle(uploadModelFile(api, file, { projectId: 'p1', onStarted }));
    expect(result).toEqual({ status: 'fulfilled', value: { jobId: 'job1', projectId: 'p1', position: 1, total: 2 } });
    expect(api.startUpload).toHaveBeenCalledWith({ kind: 'model', file_name: 'hall.3dm', size: 18, project_id: 'p1' });
    expect(onStarted).toHaveBeenCalledWith('u1');
    expect([0, 1, 2, 3, 4].map((n) => parts.get(n))).toEqual(['abcd', 'efgh', 'ijkl', 'mnop', 'qr']);
  });

  it('counts the bytes that arrived when parts finish out of order, with bounded concurrency', async () => {
    const { api } = fakeServer();
    const store = api.putUploadPart.getMockImplementation()!;
    let active = 0;
    let mostActive = 0;
    api.putUploadPart.mockImplementation(async (id, part, body) => {
      mostActive = Math.max(mostActive, ++active);
      await new Promise((resolve) => setTimeout(resolve, (N_PARTS - part) * 100)); // the last part is the fastest
      active--;
      return store(id, part, body);
    });
    const onProgress = vi.fn();
    expect((await settle(uploadModelFile(api, file, { onProgress }))).status).toBe('fulfilled');
    const sent = onProgress.mock.calls.map(([bytes]) => bytes);
    expect(sent).toEqual([...sent].sort((a, b) => a - b));
    expect(onProgress.mock.lastCall).toEqual([18, 18]);
    expect(mostActive).toBe(MODEL_UPLOAD.PART_CONCURRENCY);
    expect(api.completeUpload).toHaveBeenCalledTimes(1);
  });

  it.each([null, 500, 503])('repeats a part after a failure with status %s', async (status) => {
    const { api, sentParts } = fakeServer();
    api.putUploadPart.mockRejectedValueOnce(new ApiError('try later', status));
    expect((await settle(uploadModelFile(api, file))).status).toBe('fulfilled');
    expect(sentParts().filter((part) => part === 0)).toHaveLength(2);
    expect(api.putUploadPart).toHaveBeenCalledTimes(N_PARTS + 1);
  });

  it('gives up after the last retry', async () => {
    const { api } = fakeServer([0, 1, 2, 3]);
    const error = new ApiError('down', 502);
    api.putUploadPart.mockRejectedValue(error);
    expect(await settle(uploadModelFile(api, file, { uploadId: 'u1' }))).toEqual({ status: 'rejected', reason: error });
    expect(api.putUploadPart).toHaveBeenCalledTimes(MODEL_UPLOAD.RETRIES + 1);
  });

  it.each([400, 404, 413])('never repeats a part refused with %s, and stops the others', async (status) => {
    const { api, sentParts } = fakeServer();
    const error = new ApiError('refused', status);
    api.putUploadPart.mockImplementation((_id, part, _body, signal) =>
      part === 1
        ? Promise.reject(error)
        : new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason))));
    expect(await settle(uploadModelFile(api, file))).toEqual({ status: 'rejected', reason: error });
    expect(sentParts()).toEqual([0, 1, 2]);
    expect(api.completeUpload).not.toHaveBeenCalled();
  });

  it('continues an upload without sending the parts that have arrived', async () => {
    const { api, sentParts } = fakeServer([0, 2, 4]);
    const onProgress = vi.fn();
    expect((await settle(uploadModelFile(api, file, { uploadId: 'u1', onProgress }))).status).toBe('fulfilled');
    expect(sentParts()).toEqual([1, 3]);
    expect(api.startUpload).not.toHaveBeenCalled();
    expect(onProgress.mock.calls[0]).toEqual([10, 18]);
  });

  it('starts afresh when the upload to continue has expired', async () => {
    const { api } = fakeServer();
    api.getUpload.mockRejectedValueOnce(new ApiError('gone', 404));
    expect((await settle(uploadModelFile(api, file, { uploadId: 'old' }))).status).toBe('fulfilled');
    expect(api.startUpload).toHaveBeenCalledTimes(1);
    expect(api.putUploadPart).toHaveBeenCalledTimes(N_PARTS);
  });

  it('refuses to continue with another file, and to send an empty one', async () => {
    const { api } = fakeServer([0]);
    expect(await settle(uploadModelFile(api, new File(['x'], 'hall.3dm'), { uploadId: 'u1' }))).toMatchObject({ status: 'rejected' });
    expect(await settle(uploadModelFile(api, new File([], 'empty.obj')))).toMatchObject({ status: 'rejected' });
    expect(api.startUpload).not.toHaveBeenCalled();
    expect(api.putUploadPart).not.toHaveBeenCalled();
  });

  it('stops at once when cancelled', async () => {
    const { api } = fakeServer();
    const controller = new AbortController();
    api.putUploadPart.mockImplementation((_id, _part, _body, signal) =>
      new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason))));
    const upload = uploadModelFile(api, file, { signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    expect(await settle(upload)).toEqual({ status: 'rejected', reason: controller.signal.reason });
    expect(api.putUploadPart).toHaveBeenCalledTimes(MODEL_UPLOAD.PART_CONCURRENCY);
    expect(api.completeUpload).not.toHaveBeenCalled();
  });

  it('does not wait for the next retry when cancelled', async () => {
    const { api } = fakeServer();
    const controller = new AbortController();
    api.putUploadPart.mockRejectedValue(new ApiError('down', 503));
    const upload = uploadModelFile(api, file, { signal: controller.signal });
    setTimeout(() => controller.abort(), MODEL_UPLOAD.BASE_DELAY_MS / 2);
    expect((await settle(upload)).status).toBe('rejected');
    expect(api.putUploadPart).toHaveBeenCalledTimes(MODEL_UPLOAD.PART_CONCURRENCY);
  });

  it('finds the job when the answer of complete was lost', async () => {
    const { api } = fakeServer();
    api.completeUpload
      .mockRejectedValueOnce(new ApiError('connection lost', null))
      .mockRejectedValueOnce(new ApiError('This upload is being imported already.', 409));
    expect(await settle(uploadModelFile(api, file))).toEqual({
      status: 'fulfilled', value: { jobId: 'job-active', projectId: 'p1', position: null, total: null },
    });
  });
});

describe('waitForModelImport', () => {
  const job = (change: Partial<ModelImportJob>): ModelImportJob => ({
    status: 'running', progress: 40, status_text: 'Reading', queue_position: null, queue_total: null, result: null, error: null, ...change,
  });
  const committed = {
    status: 'committed' as const, project_id: 'p1', revision: 1, version: 1, n_objects: 1, n_triangles: 1, n_skipped: 0, warnings: [],
  };

  it('polls through lost requests until the result is there', async () => {
    const getJob = vi.fn<(id: string) => Promise<ModelImportJob>>()
      .mockResolvedValueOnce(job({}))
      .mockRejectedValueOnce(new ApiError('lost', null))
      .mockResolvedValueOnce(job({ status: 'completed', result: committed }));
    const onStatus = vi.fn();
    expect(await settle(waitForModelImport(getJob, 'job1', { onStatus }))).toEqual({ status: 'fulfilled', value: committed });
    expect(onStatus).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a failed job', async () => job({ status: 'error', error: 'No geometry found.' }), 'No geometry found.'],
    ['a cancelled job', async () => job({ status: 'cancelled' }), 'cancelled'],
    ['a job that no longer exists', async () => { throw new ApiError('Job not found', 404); }, 'Job not found'],
  ])('rejects for %s', async (_name, getJob, message) => {
    const outcome = await settle(waitForModelImport(getJob, 'job1'));
    expect(outcome.status === 'rejected' && String(outcome.reason)).toContain(message);
  });

  it('stops polling when cancelled', async () => {
    const controller = new AbortController();
    const getJob = vi.fn(async () => job({}));
    const waiting = waitForModelImport(getJob, 'job1', { signal: controller.signal });
    setTimeout(() => controller.abort(), MODEL_UPLOAD.JOB_POLL_INTERVAL_MS / 2);
    expect((await settle(waiting)).status).toBe('rejected');
    expect(getJob).toHaveBeenCalledTimes(1);
  });
});
