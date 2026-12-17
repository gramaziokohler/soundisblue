/**
 * What the account gate does next, from what it knows so far. Pure, so every path (open, sign in, exchange the
 * Clerk token, explain a refusal) is tested without React or Clerk.
 */

import type { AuthMode, Me } from '@/types';
import type { AUTH_PROBLEMS } from '@/utils/constants';

export type GateProblem = keyof typeof AUTH_PROBLEMS;

/** Outcome of one backend call. */
export type Answer<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'refused'; status: number; code: string | null }
  | { kind: 'unreachable' };

export interface GateState {
  /** `GET /api/public/auth-config`; null while it loads. */
  config: Answer<AuthMode> | null;
  /** Clerk has read its own session (Clerk mode only). */
  clerkLoaded: boolean;
  clerkSignedIn: boolean;
  /** Our cookie was made from the Clerk session that is signed in now (`isCookieOfSession`). */
  cookieMatches: boolean;
  /** `GET /api/me`; null until asked (again). */
  me: Answer<Me> | null;
  /** The exchange of the Clerk token for our cookie; null until tried. Tried once per page load. */
  exchange: Answer<null> | null;
  /** The page shows its app to a visitor without an account (`guestMayOpen`). */
  guestAllowed: boolean;
}

export type GateStep =
  | { kind: 'wait' }
  | { kind: 'open' }
  /** Signed out on a page that allows guests: the app opens without an account (`GuestGate`). */
  | { kind: 'guest' }
  | { kind: 'load-me' }
  | { kind: 'exchange' }
  | { kind: 'login' }
  | { kind: 'problem'; problem: GateProblem };

const UNAUTHORIZED = 401;
const TOO_MANY_REQUESTS = 429;
const SERVER_ERROR = 500;

/** Refusal codes that have their own explanation. */
const EXPLAINED: ReadonlySet<string> = new Set<GateProblem>([
  'blocked',
  'deleting',
  'email_unverified',
  'email_in_use',
  'email_not_allowed',
  'network_signup_limit',
  'rate_limited',
]);

function problemOf(answer: Exclude<Answer<unknown>, { kind: 'ok' }>): GateProblem {
  if (answer.kind === 'unreachable') return 'unreachable';
  if (answer.code !== null && EXPLAINED.has(answer.code)) return answer.code as GateProblem;
  if (answer.status === TOO_MANY_REQUESTS) return 'rate_limited';
  if (answer.status >= SERVER_ERROR) return 'unreachable';
  return 'refused';
}

const problem = (which: GateProblem): GateStep => ({ kind: 'problem', problem: which });

export function decideGate(state: GateState): GateStep {
  const { config, me, exchange } = state;
  if (config === null) return { kind: 'wait' };
  if (config.kind !== 'ok') return problem('unreachable');
  // Cloudflare Access or dev mode: the backend names the user, the app opens as it always did.
  if (config.value !== 'clerk') return { kind: 'open' };
  if (!state.clerkLoaded) return { kind: 'wait' };
  // Clerk says who sits at the browser. A cookie left by somebody else's login never opens the app: without a
  // Clerk session it is dropped, and for another Clerk session it is replaced before anything is read with it.
  if (!state.clerkSignedIn) return state.guestAllowed ? { kind: 'guest' } : { kind: 'login' };
  if (exchange === null && !state.cookieMatches) return { kind: 'exchange' };
  // A failed exchange left the old cookie in place: stop here, never read anything with it.
  if (exchange !== null && exchange.kind !== 'ok') return problem(problemOf(exchange));
  if (me === null) return { kind: 'load-me' };

  if (me.kind === 'ok') {
    const { status } = me.value;
    if (status === 'blocked' || status === 'deleting') return problem(status);
    // An account that has not accepted the terms yet opens too: they show as a notice over the app (`TermsNotice`).
    return { kind: 'open' };
  }
  if (me.kind === 'unreachable' || me.status !== UNAUTHORIZED) return problem(problemOf(me));

  // Our cookie is missing or expired: the Clerk session gets one exchange.
  if (exchange === null) return { kind: 'exchange' };
  // Exchanged, yet still signed out: another exchange would loop.
  return problem('refused');
}
