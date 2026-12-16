/**
 * Renewal of our session cookie (Clerk mode only). The Clerk gate registers a renewer, which exchanges a fresh
 * Clerk token for a new cookie; without one (other modes, public pages, the share view) nothing is ever renewed.
 */

import { ApiError } from '@/utils/api-error';
import { AUTH } from '@/utils/constants';

/**
 * How a renewal ended. `signed-out` (the exchange answered 401 signed_out, or Clerk has no session) is the only one
 * that leads to the login page; `refused` (blocked, being deleted, another account's email…) reloads into the
 * gate's explanation; `temporary` (offline, 429, 5xx, a Clerk outage) keeps the app open and is retried.
 */
export type RenewOutcome = 'renewed' | 'signed-out' | 'refused' | 'temporary';
type Renewer = () => Promise<RenewOutcome>;
/** `retrying`: the last renewal failed for a temporary reason and is tried again; the app says so. */
type RenewalStatus = 'ok' | 'retrying';
type Exit = (outcome: 'signed-out' | 'refused') => void;

interface Timers {
  set: (run: () => void, ms: number) => number;
  clear: (id: number) => void;
}

const UNAUTHORIZED = 401;
const REQUEST_TIMEOUT = 408;
const TOO_MANY_REQUESTS = 429;
const SERVER_ERROR = 500;
const SIGNED_OUT_CODE = 'signed_out';

/** What a failed exchange means for the session. */
export function renewOutcomeOf(error: unknown): Exclude<RenewOutcome, 'renewed'> {
  if (!(error instanceof ApiError) || error.status === null) return 'temporary';
  const { status, code } = error;
  if (status === UNAUTHORIZED) return code === SIGNED_OUT_CODE ? 'signed-out' : 'temporary';
  if (status === REQUEST_TIMEOUT || status === TOO_MANY_REQUESTS || status >= SERVER_ERROR) return 'temporary';
  return 'refused';
}

const BROWSER_TIMERS: Timers = {
  set: (run, ms) => window.setTimeout(run, ms),
  clear: (id) => window.clearTimeout(id),
};

interface SessionRenewalOptions {
  timers?: Timers;
  retryDelaysMs?: readonly number[];
}

/** One renewal at a time, shared by every request that found the session expired. */
export class SessionRenewal {
  private renewer: Renewer | null = null;
  private exit: Exit | null = null;
  private inFlight: Promise<RenewOutcome> | null = null;
  private renewals = 0;
  private currentStatus: RenewalStatus = 'ok';
  private readonly listeners = new Set<() => void>();
  private retryTimer: number | null = null;
  private retryAttempt = 0;
  private readonly timers: Timers;
  private readonly retryDelaysMs: readonly number[];

  constructor({ timers = BROWSER_TIMERS, retryDelaysMs = AUTH.RENEW_RETRY_DELAYS_MS }: SessionRenewalOptions = {}) {
    this.timers = timers;
    this.retryDelaysMs = retryDelaysMs;
  }

  setRenewer(renewer: Renewer | null): void {
    this.renewer = renewer;
    if (!renewer) this.stopRetrying();
  }

  /** What to do when the session is gone (`signed-out`) or the account refused (`refused`). */
  setExit(exit: Exit | null): void {
    this.exit = exit;
  }

  get enabled(): boolean {
    return this.renewer !== null;
  }

  /** Counts the renewals that worked: a request sent before the last one is repeated without renewing again. */
  get generation(): number {
    return this.renewals;
  }

  get status(): RenewalStatus {
    return this.currentStatus;
  }

  /** Called when `status` changes. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  renew(): Promise<RenewOutcome> {
    const renewer = this.renewer;
    // Other modes, or a sign-out on its way: nothing to renew and nowhere to go.
    if (!renewer) return Promise.resolve('temporary');
    this.inFlight ??= renewer()
      .catch((): RenewOutcome => 'temporary')
      .then((outcome) => {
        this.inFlight = null;
        this.settle(outcome);
        return outcome;
      });
    return this.inFlight;
  }

  /** Another tab exchanged a new cookie (it is this tab's too): requests sent before are repeated as they are. */
  noteRenewedElsewhere(): void {
    this.renewals += 1;
    this.stopRetrying();
  }

