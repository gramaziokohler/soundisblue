'use client';

/**
 * Wraps the pages that need a login (the app at /, /account, /admin). It reads the backend's auth mode: in Cloudflare
 * and dev mode the app opens as it always did; in Clerk mode it loads Clerk (only then) and lets `ClerkGate`
 * decide. Nothing inside mounts before the gate opens, so the app's mount effects never run signed out.
 *
 * The auth config is tried again with backoff while "Connecting…" shows (a backend restart during a deploy takes up
 * to a minute), then the unreachable panel shows and keeps trying. A tab that last read a mode other than Clerk
 * opens at once and checks in the background. An answer of Cloudflare Access reloads the page once, into its login.
 * In Clerk mode a page restored from the back/forward cache (Back after a sign-out) reloads before it shows.
 *
 * `allowGuest` (the app page only): in Clerk mode a signed-out visitor of the fresh Home sees the app instead of the
 * login, and only an action that needs the server asks them to sign up (`ClerkGate`, `GuestGate`).
 *
 * Usage:
 * ```tsx
 * <AuthGate>{children}</AuthGate>
 * ```
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { AuthChecking, AuthProblemPanel } from '@/components/auth/AuthStatus';
import { configFailure, configRetryDelay, readCachedMode, writeCachedMode } from '@/lib/auth/authConfigLoad';
import { decideGate, type Answer } from '@/lib/auth/authGateDecision';
import { claimReload } from '@/lib/auth/reloadOnce';
import { authApi } from '@/services/authApi';
import { useAccountStore } from '@/store';
import type { AuthMode } from '@/types';
import { AUTH } from '@/utils/constants';

/** Its own chunk: pages outside Clerk mode never download Clerk. */
const ClerkGate = dynamic(() => import('@/components/auth/ClerkGate'), { ssr: false, loading: () => <AuthChecking /> });

/** Shown while the auth config has not answered yet. */
const Connecting = () => <AuthChecking message={AUTH.CONNECTING} />;

interface AuthGateProps {
  children: ReactNode;
  allowGuest?: boolean;
}

export function AuthGate({ children, allowGuest = false }: AuthGateProps) {
  const [config, setConfig] = useState<Answer<AuthMode> | null>(null);
  const [publishableKey, setPublishableKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    // A tab outside Clerk mode opens at once; the config is still read, and a switch to Clerk reloads the page.
    const cached = readCachedMode(window.sessionStorage);
    const openedEarly = cached !== null && cached !== 'clerk';
    if (openedEarly) {
      useAccountStore.getState().setAuthMode(cached);
      setConfig({ kind: 'ok', value: cached });
    }

    let failures = 0;
    const tryOnce = () => {
      authApi
        .getAuthConfig()
        .then(({ auth_mode, clerk_publishable_key }) => {
          if (cancelled) return;
          writeCachedMode(window.sessionStorage, auth_mode);
          if (openedEarly) {
            if (auth_mode === 'clerk') window.location.reload();
            return;
          }
          useAccountStore.getState().setAuthMode(auth_mode);
          setPublishableKey(clerk_publishable_key);
          // Clerk mode without a key cannot sign anybody in (the backend refuses to start that way).
          setConfig(auth_mode === 'clerk' && !clerk_publishable_key ? { kind: 'unreachable' } : { kind: 'ok', value: auth_mode });
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          console.warn('[account] could not read the auth config:', error);
          // Cloudflare Access answered: a new page lets Access show its login. Once only, never a loop.
          if (
            configFailure(error) === 'access-login' &&
            claimReload(window.sessionStorage, AUTH.ACCESS_RELOAD_STORAGE_KEY, Date.now(), AUTH.RELOAD_GUARD_MS)
          ) {
            window.location.reload();
            return;
          }
          // Already open with the mode this tab knew: the check was only a check.
          if (openedEarly) return;
          const delay = configRetryDelay(failures);
          failures += 1;
          if (delay === null) setConfig({ kind: 'unreachable' });
          timer = window.setTimeout(tryOnce, delay ?? AUTH.CONFIG_UNREACHABLE_RETRY_MS);
        });
    };
    tryOnce();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [attempt]);

  // Back after a sign-out may restore the previous user's page from the back/forward cache: hide it and reload.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      const mode = useAccountStore.getState().authMode ?? readCachedMode(window.sessionStorage);
      if (mode !== 'clerk') return;
      document.documentElement.setAttribute('data-auth-reloading', '');
      window.location.reload();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  const retry = useCallback(() => {
    setConfig(null);
    setAttempt((n) => n + 1);
  }, []);

  if (config?.kind === 'ok' && config.value === 'clerk' && publishableKey) {
    return (
      <ClerkGate publishableKey={publishableKey} allowGuest={allowGuest}>
        {children}
      </ClerkGate>
    );
  }
  // Before Clerk loads only the config matters: wait, open, or say the server cannot be reached.
  const step = decideGate({
    config,
    clerkLoaded: false,
    clerkSignedIn: false,
    cookieMatches: false,
    me: null,
    exchange: null,
    guestAllowed: false,
  });
  if (step.kind === 'open') return <>{children}</>;
  if (step.kind === 'problem') return <AuthProblemPanel problem={step.problem} onRetry={retry} />;
  return <Connecting />;
}
