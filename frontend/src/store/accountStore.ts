/**
 * The signed-in account (Clerk mode): who it is, the backend's auth mode, and signing out. Filled by the account
 * gate before the app mounts; empty in the other modes, where the backend names the user. Not persisted.
 */

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { authApi } from '@/services/authApi';
import { sessionRenewal } from '@/services/sessionRenewal';
import type { AuthMode, Me } from '@/types';
import { ROUTES } from '@/utils/routes';

type SignOut = () => Promise<void>;

interface AccountState {
  me: Me | null;
  /** Null until the gate has read the auth config. */
  authMode: AuthMode | null;
  /** Clerk's own sign-out, registered by the Clerk gate. */
  clerkSignOut: SignOut | null;

  setAuthMode: (mode: AuthMode) => void;
  setMe: (me: Me) => void;
  setClerkSignOut: (signOut: SignOut | null) => void;
  /** Read the account again (`GET /api/me`); null when that fails. */
  load: () => Promise<Me | null>;
  /** End our session, then Clerk's, then go to the landing page. */
  logout: () => Promise<void>;
}

export const useAccountStore = create<AccountState>()(
  devtools(
    (set, get) => ({
      me: null,
      authMode: null,
      clerkSignOut: null,

      setAuthMode: (authMode) => set({ authMode }, false, 'account/setAuthMode'),
      setMe: (me) => set({ me }, false, 'account/setMe'),
      setClerkSignOut: (clerkSignOut) => set({ clerkSignOut }, false, 'account/setClerkSignOut'),

      load: async () => {
        try {
          const me = await authApi.getMe();
          set({ me }, false, 'account/load');
          return me;
        } catch (error) {
          console.warn('[account] could not read the account:', error);
          return null;
        }
      },

      logout: async () => {
        // No renewal may bring the session back while it ends.
        sessionRenewal.setRenewer(null);
        await authApi.logout().catch((error: unknown) => console.warn('[account] logout failed:', error));
        await get().clerkSignOut?.().catch((error: unknown) => console.warn('[account] Clerk sign-out failed:', error));
        set({ me: null }, false, 'account/logout');
        window.location.assign(ROUTES.HOME);
      },
    }),
    { name: 'accountStore' },
  ),
);
