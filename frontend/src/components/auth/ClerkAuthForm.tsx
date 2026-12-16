'use client';

/**
 * Clerk's sign-in or sign-up form (hash routing, so /login and /signup stay single pages), loaded lazily by
 * `AuthPage` in Clerk mode only. An existing Clerk session goes straight on to `next`.
 */

import { useEffect } from 'react';
import { SignIn, SignUp, useAuth } from '@clerk/react';
import { AuthChecking } from '@/components/auth/AuthStatus';
import { ClerkRoot } from '@/components/auth/ClerkRoot';
import { ROUTES } from '@/utils/routes';

export type AuthFormKind = 'sign-in' | 'sign-up';

interface FormProps {
  kind: AuthFormKind;
  /** Already passed through `safeNext`. */
  next: string;
}

/** The other form keeps `next`, so switching between them does not lose where the user was going. */
const withNext = (page: string, next: string) => `${page}?next=${encodeURIComponent(next)}`;

function Form({ kind, next }: FormProps) {
  const { isLoaded, isSignedIn } = useAuth();

  useEffect(() => {
    // The app exchanges the Clerk session for our cookie when it opens.
    if (isLoaded && isSignedIn) window.location.replace(next);
  }, [isLoaded, isSignedIn, next]);

  if (!isLoaded || isSignedIn) return <AuthChecking />;
  return kind === 'sign-in' ? (
    <SignIn routing="hash" signUpUrl={withNext(ROUTES.SIGNUP, next)} forceRedirectUrl={next} signUpForceRedirectUrl={next} />
  ) : (
    <SignUp routing="hash" signInUrl={withNext(ROUTES.LOGIN, next)} forceRedirectUrl={next} signInForceRedirectUrl={next} />
  );
}

interface ClerkAuthFormProps extends FormProps {
  publishableKey: string;
}

export default function ClerkAuthForm({ publishableKey, kind, next }: ClerkAuthFormProps) {
  return (
    <ClerkRoot publishableKey={publishableKey}>
      <Form kind={kind} next={next} />
    </ClerkRoot>
  );
}
