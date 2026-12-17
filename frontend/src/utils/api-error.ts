/** Error of a backend call that keeps the HTTP status, so callers can tell a refusal from an outage. */

const SERVER_ERROR = 500;
/** 5xx answers that stay the same when asked again: not supported, the user's storage is full. */
const PERMANENT_SERVER_ERRORS: readonly number[] = [501, 507];

export class ApiError extends Error {
  constructor(
    message: string,
    /** HTTP status, or null when no response arrived. */
    readonly status: number | null,
    /** `code` of a refusal (`{detail, code}`: `signed_out`, `members_only`, …), when the backend sent one. */
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

/** The project was saved from another tab or device since the revision a request is based on (409). */
export class SceneConflictError extends ApiError {
  constructor(
    message: string,
    /** The project's last save, as the server has it. */
    readonly saveRevision: number,
  ) {
    super(message, 409);
  }
}

/** Is this `detail` of a refusal a stale save? */
export function isSceneConflict(detail: unknown): detail is { message: string; save_revision: number } {
  return typeof detail === 'object' && detail !== null && 'save_revision' in detail;
}

/** True when the same request may succeed later: no response at all, or a temporary server error. */
export function isTransientApiError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === null) return true;
  return error.status >= SERVER_ERROR && !PERMANENT_SERVER_ERRORS.includes(error.status);
}
