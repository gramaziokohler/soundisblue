'use client';

/**
 * The app for a signed-out visitor (Clerk mode, the fresh Home page): the real Home stage, with the sign-up prompt
 * mounted beside it. Nothing here asks the server who the visitor is: no session exchange, no `GET /api/me`, no session
 * renewer (so a 401 never sends the page to the login), no proactive renewal. The server still refuses every route a
 * guest could call. Before the app mounts it clears what the last account left in this browser, and ends our own cookie
 * once if one is left (a cookie without a Clerk session is somebody's leftover).
 *
 * Usage (inside the Clerk gate, once `decideGate` says `guest`):
 * ```tsx
 * <GuestGate>{children}</GuestGate>
 * ```
 */

import { useEffect, useState, type ReactNode } from 'react';
import { AuthChecking } from '@/components/auth/AuthStatus';
import { SignUpPrompt } from '@/components/auth/SignUpPrompt';
import { clearAccountStateForGuest } from '@/lib/auth/accountSwitch';
import { authApi } from '@/services/authApi';
import { useGuestStore } from '@/store';

interface GuestGateProps {
  children: ReactNode;
}

export function GuestGate({ children }: GuestGateProps) {
  const isGuest = useGuestStore((s) => s.isGuest);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // Before the app mounts (so before any store rehydrates): the last account's saved state goes.
    if (clearAccountStateForGuest([window.localStorage, window.sessionStorage])) {
      console.info('[account] a visitor without an account: the last account\'s saved interface state was cleared');
    }
    useGuestStore.getState().enterGuest();
    setReady(true);
    // Once, and no redirect: a leftover cookie must not answer for a visitor.
    authApi.logout().catch((error: unknown) => console.warn('[account] ending the old session failed:', error));
    return () => useGuestStore.getState().leaveGuest();
  }, []);

  if (!ready || !isGuest) return <AuthChecking />;
  return (
    <>
      {children}
      <SignUpPrompt />
    </>
  );
}
