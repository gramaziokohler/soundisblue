/**
 * backendFetch() that retries network-level failures (a rejected fetch), never HTTP error responses or aborts,
 * and the message shown when an IR download still fails.
 */
import { backendFetch } from '@/services/backendFetch';
import { IR_FETCH_RETRY, IR_LOAD_ERROR } from '@/utils/constants';

interface FetchRetryOptions {
  init?: RequestInit;
  retries?: number;
  baseDelayMs?: number;
  /** Injected in tests. */
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/**
 * Fetch `url`; when the request itself fails (no response at all), wait and try again,
 * doubling the wait each time, up to `retries` extra attempts. A response with any status
 * is returned as is, so callers keep their own `response.ok` handling.
 */
export async function fetchRetryingNetworkErrors(
  url: string,
  {
    init,
    retries = IR_FETCH_RETRY.RETRIES,
    baseDelayMs = IR_FETCH_RETRY.BASE_DELAY_MS,
    fetchImpl = backendFetch,
    sleep = defaultSleep,
  }: FetchRetryOptions = {},
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchImpl(url, init);
    } catch (error) {
      if (isAbort(error) || attempt >= retries) throw error;
      await sleep(baseDelayMs * 2 ** attempt);
    }
  }
}

/**
 * User-facing reason an IR download failed, for an error thrown by fetch() itself: it rejects with a
 * TypeError only when no response arrived (blocked by an extension, refused, reset). Anything else
 * gets the generic message.
 */
export function irLoadErrorMessage(error: unknown): string {
  return error instanceof TypeError ? IR_LOAD_ERROR.NO_RESPONSE : IR_LOAD_ERROR.FAILED;
}
