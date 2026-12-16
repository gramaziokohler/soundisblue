/**
 * Renewal of our session cookie (Clerk mode only). The Clerk gate registers a renewer, which exchanges a fresh
 * Clerk token for a new cookie; without one (other modes, public pages, the share view) nothing is ever renewed.
 */

import { AUTH } from '@/utils/constants';

/** Exchanges a fresh Clerk token for a new cookie; true when the cookie was set. */
type Renewer = () => Promise<boolean>;

/** One renewal at a time, shared by every request that found the session expired. */
export class SessionRenewal {
  private renewer: Renewer | null = null;
  private inFlight: Promise<boolean> | null = null;
  private renewals = 0;

  setRenewer(renewer: Renewer | null): void {
    this.renewer = renewer;
  }

  get enabled(): boolean {
    return this.renewer !== null;
  }

  /** Counts the renewals that worked: a request sent before the last one is repeated without renewing again. */
  get generation(): number {
    return this.renewals;
  }

  renew(): Promise<boolean> {
    const renewer = this.renewer;
    if (!renewer) return Promise.resolve(false);
    this.inFlight ??= renewer()
      .catch(() => false)
      .then((ok) => {
        if (ok) this.renewals += 1;
        this.inFlight = null;
        return ok;
      });
    return this.inFlight;
  }
}

/** The renewal every backend request of this page shares. */
export const sessionRenewal = new SessionRenewal();

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** Note when the cookie was exchanged, so the tab knows when it gets old, and from which Clerk session. */
export function markSessionStarted(storage: KeyValueStorage, now: number, clerkSessionId: string): void {
  try {
    storage.setItem(AUTH.CLERK_SESSION_STORAGE_KEY, clerkSessionId);
    storage.setItem(AUTH.SESSION_STARTED_STORAGE_KEY, String(now));
  } catch {
    // Storage full or blocked: the tab then renews at every check, which still works.
  }
}

/** True when our cookie was made from this Clerk session. Unknown counts as no: the cookie is then exchanged. */
export function isCookieOfSession(storage: KeyValueStorage, clerkSessionId: string | null | undefined): boolean {
  if (!clerkSessionId) return false;
  try {
    return storage.getItem(AUTH.CLERK_SESSION_STORAGE_KEY) === clerkSessionId;
  } catch {
    return false;
  }
}

/** Age of the cookie in ms; unknown counts as old, so that it is renewed. */
function sessionAge(storage: KeyValueStorage, now: number): number {
  const started = Number(storage.getItem(AUTH.SESSION_STARTED_STORAGE_KEY));
  return Number.isFinite(started) && started > 0 ? now - started : Number.POSITIVE_INFINITY;
}

interface ProactiveRenewalOptions {
  renewal?: SessionRenewal;
  storage?: KeyValueStorage;
  now?: () => number;
  isVisible?: () => boolean;
}

/**
 * Renew the cookie before it expires while the tab is in use: media elements, the 3D loaders and the event
 * stream cannot renew it on a 401 by themselves. Returns the stop function.
 */
export function startProactiveRenewal({
  renewal = sessionRenewal,
  storage = window.localStorage,
  now = Date.now,
  isVisible = () => document.visibilityState === 'visible',
}: ProactiveRenewalOptions = {}): () => void {
  let lastFailure = Number.NEGATIVE_INFINITY;
  const check = () => {
    const time = now();
    if (!isVisible() || time - lastFailure < AUTH.RENEW_RETRY_MS) return;
    if (sessionAge(storage, time) < AUTH.RENEW_AFTER_MS) return;
    void renewal.renew().then((ok) => {
      if (!ok) lastFailure = now();
    });
  };
  const timer = setInterval(check, AUTH.RENEW_CHECK_INTERVAL_MS);
  document.addEventListener('visibilitychange', check);
  check();
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', check);
  };
}
