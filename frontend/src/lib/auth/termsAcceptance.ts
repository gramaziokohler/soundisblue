/**
 * Using the app is accepting the terms: the first time an account opens it, the notice over the app is shown and the
 * acceptance recorded at once. One request per page load however often it is asked (re-renders, React strict mode,
 * remounts); a failure is logged and never blocks the app, the next page load tries again.
 */

export interface TermsRecorderDeps {
  /** `POST /api/auth/accept-terms`. */
  accept: () => Promise<void>;
  /** Called once the backend has recorded the acceptance. */
  onRecorded: () => void;
  warn: (message: string, error: unknown) => void;
}

/** Returns the function that records the acceptance; every call after the first gives the first one's promise. */
export function createTermsRecorder({ accept, onRecorded, warn }: TermsRecorderDeps): () => Promise<void> {
  let attempt: Promise<void> | null = null;
  return () => {
    attempt ??= accept().then(onRecorded, (error: unknown) => warn('[account] accepting the terms failed:', error));
    return attempt;
  };
}
