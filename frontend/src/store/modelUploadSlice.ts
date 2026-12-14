/**
 * Upload part of `modelStore`: one model file at a time, from its first part to the imported version.
 * It does not belong to the open project: an upload goes on while another project is opened, and one
 * started on Home creates its project only when the file has arrived. Importing the project's kept file again with
 * other options is an upload whose parts have all arrived.
 */

import type { StateCreator } from 'zustand';
import { completeUpload, uploadModelFile, waitForJob, type QueuedImport } from '@/lib/model/model-upload';
import { apiService } from '@/services/api';
import type { ModelStoreState } from '@/store/modelStore';
import type {
  ImportCommitted, ModelImportJob, ModelImportNeedsSpace, ModelReimportRequest, UploadStartRequest,
} from '@/types';
import { ApiError } from '@/utils/api-error';

/** Dialogs about the project's model. `storage`: step S2.9 mounts `StorageDialog` while it is the open one. */
type ModelDialog = 'storage' | 'importOptions' | 'warnings';

interface ModelUpload {
  phase: 'uploading' | 'importing' | 'needs_space' | 'committed' | 'error';
  kind: UploadStartRequest['kind'];
  fileName: string;
  /** The file uploaded last is imported again: nothing is sent. */
  isReimport: boolean;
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
  /** Go on with the upload after `needs_space` or `error`; parts that have arrived are not sent again. */
  continueUpload: () => Promise<ImportCommitted | null>;
  /** Stop the upload or its import and forget it; also closes a finished one. */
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

    try {
      const queued = await queueImport(signal, patch);
      if (signal.aborted) {
        // Cancelled while `complete` was on its way: the job exists now.
        void apiService.cancelModelImport(queued.jobId);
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
      return null;
    }
  };

  /** Send what is missing of the file. */
  const runFile = (file: File) => {
    const { kind, projectId, uploadId } = get().upload ?? {};
    return run(file, (signal, patch) =>
      uploadModelFile(apiService, file, {
        kind,
        // A project file names none: `complete` answers with the id it reserved.
        projectId: kind === 'project' ? undefined : projectId ?? undefined,
        uploadId,
        signal,
        onStarted: (startedId) => patch({ uploadId: startedId }, 'model/uploadStarted'),
        onProgress: (sentBytes) => patch({ sentBytes }, 'model/uploadProgress'),
      }));
  };

  const start = async (
    kind: ModelUpload['kind'], file: File, projectId: string | null,
  ): Promise<ImportCommitted | null> => {
    if (selectIsUploading(get())) return null;
    const upload: ModelUpload = {
      ...NO_OUTCOME,
      phase: 'uploading',
      kind,
      fileName: file.name,
      isReimport: false,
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
      const projectId = project.project_id;
      const upload: ModelUpload = {
        ...NO_OUTCOME,
        phase: 'importing',
        kind: 'model',
        fileName: manifest?.source.file_name ?? project.name,
        isReimport: true,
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
        return { jobId: job.job_id, projectId, position: job.position, total: job.total };
      });
    },

    continueUpload: async () => {
      const { upload } = get();
      if (!upload || !currentRun || (upload.phase !== 'needs_space' && upload.phase !== 'error')) return null;
      const { file } = currentRun;
      const { uploadId } = upload;
      if (!file && !uploadId) return null; // the server never took the re-import
      set(
        { upload: { ...upload, ...NO_OUTCOME, phase: file ? 'uploading' : 'importing' } },
        false,
        'model/continueUpload',
      );
      if (file) return runFile(file);
      return uploadId ? run(null, (signal) => completeUpload(apiService, uploadId, signal)) : null;
    },

    cancelUpload: () => {
      const { upload } = get();
      currentRun?.controller.abort();
      currentRun = null;
      if (upload?.phase === 'importing' && upload.jobId) void apiService.cancelModelImport(upload.jobId);
      set({ upload: null }, false, 'model/cancelUpload');
    },
  };
};
