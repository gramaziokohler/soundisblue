/**
 * The signed-in account (Clerk mode): who it is, the backend's auth mode, and signing out. Filled by the account
 * gate before the app mounts; empty in the other modes, where the backend names the user. Not persisted.
 */

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { runSignOut, type ClerkSignOut, type SceneLeave, type SignOutResult } from '@/lib/auth/signOutFlow';
import { requestAccessState, withAccessRequested } from '@/lib/plan/requestAccess';
import { authApi } from '@/services/authApi';
import { sessionRenewal } from '@/services/sessionRenewal';
import type { AuthMode, Me } from '@/types';
import { AUTH } from '@/utils/constants';
import { ROUTES } from '@/utils/routes';

interface AccountState {
  me: Me | null;
  /** Null until the gate has read the auth config. */
  authMode: AuthMode | null;
  /** Clerk's own sign-out, registered by the Clerk gate. It goes to `redirectUrl` itself. */
  clerkSignOut: ClerkSignOut | null;
  /** The open project's scene saver, registered by `useSceneSave` so that signing out saves it first. */
  sceneLeave: SceneLeave | null;
  /** The "request a full account" dialog, mounted once by the account gate; any lock or button opens it. */
  requestAccessOpen: boolean;

  setAuthMode: (mode: AuthMode) => void;
  setMe: (me: Me) => void;
  setClerkSignOut: (signOut: ClerkSignOut | null) => void;
  setSceneLeave: (leave: SceneLeave | null) => void;
  /** Open the dialog; does nothing unless this account can still ask (a free account in Clerk mode, not yet sent). */
  openRequestAccess: () => void;
  closeRequestAccess: () => void;
  /** The request was sent: the account says so until the next read of `GET /api/me` confirms it. */
  markAccessRequested: () => void;
  /** Read the account again (`GET /api/me`); null when that fails. Only the latest read is kept. */
  load: () => Promise<Me | null>;
  /**
   * Save the open scene, end our session, then Clerk's, which goes to the app (and so to the login). `unsaved`: the scene could not
   * be saved and nothing ended; ask the user, then call again with `skipSave`.
   */
  logout: (options?: { skipSave?: boolean }) => Promise<SignOutResult>;
}

/** Reads of the account: an older one that answers last must not bring back an older count. */
let loadSequence = 0;

export const useAccountStore = create<AccountState>()(
  devtools(
    (set, get) => ({
      me: null,
      authMode: null,
      clerkSignOut: null,
      sceneLeave: null,
      requestAccessOpen: false,

      setAuthMode: (authMode) => set({ authMode }, false, 'account/setAuthMode'),
      setMe: (me) => set({ me }, false, 'account/setMe'),
      setClerkSignOut: (clerkSignOut) => set({ clerkSignOut }, false, 'account/setClerkSignOut'),
      setSceneLeave: (sceneLeave) => set({ sceneLeave }, false, 'account/setSceneLeave'),
      openRequestAccess: () => {
        if (requestAccessState(get().authMode, get().me) !== 'available') return;
        set({ requestAccessOpen: true }, false, 'account/openRequestAccess');
      },
      closeRequestAccess: () => set({ requestAccessOpen: false }, false, 'account/closeRequestAccess'),
      markAccessRequested: () => set({ me: withAccessRequested(get().me) }, false, 'account/markAccessRequested'),

      load: async () => {
        const sequence = ++loadSequence;
        try {
          const me = await authApi.getMe();
          if (sequence === loadSequence) set({ me }, false, 'account/load');
          return me;
        } catch (error) {
          console.warn('[account] could not read the account:', error);
          return null;
        }
      },

      logout: async ({ skipSave = false } = {}) => {
        const result = await runSignOut(
          {
            scene: get().sceneLeave,
            saveTimeoutMs: AUTH.LOGOUT_SAVE_TIMEOUT_MS,
            stopRenewal: () => sessionRenewal.setRenewer(null),
            endSession: () => authApi.logout(),
            clerkSignOut: get().clerkSignOut,
            navigate: (url) => window.location.assign(url),
            redirectUrl: ROUTES.APP,
          },
          { skipSave },
        );
        if (result === 'signed-out') set({ me: null, requestAccessOpen: false }, false, 'account/logout');
        return result;
      },
    }),
    { name: 'accountStore' },
  ),
);
