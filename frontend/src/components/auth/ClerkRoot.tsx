'use client';

/**
 * Clerk's provider with the app's look: colours and radius from the CSS tokens, so its forms follow the light and
 * dark themes. Imported only by the lazily loaded Clerk chunks (`ClerkGate`, `ClerkAuthForm`).
 */

import type { ReactNode } from 'react';
import { ClerkProvider } from '@clerk/react';
import { ROUTES } from '@/utils/routes';

/** Token references, resolved by the browser: Clerk accepts CSS variables in its appearance variables. */
const APPEARANCE = {
  variables: {
    colorPrimary: 'var(--color-primary)',
    colorPrimaryForeground: 'var(--color-on-blue)',
    colorDanger: 'var(--color-error)',
    colorSuccess: 'var(--color-success)',
    colorWarning: 'var(--color-warning)',
    colorBackground: 'var(--color-surface)',
    colorForeground: 'var(--foreground)',
    colorMutedForeground: 'var(--color-secondary-hover)',
    colorMuted: 'var(--color-secondary-lighter)',
    colorInput: 'var(--color-secondary-lighter)',
    colorInputForeground: 'var(--foreground)',
    colorBorder: 'var(--color-border-strong)',
    colorRing: 'var(--color-primary-light)',
    colorModalBackdrop: 'var(--color-overlay-bg)',
    fontFamily: 'var(--font-sans)',
    borderRadius: 'var(--radius-md)',
  },
};

interface ClerkRootProps {
  publishableKey: string;
  children: ReactNode;
}

export function ClerkRoot({ publishableKey, children }: ClerkRootProps) {
  return (
    <ClerkProvider
      publishableKey={publishableKey}
      appearance={APPEARANCE}
      signInUrl={ROUTES.LOGIN}
      signUpUrl={ROUTES.SIGNUP}
      afterSignOutUrl={ROUTES.HOME}
    >
      {children}
    </ClerkProvider>
  );
}
