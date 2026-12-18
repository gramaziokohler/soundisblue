/**
 * Upload part of `modelStore`: one model file at a time, from its first part to the imported version.
 * It does not belong to the open project: an upload goes on while another project is opened, and one
 * started on Home creates its project only when the file has arrived. Importing the project's kept file again with
 * other options is an upload whose parts have all arrived.
 */

import type { StateCreator } from 'zustand';
import { requireAccount } from '@/lib/auth/requireAccount';
import { completeUpload, isGone, uploadModelFile, waitForJob, type QueuedImport } from '@/lib/model/model-upload';
import { isWaitingForSpace, resumeStep } from '@/lib/model/upload-resume';
import { apiService } from '@/services/api';
import type { ModelStoreState } from '@/store/modelStore';
import type {
  ImportCommitted, ModelImportJob, ModelImportNeedsSpace, ModelReimportRequest, UploadStartRequest,
} from '@/types';
import { ApiError } from '@/utils/api-error';

/** Dialogs about the project's model; `storage` is the one about the user's model storage (`StorageDialog`). */
type ModelDialog = 'storage' | 'importOptions' | 'warnings';

export interface ModelUpload {
  phase: 'uploading' | 'importing' | 'needs_space' | 'committed' | 'error';
  kind: UploadStartRequest['kind'];
  fileName: string;
  /** The file uploaded last is imported again: nothing is sent. */
  isReimport: boolean;
  /** It was started without a project: `complete` makes one. */
  createsProject: boolean;
  /** Null until the import is queued when the upload makes a new project. */
  projectId: string | null;
  /** Null until the server has accepted the upload. */
  uploadId: string | null;
  sentBytes: number;
  totalBytes: number;
  jobId: string | null;
  /** Last known state of the import job. */
  job: Pick<ModelImportJob, 'progress' | 'status_text' | 'queue_position' | 'queue_total'> | null;
  /** Set in `needs_space`. */
  needsSpace: ModelImportNeedsSpace | null;
  /** Set in `committed`. */
  result: ImportCommitted | null;
  error: string | null;
  /** HTTP status of the error, if it has one; 507: the user's storage was full before the upload began. */
  errorStatus: number | null;
}

export interface ModelUploadSlice {
  upload: ModelUpload | null;
  modelDialog: ModelDialog | null;
  /** Open a dialog in place of the open one; null closes it. */
  setModelDialog: (dialog: ModelDialog | null) => void;
  /**
   * Upload a file as a new version of `projectId`, or as a new project. Resolves with the version, or
   * with null when it did not get that far: `upload` says why. Ignored while another upload runs.
   */
  uploadModel: (file: File, projectId?: string) => Promise<ImportCommitted | null>;
  /** Upload a project file, which makes a new project; otherwise like `uploadModel`. */
  importProject: (file: File) => Promise<ImportCommitted | null>;
  /**
   * Import the open project's kept file again with these units / up axis, as a new version. The project keeps the
   * options for later uploads. Resolves like `uploadModel`.
   */
  reimportModel: (options: ModelReimportRequest) => Promise<ImportCommitted | null>;
  /** Go on with the upload after `needs_space` or `error` (`resumeStep`); parts that have arrived are not sent again. */
  continueUpload: () => Promise<ImportCommitted | null>;
  /** Stop the upload or its import, and delete what the server has of it; also closes a finished one. */
  cancelUpload: () => void;
}

/** The running or resumable upload. The file and the controller cannot live in the store. */
interface UploadRun {
  /** Null for a re-import: the server has the file. */
  file: File | null;
  controller: AbortController;
}
let currentRun: UploadRun | null = null;

export const selectIsUploading = ({ upload }: Pick<ModelUploadSlice, 'upload'>): boolean =>
  upload?.phase === 'uploading' || upload?.phase === 'importing';

/** Delete an upload nobody will complete, as far as possible now: the server removes what is left after 24 h. */
async function discard(uploadId: string | null, jobId: string | null): Promise<void> {
  if (jobId) await apiService.cancelModelImport(jobId);
  if (!uploadId) return;
  try {
    await apiService.discardUpload(uploadId);
  } catch (error) {
    if (!isGone(error)) console.warn('The cancelled upload stays on the server until it expires:', error);
  }
}

type PatchUpload = (change: Partial<ModelUpload>, action: string) => void;

const NO_OUTCOME = { jobId: null, job: null, needsSpace: null, result: null, error: null, errorStatus: null };

export const createModelUploadSlice: StateCreator<
  ModelStoreState,
  [['zustand/devtools', never]],
  [],
  ModelUploadSlice