  private settle(outcome: RenewOutcome): void {
    if (outcome === 'renewed') {
      this.renewals += 1;
      this.stopRetrying();
    } else if (outcome === 'temporary') {
      if (this.renewer) this.scheduleRetry();
    } else {
      this.stopRetrying();
      this.exit?.(outcome);
    }
  }

  private scheduleRetry(): void {
    this.setStatus('retrying');
    if (this.retryTimer !== null) return;
    const delay = this.retryDelaysMs[Math.min(this.retryAttempt, this.retryDelaysMs.length - 1)];
    this.retryAttempt += 1;
    this.retryTimer = this.timers.set(() => {
      this.retryTimer = null;
      void this.renew();
    }, delay);
  }

  private stopRetrying(): void {
    if (this.retryTimer !== null) this.timers.clear(this.retryTimer);
    this.retryTimer = null;
    this.retryAttempt = 0;
    this.setStatus('ok');
  }

  private setStatus(status: RenewalStatus): void {
    if (status === this.currentStatus) return;
    this.currentStatus = status;
    this.listeners.forEach((listener) => listener());
  }
}

/** The renewal every backend request of this page shares. */
export const sessionRenewal = new SessionRenewal();

/**
 * Every tab of the browser shares one cookie, and an exchange ends the cookie it replaces. A renewal written by
 * another tab (`SESSION_STARTED_STORAGE_KEY`) counts as this tab's own, so this tab does not exchange in turn.
 * Returns the stop function.
 */
export function shareRenewalsAcrossTabs(renewal: SessionRenewal, target: EventTarget = window): () => void {
  const onStorage = (event: Event) => {
    // Only storage events reach this listener; `key` and `newValue` are what a StorageEvent carries.
    const { key, newValue } = event as StorageEvent;
    if (key === AUTH.SESSION_STARTED_STORAGE_KEY && newValue !== null) renewal.noteRenewedElsewhere();
  };
  target.addEventListener('storage', onStorage);
  return () => target.removeEventListener('storage', onStorage);
}

/** The part of `navigator.locks` a renewal uses. */
interface LockRequester {
  request<T>(name: string, run: () => Promise<T>): Promise<T>;
}

/** Web Locks where the browser has them; null runs the exchange directly. */
export function browserLocks(): LockRequester | null {
  if (typeof navigator === 'undefined' || !navigator.locks) return null;
  const locks = navigator.locks;
  // `request` resolves with what the callback's promise resolves with.
  return { request: async (name, run) => await locks.request(name, run) };
}

interface RenewAcrossTabsDeps {
  locks: LockRequester | null;
  /** `SESSION_STARTED_STORAGE_KEY` as stored now. */
  readStamp: () => string | null;
  exchange: () => Promise<RenewOutcome>;
}

/**
 * One exchange at a time across the tabs: under a Web Lock, and none at all when another tab renewed while this one
 * waited for the lock.
 */
export function renewAcrossTabs({ locks, readStamp, exchange }: RenewAcrossTabsDeps): Promise<RenewOutcome> {
  const before = readStamp();
  const run = (): Promise<RenewOutcome> => (readStamp() !== before ? Promise.resolve('renewed') : exchange());
  return locks ? locks.request(AUTH.RENEW_LOCK_NAME, run) : run();
}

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
    // A failed renewal is already being retried with its own backoff.
    if (!isVisible() || renewal.status === 'retrying' || time - lastFailure < AUTH.RENEW_RETRY_MS) return;
    if (sessionAge(storage, time) < AUTH.RENEW_AFTER_MS) return;
    void renewal.renew().then((outcome) => {
      if (outcome !== 'renewed') lastFailure = now();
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
