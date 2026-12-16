'use client';

/**
 * The account gate in Clerk mode, loaded lazily by `AuthGate` (it pulls in `@clerk/react`). It opens the app
 * once our session cookie names an active account that accepted the terms, exchanging the Clerk token for the
 * cookie when needed. Before the app mounts it clears another account's saved state and registers the session
 * renewal that every backend request then shares.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useAuth, useClerk } from '@clerk/react';
import { AuthChecking, AuthProblemPanel } from '@/components/auth/AuthStatus';
import { ClerkRoot } from '@/components/auth/ClerkRoot';
import { TermsDialog } from '@/components/auth/TermsDialog';
import { useTimedOut } from '@/hooks/useTimedOut';
import { clearPreviousAccount } from '@/lib/auth/accountSwitch';
import { decideGate, type Answer } from '@/lib/auth/authGateDecision';
import { authApi } from '@/services/authApi';
import { isCookieOfSession, markSessionStarted, sessionRenewal, startProactiveRenewal } from '@/services/sessionRenewal';
import { useAccountStore } from '@/store';
import type { AuthMode, Me } from '@/types';
import { ApiError } from '@/utils/api-error';
import { AUTH } from '@/utils/constants';
import { loginUrl } from '@/utils/routes';

const CLERK_CONFIG: Answer<AuthMode> = { kind: 'ok', value: 'clerk' };

/** A failed call as the gate sees it. */
function answerOf(error: unknown): Exclude<Answer<never>, { kind: 'ok' }> {
  if (error instanceof ApiError && error.status !== null) {
    return { kind: 'refused', status: error.status, code: error.code };
  }
  return { kind: 'unreachable' };
}

interface ClerkSession {
  getToken: () => Promise<string | null>;
  sessionId: string | null | undefined;
}

/** Exchange the current Clerk token for our cookie; throws the refusal. */
async function exchange({ getToken, sessionId }: ClerkSession): Promise<void> {
  const token = await getToken();
  if (!token || !sessionId) throw new ApiError('No Clerk session', 401, 'signed_out');
  await authApi.exchangeSession(token);
  markSessionStarted(window.localStorage, Date.now(), sessionId);
}

/** Another account's state goes before any store rehydrates; then the account is known to the app. */
function adoptAccount(me: Me): void {
  if (clearPreviousAccount(me.user_id, [window.localStorage, window.sessionStorage])) {
    console.info('[account] another account signed in on this browser: its saved interface state was cleared');
  }
  useAccountStore.getState().setMe(me);
}

function Gate({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, getToken, sessionId } = useAuth();
  const { signOut } = useClerk();
  const [me, setMe] = useState<Answer<Me> | null>(null);
  const [exchanged, setExchanged] = useState<Answer<null> | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const clerkRef = useRef<ClerkSession>({ getToken: () => getToken(), sessionId });
  clerkRef.current = { getToken: () => getToken(), sessionId };
  const busyRef = useRef(false);
  // Clerk's script never loaded (blocked, offline): say so instead of an endless spinner.
  const clerkTimedOut = useTimedOut(!isLoaded, AUTH.CLERK_LOAD_TIMEOUT_MS);

  const step = isOpen
    ? ({ kind: 'open' } as const)
    : decideGate({
        config: CLERK_CONFIG,
        clerkLoaded: isLoaded,
        clerkSignedIn: Boolean(isSignedIn),
        cookieMatches: isLoaded && isCookieOfSession(window.localStorage, sessionId),
        me,
        exchange: exchanged,
      });

  useEffect(() => {
    useAccountStore.getState().setClerkSignOut(() => signOut());
    return () => useAccountStore.getState().setClerkSignOut(null);
  }, [signOut]);

  useEffect(() => {
    if (busyRef.current) return;
    if (step.kind === 'load-me') {
      busyRef.current = true;
      authApi
        .getMe()
        .then((value): Answer<Me> => {
          adoptAccount(value);
          return { kind: 'ok', value };
        })
        .catch(answerOf)
        .then((answer) => {
          busyRef.current = false;
          setMe(answer);
        });
    } else if (step.kind === 'exchange') {
      busyRef.current = true;
      exchange(clerkRef.current)
        .then((): Answer<null> => ({ kind: 'ok', value: null }))
        .catch(answerOf)
        .then((answer) => {
          busyRef.current = false;
          setExchanged(answer);
          if (answer.kind === 'ok') setMe(null);
        });
    } else if (step.kind === 'login') {
      busyRef.current = true;
      const { pathname, search, hash } = window.location;
      // A cookie without a Clerk session is somebody's leftover: end it before the next person signs in.
      authApi
        .logout()
        .catch((error: unknown) => console.warn('[account] ending the old session failed:', error))
        .then(() => window.location.assign(loginUrl(`${pathname}${search}${hash}`)));
    } else if (step.kind === 'open') {
      setIsOpen(true);
    }
  }, [step.kind]);

  // Open: every backend request may now renew the session once, and the tab renews it ahead of time.
  useEffect(() => {
    if (!isOpen) return;
    sessionRenewal.setRenewer(async () => {
      try {
        await exchange(clerkRef.current);
        return true;
      } catch (error) {
        console.warn('[account] session renewal failed:', error);
        return false;
      }
    });
    const stop = startProactiveRenewal();
    return () => {
      stop();
      sessionRenewal.setRenewer(null);
    };
  }, [isOpen]);

  // Another tab signed in as somebody else: the cookie is theirs now, so this page must not go on with it.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      const current = useAccountStore.getState().me?.user_id;
      if (event.key === AUTH.LAST_USER_STORAGE_KEY && current && event.newValue !== current) window.location.reload();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const retry = useCallback(() => {
    setExchanged(null);
    setMe(null);
  }, []);
  const logout = useCallback(() => void useAccountStore.getState().logout(), []);

  if (isOpen) return <>{children}</>;
  if (clerkTimedOut) return <AuthProblemPanel problem="unreachable" onRetry={reloadPage} />;
  if (step.kind === 'problem') {
    return <AuthProblemPanel problem={step.problem} onRetry={retry} onSignOut={isLoaded ? logout : undefined} />;
  }
  if (step.kind === 'terms') {
    const accepted: Me = { ...step.me, terms_accepted: true };
    return (
      <TermsDialog
        onAccepted={() => {
          useAccountStore.getState().setMe(accepted);
          setMe({ kind: 'ok', value: accepted });
        }}
      />
    );
  }
  return <AuthChecking />;
}

/** A script that did not load gets another chance only with a new page. */
const reloadPage = () => window.location.reload();

interface ClerkGateProps {
  publishableKey: string;
  children: ReactNode;
}

export default function ClerkGate({ publishableKey, children }: ClerkGateProps) {
  return (
    <ClerkRoot publishableKey={publishableKey}>
      <Gate>{children}</Gate>
    </ClerkRoot>
  );
}