> = (set, get) => {
  /** Carry `state.upload` through to its end. */
  const run = async (
    file: File | null,
    queueImport: (signal: AbortSignal, patch: PatchUpload) => Promise<QueuedImport>,
  ): Promise<ImportCommitted | null> => {
    const thisRun: UploadRun = { file, controller: new AbortController() };
    const { signal } = thisRun.controller;
    currentRun = thisRun;
    const patch: PatchUpload = (change, action) => {
      if (currentRun !== thisRun) return;
      set((s) => (s.upload ? { upload: { ...s.upload, ...change } } : {}), false, action);
    };

    /** Open the storage dialog when this upload stopped for want of space. */
    const offerStorage = () => {
      if (currentRun === thisRun && isWaitingForSpace(get().upload)) get().setModelDialog('storage');
    };

    try {
      const queued = await queueImport(signal, patch);
      if (signal.aborted) {
        // Cancelled while `complete` was on its way: the job exists now.
        void discard(queued.uploadId, queued.jobId);
        return null;
      }
      patch(
        {
          phase: 'importing',
          projectId: queued.projectId,
          jobId: queued.jobId,
          job: { progress: 0, status_text: '', queue_position: queued.position, queue_total: queued.total },
        },
        'model/importQueued',
      );

      const result = await waitForJob(apiService.getModelImportJob, queued.jobId, {
        signal,
        onStatus: ({ progress, status_text, queue_position, queue_total }) =>
          patch({ job: { progress, status_text, queue_position, queue_total } }, 'model/importProgress'),
      });
      if (result.status === 'needs_space') {
        patch({ phase: 'needs_space', needsSpace: result }, 'model/importNeedsSpace');
        offerStorage();
        return null;
      }
      patch({ phase: 'committed', projectId: result.project_id, result }, 'model/importCommitted');
      currentRun = null;
      // The event stream announces it too; whichever comes first counts.
      if (result.revision !== null) get().followHead(result.project_id, result.revision);
      return result;
    } catch (error) {
      if (signal.aborted) return null;
      patch(
        {
          phase: 'error',
          error: error instanceof Error ? error.message : 'The model could not be uploaded.',
          errorStatus: error instanceof ApiError ? error.status : null,
        },
        'model/uploadError',
      );
      offerStorage();
      return null;
    }
  };

  /** Send what is missing of the file. */
  const sendFile = (file: File, signal: AbortSignal, patch: PatchUpload) => {
    const { kind, projectId, uploadId } = get().upload ?? {};
    return uploadModelFile(apiService, file, {
      kind,
      // A project file names none: `complete` answers with the id it reserved.
      projectId: kind === 'project' ? undefined : projectId ?? undefined,
      uploadId,
      signal,
      onStarted: (startedId) => patch({ uploadId: startedId }, 'model/uploadStarted'),
      onProgress: (sentBytes) => patch({ sentBytes }, 'model/uploadProgress'),
    });
  };
  const runFile = (file: File) => run(file, (signal, patch) => sendFile(file, signal, patch));

  /** Import the upload the server has. With the file at hand it starts over when the server has it no more. */
  const completeAgain = (file: File | null, uploadId: string) =>
    run(file, async (signal, patch) => {
      try {
        return await completeUpload(apiService, uploadId, signal);
      } catch (error) {
        if (!file || !isGone(error)) throw error;
        // The project this upload made may be what is gone: a new upload makes its own.
        const projectId = get().upload?.createsProject ? null : get().upload?.projectId;
        patch({ phase: 'uploading', uploadId: null, projectId, sentBytes: 0 }, 'model/uploadExpired');
        return sendFile(file, signal, patch);
      }
    });

  /** An upload that stopped makes way for another one. */
  const discardStopped = () => {
    const { upload } = get();
    if (upload && upload.phase !== 'committed') void discard(upload.uploadId, null);
  };

  const start = async (
    kind: ModelUpload['kind'], file: File, projectId: string | null,
  ): Promise<ImportCommitted | null> => {
    // A signed-out visitor gets the sign-up prompt, and no upload card or request: the server needs an account.
    if (!requireAccount()) return null;
    if (selectIsUploading(get())) return null;
    discardStopped();
    const upload: ModelUpload = {
      ...NO_OUTCOME,
      phase: 'uploading',
      kind,
      fileName: file.name,
      isReimport: false,
      createsProject: projectId === null,
      projectId,
      uploadId: null,
      sentBytes: 0,
      totalBytes: file.size,
    };
    set({ upload }, false, kind === 'project' ? 'model/importProject' : 'model/uploadModel');
    return runFile(file);
  };

  return {
    upload: null,
    modelDialog: null,
    setModelDialog: (modelDialog) => set({ modelDialog }, false, 'model/setModelDialog'),

    uploadModel: (file, projectId) => start('model', file, projectId ?? null),

    importProject: (file) => start('project', file, null),

    reimportModel: async (options) => {
      const { project, manifest } = get();
      if (!project || selectIsUploading(get())) return null;
      discardStopped();
      const projectId = project.project_id;
      const upload: ModelUpload = {
        ...NO_OUTCOME,
        phase: 'importing',
        kind: 'model',
        fileName: manifest?.source.file_name ?? project.name,
        isReimport: true,
        createsProject: false,
        projectId,
        uploadId: null,
        sentBytes: 0,
        totalBytes: 0,
      };
      set({ upload }, false, 'model/reimportModel');
      return run(null, async (_signal, patch) => {
        const job = await apiService.reimportModel(projectId, options);
        patch({ uploadId: job.upload_id }, 'model/reimportQueued');
        const open = get().project;
        if (open?.project_id === projectId) set({ project: { ...open, ...options } }, false, 'model/importOptions');
        return { uploadId: job.upload_id, jobId: job.job_id, projectId, position: job.position, total: job.total };
      });
    },

    continueUpload: async () => {
      const { upload } = get();
      const step = upload && resumeStep(upload);
      if (!step || !currentRun) return null;
      const { file } = currentRun;
      const goOn = (phase: ModelUpload['phase']) =>
        set({ upload: { ...upload, ...NO_OUTCOME, phase } }, false, 'model/continueUpload');
      if (step.kind === 'complete') {
        goOn('importing');
        return completeAgain(file, step.uploadId);
      }
      if (!file) return null;
      goOn('uploading');
      return runFile(file);
    },

    cancelUpload: () => {
      const { upload } = get();
      currentRun?.controller.abort();
      currentRun = null;
      if (upload && upload.phase !== 'committed') {
        void discard(upload.uploadId, upload.phase === 'importing' ? upload.jobId : null);
      }
      set({ upload: null }, false, 'model/cancelUpload');
    },
  };
};
