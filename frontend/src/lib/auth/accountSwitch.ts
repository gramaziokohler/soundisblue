/**
 * Another account on the same browser (Clerk mode): the previous user's saved interface state and in-flight
 * jobs must not leak into it. The gate calls this before the app mounts, so before any store rehydrates.
 */

import {
  AUTH,
  BUG_REPORT,
  FLOATING_WINDOW,
  FPS_FOCAL,
  MODEL_REVISIONS_SEEN,
  STORAGE_KEYS,
} from '@/utils/constants';

/**
 * Every browser-storage key the app keeps for the signed-in user. The colour theme, crash heartbeats and the
 * session age belong to the browser and stay. A new per-user key goes here.
 */
export const PER_USER_STORAGE_KEYS: readonly string[] = [
  // Persisted stores (Zustand `persist`).
  STORAGE_KEYS.UI_STATE,
  STORAGE_KEYS.CARD_FLOW_STATE,
  STORAGE_KEYS.AUDIO_CONTROLS,
  STORAGE_KEYS.RIGHT_SIDEBAR,
  // Jobs to resume.
  STORAGE_KEYS.INFLIGHT_JOBS,
  STORAGE_KEYS.GRID_POINT_IR_JOBS,
  // Drafts and what the user has seen.
  BUG_REPORT.DRAFT_STORAGE_KEY,
  MODEL_REVISIONS_SEEN.STORAGE_KEY,
  STORAGE_KEYS.PRIVACY_ACK,
  // Editor and panel state.
  STORAGE_KEYS.VIEW_MODE,
  FPS_FOCAL.STORAGE_KEY,
  FLOATING_WINDOW.SOUND_EDITOR_STORAGE_KEY,
  FLOATING_WINDOW.SETTINGS_PANEL_STORAGE_KEY,
  FLOATING_WINDOW.VERSION_REVIEW_STORAGE_KEY,
];

type KeyStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * Remember `userId` as this browser's account. When another account was signed in here before, first remove
 * its keys from every given storage (localStorage first, where the last account is kept). True when it did.
 */
export function clearPreviousAccount(userId: string, storages: readonly KeyStorage[]): boolean {
  const [local] = storages;
  if (!local) return false;
  let previous: string | null = null;
  try {
    previous = local.getItem(AUTH.LAST_USER_STORAGE_KEY);
  } catch {
    return false;
  }
  const switched = previous !== null && previous !== userId;
  if (switched) {
    for (const storage of storages) {
      for (const key of PER_USER_STORAGE_KEYS) storage.removeItem(key);
    }
  }
  local.setItem(AUTH.LAST_USER_STORAGE_KEY, userId);
  return switched;
}

/**
 * A signed-out visitor sees the app on this browser: what the last account left in it (its saved interface state, jobs,
 * drafts) goes before any store rehydrates, so the next visitor never sees it. The last-user key stays untouched: removing
 * it would fire a `storage` event that reloads the account's other open tabs, and the next sign-in compares it
 * (`clearPreviousAccount`). A guest never writes it. True when it cleared something.
 */
export function clearAccountStateForGuest(storages: readonly KeyStorage[]): boolean {
  const [local] = storages;
  if (!local) return false;
  try {
    if (local.getItem(AUTH.LAST_USER_STORAGE_KEY) === null) return false;
  } catch {
    return false;
  }
  for (const storage of storages) {
    for (const key of PER_USER_STORAGE_KEYS) storage.removeItem(key);
  }
  return true;
}
