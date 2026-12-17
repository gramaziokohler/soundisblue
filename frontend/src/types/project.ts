/**
 * Projects, chunked uploads, model versions and model storage of the local model store. Mirrors the
 * schemas of the same names in `backend/models/schemas.py`; import results: `services/model_import_worker.py`.
 */

import type { ModelSource, ModelSourceKind } from '@/lib/model/model-types';

/** Why the server refused an event stream: `ProjectBusyEvent.reason` in `backend/models/schemas.py`. */
export type ProjectBusyReason = 'server_busy' | 'too_many_tabs';

export interface ProjectInfo {
  project_id: string;
  name: string;
  save_revision: number;
  /** Head revision when this was read, null without a model; `modelStore.headRevision` is the live value. */
  model_revision: number | null;
  /** Forced import options; null means "as the file says". */
  import_units: string | null;
  import_up_axis: ModelSource['up_axis'] | null;
  model_bytes: number;
  created_at: string;
  updated_at: string;
}

/** How the project's file is read. Only the fields that are sent change; null means "as the file says". */
export interface ModelReimportRequest {
  import_units?: string | null;
  import_up_axis?: ModelSource['up_axis'] | null;
}

/** Only the fields that are sent change. */
export interface ProjectUpdateRequest extends ModelReimportRequest {
  name?: string;
}

/** One kept version; `version` is the number shown to the user, `revision` the internal one. */
export interface ProjectRevisionInfo {
  project_id: string;
  revision: number;
  parent_revision: number | null;
  version: number;
  session_id: string | null;
  /** Can be neither opened nor restored. */
  geometry_deleted: boolean;
  source_kind: ModelSourceKind;
  file_name: string | null;
  n_objects: number;
  n_triangles: number;
  created_at: string;
}

export interface UploadStartRequest {
  kind: 'model' | 'project';
  file_name: string;
  size: number;
  /** Left out: `complete` creates a project named after the file. */
  project_id?: string;
}

export type ProjectExportStart = Pick<UploadCompleteResponse, 'job_id' | 'position' | 'total'>;

/** Parts 0 to `n_parts` - 1 have exactly `chunk_bytes` bytes each, the last one the rest of the file. */
export interface UploadStartResponse {
  upload_id: string;
  chunk_bytes: number;
  n_parts: number;
}

export interface UploadStatusResponse extends UploadStartResponse {
  file_name: string;
  size: number;
  /** Parts that are stored, ascending. */
  received: number[];
  /** Null until `complete` when the upload makes a new project. */
  project_id: string | null;
  /** The latest import job, which may be over. */
  job_id: string | null;
}

export interface UploadCompleteResponse {
  job_id: string;
  position: number;
  total: number;
  project_id: string;
}

/** The import of the kept file is an upload whose parts have all arrived. */
export interface ModelReimportResponse extends UploadCompleteResponse {
  upload_id: string;
}

/** Skipped or changed things of one kind, with what the user can do about them. */
interface ModelImportWarning {
  code: string;
  source_type: string | null;
  count: number;
  remedy: string;
}

export interface ModelImportCommitted {
  status: 'committed';
  project_id: string;
  revision: number;
  version: number;
  n_objects: number;
  n_triangles: number;
  n_skipped: number;
  warnings: ModelImportWarning[];
}

/** The model does not fit in the user's storage: free some, then complete the same upload again. */
export interface ModelImportNeedsSpace {
  status: 'needs_space';
  project_id: string;
  upload_id: string;
  needed_bytes: number;
  used_bytes: number;
  limit_bytes: number;
}

/** Result of a project file import: the new project, with its version when the file held a model. */
interface ProjectImportCommitted {
  status: 'committed';
  project_id: string;
  name: string;
  revision: number | null;
  version: number | null;
  n_objects: number;
  n_triangles: number;
}

export type ImportCommitted = ModelImportCommitted | ProjectImportCommitted;

export type ModelImportResult = ImportCommitted | ModelImportNeedsSpace;

/** Result of a project export job (`services/project_archive.py`). */
export interface ProjectExportResult {
  status: 'exported';
  export_id: string;
  /** The project's name made safe as a file name by the server, with the extension. */
  file_name: string;
  size_bytes: number;
  /** Files of the project folder that are not in the file; `skipped` lists the first ones. */
  n_skipped: number;
  skipped: string[];
}

/** Snapshot of an upload's import job or of an export job, from `GET /api/jobs/{job_id}`. */
export interface ProjectJob<Result> {
  status: 'queued' | 'running' | 'completed' | 'cancelled' | 'error';
  /** 0 to 100. */
  progress: number;
  status_text: string;
  queue_position: number | null;
  queue_total: number | null;
  result: Result | null;
  error: string | null;
}

export type ModelImportJob = ProjectJob<ModelImportResult>;

export interface StorageVersionUsage {
  version: number;
  revision: number;
  created_at: string;
  file_name: string | null;
  bytes: number;
  /** Bytes no other version of the project uses. */
  freeable_bytes: number;
  /** A queued or running simulation reads it. */
  in_use: boolean;
  /** Saved simulations that ran on it; null when the server could not read the project's scene. */
  n_simulations: number | null;
}

export interface StorageProjectUsage {
  project_id: string;
  name: string;
  /** Everything that counts for the project, its kept source file included. */
  model_bytes: number;
  source_bytes: number;
  versions: StorageVersionUsage[];
}

export interface StorageUsageResponse {
  used_bytes: number;
  limit_bytes: number;
  projects: StorageProjectUsage[];
}

/** What to delete, all or nothing; with `dry_run` only the bytes it would free are returned. */
export interface StorageFreeRequest {
  versions: { project_id: string; version: number }[];
  project_ids: string[];
  dry_run: boolean;
}

export interface StorageFreeResponse {
  freed_bytes: number;
}
