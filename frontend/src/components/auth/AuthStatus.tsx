'use client';

/** Full-page states of the account gate: checking the login, and a refusal with what the user can do next. */

import { Spinner } from '@/components/ui/Spinner';
import type { GateProblem } from '@/lib/auth/authGateDecision';
import { AUTH, AUTH_PROBLEMS } from '@/utils/constants';

interface AuthCheckingProps {
  /** What is being waited for; "Checking your login…" by default. */
  message?: string;
}

export function AuthChecking({ message = AUTH.CHECKING }: AuthCheckingProps) {
  return (
    <div className="viewer-recovery viewer-recovery--page" role="status" aria-live="polite">
      <div className="auth-status">
        <Spinner size={20} />
        <span className="viewer-recovery__message">{message}</span>
      </div>
    </div>
  );
}

/** Problems a new attempt may solve. */
const RETRYABLE: ReadonlySet<GateProblem> = new Set<GateProblem>([
  'email_unverified',
  'rate_limited',
  'unreachable',
  'refused',
]);
/** Problems of the signed-in account: another account is the way out. */
const SIGN_OUT: ReadonlySet<GateProblem> = new Set<GateProblem>([
  'blocked',
  'deleting',
  'email_unverified',
  'email_in_use',
  'email_not_allowed',
  'network_signup_limit',
  'refused',
]);

interface AuthProblemPanelProps {
  problem: GateProblem;
  onRetry: () => void;
  /** Absent before Clerk has loaded: there is nobody to sign out yet. */
  onSignOut?: () => void;
}

export function AuthProblemPanel({ problem, onRetry, onSignOut }: AuthProblemPanelProps) {
  const { title, text } = AUTH_PROBLEMS[problem];
  return (
    <div className="viewer-recovery viewer-recovery--page">
      <div className="viewer-recovery__card" role="alert">
        <p className="viewer-recovery__title">{title}</p>
        <p className="viewer-recovery__message">{text}</p>
        <div className="auth-status__actions">
          {RETRYABLE.has(problem) && (
            <button type="button" className="viewer-recovery__button" onClick={onRetry}>
              {AUTH.TRY_AGAIN}
            </button>
          )}
          {onSignOut && SIGN_OUT.has(problem) && (
            <button type="button" className="btn-secondary auth-status__secondary" onClick={onSignOut}>
              {AUTH.SIGN_OUT}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
