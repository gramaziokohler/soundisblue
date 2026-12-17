/**
 * Reading the auth config before the account gate decides: how long to wait between tries while "Connecting…"
 * shows, what a failure means (Cloudflare Access answering instead of the backend reloads the page once), and the
 * last mode this tab read, so a page outside Clerk mode opens at once. Pure, so it is tested.
 */

import type { AuthMode } from '@/types';
import { ApiError } from '@/utils/api-error';
import { AUTH } from '@/utils/constants';

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** `ApiError.code` of an answer that came from Cloudflare Access (its login page or a redirect to it). */
export const ACCESS_LOGIN_CODE = 'access_login';

const MODES: readonly AuthMode[] = ['cloudflare', 'clerk', 'dev'];

/** Wait before the next try after `attempt` failed ones; null: show the unreachable panel (which keeps trying). */
export function configRetryDelay(attempt: number): number | null {
  return attempt < AUTH.CONFIG_RETRY_DELAYS_MS.length ? AUTH.CONFIG_RETRY_DELAYS_MS[attempt] : null;
}

/** `access-login`: reload once, Access then shows its own login. Anything else is tried again. */
export function configFailure(error: unknown): 'access-login' | 'retry' {
  return error instanceof ApiError && error.code === ACCESS_LOGIN_CODE ? 'access-login' : 'retry';
}

export function readCachedMode(storage: KeyValueStorage): AuthMode | null {
  try {
    const value = storage.getItem(AUTH.AUTH_MODE_STORAGE_KEY);
    return MODES.find((mode) => mode === value) ?? null;
  } catch {
    return null;
  }
}

export function writeCachedMode(storage: KeyValueStorage, mode: AuthMode): void {
  try {
    storage.setItem(AUTH.AUTH_MODE_STORAGE_KEY, mode);
  } catch {
    // Storage blocked: the next page waits for the config, as before.
  }
}
