/** Waiting between attempts: exponential delays and a timer that an AbortSignal can end. */

interface BackoffOptions {
  BASE_DELAY_MS: number;
  MAX_DELAY_MS: number;
}

/** Delay after failed attempt number `attempt` (from 0): doubles each time, up to the maximum. */
export function backoffDelay(attempt: number, { BASE_DELAY_MS, MAX_DELAY_MS }: BackoffOptions): number {
  return Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_DELAY_MS);
}

/** Resolves after `ms`; rejects with the signal's reason as soon as it aborts. */
export function abortableWait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
