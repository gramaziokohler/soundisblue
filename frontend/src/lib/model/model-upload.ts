/**
 * Chunked upload of a model file and its import job (plan §2.5, §2.13). Pure logic: the API is
 * injected, and `store/modelUploadSlice.ts` holds the state.
 *
 * The server keeps what has arrived for 24 h, so the same upload id continues after a lost connection,
 * a failed import or `needs_space` without sending a part twice.
 */

import type { ModelImportResult, ProjectJob, UploadCompleteResponse, UploadStartRequest, UploadStartResponse, UploadStatusResponse } from '@/types';
import { ApiError, isTransientApiError } from '@/utils/api-error';
import { abortableWait, backoffDelay } from '@/utils/backoff';
import { mapWithConcurrency } from '@/utils/concurrency';
import { MODEL_UPLOAD } from '@/utils/constants';

const NOT_FOUND = 404;
const CONFLICT = 409;

/** The upload calls of `apiService`. */
export interface ModelUploadApi {
  startUpload: (request: UploadStartRequest) => Promise<UploadStartResponse>;
  getUpload: (uploadId: string) => Promise<UploadStatusResponse>;
  putUploadPart: (uploadId: string, part: number, body: Blob, signal?: AbortSignal) => Promise<UploadStatusResponse>;
  completeUpload: (uploadId: string) => Promise<UploadCompleteResponse>;
}

/** The queued import job. The queue place is unknown when the answer of `complete` was lost. */
export interface QueuedImport {
  uploadId: string;
  jobId: string;
  projectId: string | null;
  position: number | null;
  total: number | null;
}

export interface UploadFileOptions {
  /** Project that gets the new version; left out, the server creates one. */
  projectId?: string;
  /** A model file (default) or a project file. */
  kind?: UploadStartRequest['kind'];
  /** Continue this upload; it starts afresh when the server no longer has it. */
  uploadId?: string | null;
  signal?: AbortSignal;
  onStarted?: (uploadId: string) => void;
  /** Bytes of the parts that have arrived; first called with what a resumed upload already has. */
  onProgress?: (sentBytes: number, totalBytes: number) => void;
}

/** Repeat a request after network errors and temporary server errors, never after a refusal. */
async function withRetry<T>(request: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await request();
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt >= MODEL_UPLOAD.RETRIES || !isTransientApiError(error)) throw error;
    }
    await abortableWait(backoffDelay(attempt, MODEL_UPLOAD), signal);
  }
}

/** The server has this upload, or its project, no more. */
export const isGone = (error: unknown): boolean => error instanceof ApiError && error.status === NOT_FOUND;

/** Status of an upload to continue, or null when it expired. */
async function findUpload(api: ModelUploadApi, uploadId: string, signal?: AbortSignal): Promise<UploadStatusResponse | null> {
  try {
    return await withRetry(() => api.getUpload(uploadId), signal);
  } catch (error) {
    if (isGone(error)) return null;
    throw error;
  }
}

