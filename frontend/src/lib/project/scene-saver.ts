/**
 * When the open project's scene is saved: the autosave delay, one save at a time, what counts as
 * changed, and what happens when another tab saved first. What is sent is the caller's business.
 *
 * Nothing is saved before `open`, so nothing that runs while a page starts (a store filling up, a
 * restore in progress) can reach the server: `open` comes after the saved scene is in the stores.
 */

import { ApiError, SceneConflictError } from '@/utils/api-error';
import { SCENE_SAVE } from '@/utils/constants';

type SaveOutcome = 'saved' | 'conflict' | 'failed' | 'skipped';

export interface SceneSaverState {
  isSaving: boolean;
  /** Set while the user has not decided between the two versions; nothing is saved meanwhile. */
  hasConflict: boolean;
}

interface SceneSaverDeps {
  /** Fingerprint of what a save would send now: two equal ones mean there is nothing to save. */
  fingerprint: () => string;
  /**
   * Save what the stores hold, based on `baseRevision`. Resolves with the new save revision and the
   * fingerprint of what was sent (edits go on meanwhile), null when not all of it arrived. Rejects with SceneConflictError when stale.
   */
  send: (projectId: string, baseRevision: number) => Promise<{ saveRevision: number; fingerprint: string | null }>;
  isAutosaveOn: () => boolean;
  onState: (state: SceneSaverState) => void;
  onError: (error: unknown) => void;
}

interface Session {
  projectId: string;
  saveRevision: number;
  /** Null: nothing of this scene is on the server yet. */
  savedFingerprint: string | null;
  conflictRevision: number | null;
}

export interface SceneSaver {
  /**
   * Start saving into a project. The stores hold its scene as saved in `saveRevision`, or, with
   * `isSaved: false`, work that has yet to be saved there.
   */
  open: (projectId: string, saveRevision: number, options?: { isSaved: boolean }) => void;
  /** Stop saving. A save on its way ends without effect here. */
  close: () => void;
  /** Something that may be part of the scene changed: save in a moment, if autosave is on. */
  notifyChange: () => void;
  save: () => Promise<SaveOutcome>;
  /** Save now what is not saved. True when the server has everything that is on screen. */
  flush: () => Promise<boolean>;
  hasUnsavedChanges: () => boolean;
  /** The project's last save as far as this tab knows; null while none is open. */
  saveRevision: () => number | null;
  /** After a conflict: save this tab's version over the other one. */
  overwrite: () => Promise<SaveOutcome>;
}

/** The server serves one scene save of a user at a time and answers 429 to one that waited too long. */
const isBusy = (error: unknown) => error instanceof ApiError && error.status === SCENE_SAVE.BUSY_STATUS;

export function createSceneSaver(deps: SceneSaverDeps): SceneSaver {
  let session: Session | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<SaveOutcome> | null = null;
  let runningFor: Session | null = null;
  /** A save was asked for while one was running: what it sent may be outdated. */
  let runAgain = false;

  const publish = () => deps.onState({ isSaving: running !== null, hasConflict: session?.conflictRevision != null });

  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const hasUnsavedChanges = () => session !== null && deps.fingerprint() !== session.savedFingerprint;

  const saveOnce = async (current: Session): Promise<SaveOutcome> => {
    for (let attempt = 0; ; attempt++) {
      try {
        const sent = await deps.send(current.projectId, current.saveRevision);
        current.saveRevision = sent.saveRevision;
        current.savedFingerprint = sent.fingerprint;
        return 'saved';
      } catch (error) {
        if (session !== current) return 'skipped';
        if (error instanceof SceneConflictError) {
          current.conflictRevision = error.saveRevision;
          return 'conflict';
        }
        // Another save of this user (another tab) is still on the server: wait for it without a word.
        if (isBusy(error) && attempt < SCENE_SAVE.BUSY_RETRY_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, SCENE_SAVE.BUSY_RETRY_DELAY_MS));
          if (session !== current) return 'skipped';
          continue;
        }
        deps.onError(error);
        return 'failed';
      }
    }
  };

  const run = async (current: Session): Promise<SaveOutcome> => {
    let outcome: SaveOutcome;
    do {
      runAgain = false;
      outcome = await saveOnce(current);
    } while (runAgain && outcome === 'saved' && session === current && hasUnsavedChanges());
    return outcome;
  };

  const save = (): Promise<SaveOutcome> => {
    clearTimer();
    if (running) {
      // A save of the project opened before this one: take its turn after it.
      if (runningFor !== session) return running.then(save);
      runAgain = true;
      return running;
    }
    if (!session) return Promise.resolve('skipped');
    if (session.conflictRevision !== null) return Promise.resolve('conflict');
    const thisRun = run(session).finally(() => {
      running = null;
      publish();
    });
    running = thisRun;
    runningFor = session;
    publish();
    return thisRun;
  };

  return {
    open: (projectId, saveRevision, { isSaved } = { isSaved: true }) => {
      clearTimer();
      session = {
        projectId,
        saveRevision,
        savedFingerprint: isSaved ? deps.fingerprint() : null,
        conflictRevision: null,
      };
      publish();
    },

    close: () => {
      clearTimer();
      session = null;
      publish();
    },

    notifyChange: () => {
      if (!session || session.conflictRevision !== null || !deps.isAutosaveOn()) return;
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        if (hasUnsavedChanges()) void save();
      }, SCENE_SAVE.AUTOSAVE_DELAY_MS);
    },

    save,

    flush: async () => {
      clearTimer();
      if (!session) return true;
      // Twice: an edit can arrive while the first save is on its way.
      for (let attempt = 0; attempt < SCENE_SAVE.FLUSH_ATTEMPTS && hasUnsavedChanges(); attempt++) {
        if ((await save()) !== 'saved') return false;
      }
      return !hasUnsavedChanges();
    },

    hasUnsavedChanges,

    saveRevision: () => session?.saveRevision ?? null,

    overwrite: () => {
      if (session?.conflictRevision != null) {
        session.saveRevision = session.conflictRevision;
        session.conflictRevision = null;
      }
      return save();
    },
  };
}
