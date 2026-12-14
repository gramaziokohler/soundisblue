// frontend/src/types/speckle-models.ts
// TypeScript types for Speckle project model browsing

/**
 * Response from POST /api/speckle/models/{model_id}/prepare-latest.
 * `ready`: ids are the viewer-loadable latest version. `preparing`: a fresh
 * upload is still being materialized on the backend (ids are null).
 */
export interface SpeckleLatestReady {
  status: 'ready' | 'preparing';
  version_id: string | null;
  object_id: string | null;
  created_at?: string | null;
}

/** One user-visible model version (GET /api/speckle/models/{model_id}/versions). */
export interface SpeckleModelVersion {
  /** Viewer-loadable version id (never a bundle). */
  id: string;
  /** 1 = oldest. */
  number: number;
  created_at?: string | null;
  author_name?: string | null;
  source_application?: string | null;
  message?: string | null;
  /** Original uploaded file name (null for connector pushes). */
  file_name?: string | null;
  is_latest: boolean;
}

/** Response from GET /api/speckle/models/{model_id}/versions — newest first. */
export interface SpeckleModelVersionsResponse {
  model_id: string;
  model_name: string;
  versions: SpeckleModelVersion[];
  total_count: number;
}

/** Response from GET /api/speckle/ingestion/{ingestion_id} */
export interface SpeckleIngestionStatus {
  status: string | null;
  /** App-side stage: Speckle status plus the "materializing" bundle → legacy step. */
  stage: 'queued' | 'processing' | 'materializing' | 'success' | 'failed';
  progress_message: string | null;
  /** 0–1 fraction while processing; null when Speckle reports no percentage. */
  progress: number | null;
  /** converting | packing | bundling | publishing */
  phase: string | null;
  attempt: number | null;
  version_id: string | null;
  object_id: string | null;
  error: string | null;
}

/** Client-side stages of a model upload, from file POST to viewer load. */
type SpeckleUploadStage = 'uploading' | 'queued' | 'processing' | 'materializing' | 'loading';

/** Live progress of a model upload, surfaced in the scene loading overlay. */
export interface SpeckleUploadProgress {
  stage: SpeckleUploadStage;
  /** Speckle's own progress message (e.g. "Converting geometry"). */
  message: string | null;
  /** 0–1 fraction; null = indeterminate. */
  progress: number | null;
  phase: string | null;
  /** Speckle conversion attempt — ≥ 2 means the job was restarted. */
  attempt: number | null;
}
