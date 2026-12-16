'use client';

/**
 * Wraps the pages that need a login (/app, /account, /admin). It reads the backend's auth mode: in Cloudflare
 * and dev mode the app opens as it always did; in Clerk mode it loads Clerk (only then) and lets `ClerkGate`
 * decide. Nothing inside mounts before the gate opens, so the app's mount effects never run signed out.
 *
 * Usage:
 * ```tsx
 * <AuthGate>{children}</AuthGate>
 * ```
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { AuthChecking, AuthProblemPanel } from '@/components/auth/AuthStatus';
import { decideGate, type Answer } from '@/lib/auth/authGateDecision';
import { authApi } from '@/services/authApi';
import { useAccountStore } from '@/store';
import type { AuthMode } from '@/types';
import { ApiError } from '@/utils/api-error';

/** Its own chunk: pages outside Clerk mode never download Clerk. */
const ClerkGate = dynamic(() => import('@/components/auth/ClerkGate'), { ssr: false, loading: AuthChecking });

interface AuthGateProps {
  children: ReactNode;
}

export function AuthGate({ children }: AuthGateProps) {
  const [config, setConfig] = useState<Answer<AuthMode> | null>(null);
  const [publishableKey, setPublishableKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    authApi
      .getAuthConfig()
      .then(({ auth_mode, clerk_publishable_key }) => {
        if (cancelled) return;
        useAccountStore.getState().setAuthMode(auth_mode);
        setPublishableKey(clerk_publishable_key);
        // Clerk mode without a key cannot sign anybody in (the backend refuses to start that way).
        setConfig(auth_mode === 'clerk' && !clerk_publishable_key ? { kind: 'unreachable' } : { kind: 'ok', value: auth_mode });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.warn('[account] could not read the auth config:', error);
        setConfig(error instanceof ApiError && error.status !== null
          ? { kind: 'refused', status: error.status, code: error.code }
          : { kind: 'unreachable' });
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setConfig(null);
    setAttempt((n) => n + 1);
  }, []);

  if (config?.kind === 'ok' && config.value === 'clerk' && publishableKey) {
    return <ClerkGate publishableKey={publishableKey}>{children}</ClerkGate>;
  }
  // Before Clerk loads only the config matters: wait, open, or say the server cannot be reached.
  const step = decideGate({ config, clerkLoaded: false, clerkSignedIn: false, cookieMatches: false, me: null, exchange: null });
  if (step.kind === 'open') return <>{children}</>;
  if (step.kind === 'problem') return <AuthProblemPanel problem={step.problem} onRetry={retry} />;
  return <AuthChecking />;
}
