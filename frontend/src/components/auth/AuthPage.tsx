'use client';

/**
 * Body of /login and /signup: Clerk's form in Clerk mode, loaded only then; in the other modes there is nothing
 * to sign in to, so the page goes on to the app. `next` is read from the address and passed through `safeNext`.
 * The footer keeps Terms, Privacy and Docs reachable for a visitor who is not signed in.
 *
 * Usage:
 * ```tsx
 * <AuthPage kind="sign-in" />
 * ```
 */

import { useCallback, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { AuthChecking, AuthProblemPanel } from '@/components/auth/AuthStatus';
import type { AuthFormKind } from '@/components/auth/ClerkAuthForm';
import { Logo } from '@/components/ui/Logo';
import { authApi } from '@/services/authApi';
import { APP_BRAND, AUTH } from '@/utils/constants';
import { NEXT_QUERY_PARAM, ROUTES, safeNext } from '@/utils/routes';

const ClerkAuthForm = dynamic(() => import('@/components/auth/ClerkAuthForm'), { ssr: false, loading: () => <AuthChecking /> });

type PageState = { kind: 'loading' } | { kind: 'failed' } | { kind: 'clerk'; publishableKey: string; next: string };

interface AuthPageProps {
  kind: AuthFormKind;
}

export function AuthPage({ kind }: AuthPageProps) {
  const [state, setState] = useState<PageState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    // Read on the client, after mount: search params can be empty during hydration.
    const next = safeNext(new URLSearchParams(window.location.search).get(NEXT_QUERY_PARAM));
    authApi
      .getAuthConfig()
      .then(({ auth_mode, clerk_publishable_key }) => {
        if (cancelled) return;
        if (auth_mode !== 'clerk' || !clerk_publishable_key) {
          window.location.replace(ROUTES.APP);
          return;
        }
        setState({ kind: 'clerk', publishableKey: clerk_publishable_key, next });
      })
      .catch((error: unknown) => {
        console.warn('[account] could not read the auth config:', error);
        if (!cancelled) setState({ kind: 'failed' });
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setState({ kind: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  if (state.kind === 'failed') return <AuthProblemPanel problem="unreachable" onRetry={retry} />;
  return (
    <div className="public-page">
      <header className="public-header">
        <Link href={ROUTES.APP} className="doc-brand logo-host">
          <Logo size={24} />
          <span>{APP_BRAND}</span>
        </Link>
      </header>
      <main className="auth-page__form">
        {state.kind === 'clerk' ? (
          <ClerkAuthForm publishableKey={state.publishableKey} kind={kind} next={state.next} />
        ) : (
          <AuthChecking />
        )}
      </main>
      <footer className="public-footer">
        <Link href={ROUTES.TERMS}>{AUTH.TERMS_LINK}</Link>
        <Link href={ROUTES.PRIVACY}>{AUTH.PRIVACY_LINK}</Link>
        <Link href={ROUTES.DOCS}>{AUTH.DOCS_LINK}</Link>
      </footer>
    </div>
  );
}