async function sendParts(
  api: ModelUploadApi,
  file: Blob,
  upload: UploadStartResponse,
  received: ReadonlySet<number>,
  { signal, onProgress }: UploadFileOptions,
): Promise<void> {
  const partRange = (part: number): [number, number] => [
    part * upload.chunk_bytes,
    Math.min((part + 1) * upload.chunk_bytes, file.size),
  ];
  const partBytes = (part: number) => {
    const [start, end] = partRange(part);
    return end - start;
  };
  const parts = Array.from({ length: upload.n_parts }, (_, part) => part);
  let sent = parts.filter((part) => received.has(part)).reduce((sum, part) => sum + partBytes(part), 0);
  onProgress?.(sent, file.size);

  // The first part that fails for good stops the others; so does the caller's signal.
  const stop = new AbortController();
  const onAbort = () => stop.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  let failure: { error: unknown } | null = null;
  try {
    await mapWithConcurrency(
      parts.filter((part) => !received.has(part)),
      async (part) => {
        try {
          const body = file.slice(...partRange(part));
          await withRetry(() => api.putUploadPart(upload.upload_id, part, body, stop.signal), stop.signal);
        } catch (error) {
          failure ??= { error };
          stop.abort();
          return;
        }
        sent += partBytes(part);
        onProgress?.(sent, file.size);
      },
      MODEL_UPLOAD.PART_CONCURRENCY,
      stop.signal,
    );
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  signal?.throwIfAborted();
  // TypeScript does not see the assignment inside the worker.
  const failed = failure as { error: unknown } | null;
  if (failed) throw failed.error;
}

/**
 * Queue the import. A 409 means that the job is active already: the answer of an earlier call was
 * lost, so the upload's status names the job.
 */
export async function completeUpload(api: ModelUploadApi, uploadId: string, signal?: AbortSignal): Promise<QueuedImport> {
  try {
    const job = await withRetry(() => api.completeUpload(uploadId), signal);
    return { uploadId, jobId: job.job_id, projectId: job.project_id, position: job.position, total: job.total };
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== CONFLICT) throw error;
    const status = await withRetry(() => api.getUpload(uploadId), signal);
    if (!status.job_id || status.received.length < status.n_parts) throw error;
    return { uploadId, jobId: status.job_id, projectId: status.project_id, position: null, total: null };
  }
}

/**
 * Send a file in parts and queue its import. Rejects with the signal's reason when cancelled; the
 * `complete` request itself is never aborted, so a caller that cancelled meanwhile gets a job to cancel.
 */
export async function uploadModelFile(api: ModelUploadApi, file: File, options: UploadFileOptions = {}): Promise<QueuedImport> {
  const { kind = 'model', projectId, uploadId, signal, onStarted } = options;
  if (file.size === 0) throw new Error('This file is empty.');
  signal?.throwIfAborted();

  const existing = uploadId ? await findUpload(api, uploadId, signal) : null;
  if (existing && existing.size !== file.size) throw new Error('This is not the file the upload was started with.');
  const upload =
    existing ?? (await api.startUpload({ kind, file_name: file.name, size: file.size, project_id: projectId }));
  signal?.throwIfAborted();
  onStarted?.(upload.upload_id);

  await sendParts(api, file, upload, new Set(existing?.received), options);
  return completeUpload(api, upload.upload_id, signal);
}

/** What a job that ends badly is reported with; the server's own error text comes first. */
interface JobMessages {
  failed: string;
  cancelled: string;
  noResult: string;
}

const IMPORT_MESSAGES: JobMessages = {
  failed: 'The model could not be imported.',
  cancelled: 'The import was cancelled.',
  noResult: 'The import ended without a result.',
};

/** Poll an import or export job until it is over. Lost polls are repeated; a failed or cancelled job rejects. */
export async function waitForJob<Result = ModelImportResult>(
  getJob: (jobId: string) => Promise<ProjectJob<Result>>,
  jobId: string,
  { signal, onStatus, messages = IMPORT_MESSAGES }: {
    signal?: AbortSignal;
    onStatus?: (job: ProjectJob<Result>) => void;
    messages?: JobMessages;
  } = {},
): Promise<Result> {
  for (;;) {
    signal?.throwIfAborted();
    let job: ProjectJob<Result> | null = null;
    try {
      job = await getJob(jobId);
    } catch (error) {
      if (!isTransientApiError(error)) throw error;
    }
    signal?.throwIfAborted();
    if (job) {
      onStatus?.(job);
      if (job.status === 'error') throw new Error(job.error || messages.failed);
      if (job.status === 'cancelled') throw new Error(messages.cancelled);
      if (job.status === 'completed') {
        if (!job.result) throw new Error(messages.noResult);
        return job.result;
      }
    }
    await abortableWait(MODEL_UPLOAD.JOB_POLL_INTERVAL_MS, signal);
  }
}
