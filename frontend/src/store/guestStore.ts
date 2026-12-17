/**
 * The signed-out visitor of the app (Clerk mode, the fresh Home page): `isGuest` is true while the account gate shows
 * the app without an account, and `promptOpen` says the "Create a free account" prompt is up. The server still
 * answers 401 to every route a guest could call, so nothing here protects data: it only keeps the page from asking
 * (`isGuestActive()` in the loaders) and turns an action that needs the server into the prompt (`requireAccount`).
 *
 * Not persisted: the gate sets it on every load.
 */
import { create } from 'zustand';
import { devtools } from 'zustand/middleware';

interface GuestState {
  isGuest: boolean;
  promptOpen: boolean;
  enterGuest: () => void;
  /** The visitor signed in (or the page is going away): back to a normal account page. */
  leaveGuest: () => void;
  openSignUpPrompt: () => void;
  closeSignUpPrompt: () => void;
}

export const useGuestStore = create<GuestState>()(
  devtools(
    (set) => ({
      isGuest: false,
      promptOpen: false,
      enterGuest: () => set({ isGuest: true }, false, 'guest/enter'),
      leaveGuest: () => set({ isGuest: false, promptOpen: false }, false, 'guest/leave'),
      openSignUpPrompt: () => set({ promptOpen: true }, false, 'guest/openPrompt'),
      closeSignUpPrompt: () => set({ promptOpen: false }, false, 'guest/closePrompt'),
    }),
    { name: 'guestStore' },
  ),
);

/** Non-hook read for loaders, event handlers and module code (like `isShareViewActive`). */
export function isGuestActive(): boolean {
  return useGuestStore.getState().isGuest;
}
