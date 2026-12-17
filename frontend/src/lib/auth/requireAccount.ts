/**
 * The one check before anything that needs the server (generating, uploading, saving, settings that sync…): a signed-out
 * visitor gets the sign-up prompt and `false`, so the caller stops before it creates any local state; an account, and
 * every other auth mode, gets `true`.
 *
 * Usage:
 * ```ts
 * if (!requireAccount()) return;
 * startScene(prompt, options);
 * ```
 */

// Direct store import, as in services/api.ts: the barrel imports every store, which import this file.
import { useGuestStore } from '@/store/guestStore';

export function requireAccount(): boolean {
  const { isGuest, openSignUpPrompt } = useGuestStore.getState();
  if (!isGuest) return true;
  openSignUpPrompt();
  return false;
}
