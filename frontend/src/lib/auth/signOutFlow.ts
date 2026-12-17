/**
 * Signing out, step by step: save what autosave still owes (within a time limit), then end our session and Clerk's,
 * and let Clerk go to the next page. A scene that could not be saved stops here so the user can decide. Pure (every
 * step is given), so it is tested.
 */

/** The open project's scene, registered by `hooks/useSceneSave.ts` while a project is open. */
export interface SceneLeave {
  /** True when the server has everything on screen. */
  flush: () => Promise<boolean>;
  /** Stop saving: the page leaves on purpose, so the browser must not ask "Leave site?". */
  release: () => void;
}

/** Clerk's sign-out, which goes to `redirectUrl` itself once it is done. */
export type ClerkSignOut = (options: { redirectUrl: string }) => Promise<void>;

export interface SignOutDeps {
  scene: SceneLeave | null;
  saveTimeoutMs: number;
  /** No renewal may bring the session back while it ends. */
  stopRenewal: () => void;
  /** `POST /api/auth/logout`. */
  endSession: () => Promise<void>;
  clerkSignOut: ClerkSignOut | null;
  /** Only when Clerk cannot go there itself. */
  navigate: (url: string) => void;
  redirectUrl: string;
}

/** `unsaved`: the scene could not be saved and nothing was ended; ask, then run again with `skipSave`. */
export type SignOutResult = 'signed-out' | 'unsaved';

/** `promise`'s value, or `fallback` when it rejects or takes longer than `ms`. */
function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

export async function runSignOut(deps: SignOutDeps, { skipSave = false } = {}): Promise<SignOutResult> {
  if (deps.scene && !skipSave) {
    const saved = await within(deps.scene.flush(), deps.saveTimeoutMs, false);
    if (!saved) return 'unsaved';
  }
  deps.scene?.release();
  deps.stopRenewal();
  await deps.endSession().catch((error: unknown) => console.warn('[account] logout failed:', error));
  if (deps.clerkSignOut) {
    try {
      await deps.clerkSignOut({ redirectUrl: deps.redirectUrl });
      return 'signed-out';
    } catch (error) {
      console.warn('[account] Clerk sign-out failed:', error);
    }
  }
  deps.navigate(deps.redirectUrl);
  return 'signed-out';
}
