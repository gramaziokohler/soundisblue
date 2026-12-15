/**
 * Model store: the open project's model, which revision of it is on screen, its versions, the review
 * of a change (`modelReviewSlice.ts`) and the upload of a new file (`modelUploadSlice.ts`).
 *
 * Navigation and derived state only: NOT an undoable store, and nothing here is persisted except the
 * list of revisions this browser has opened. Edits made from the review panel go through the
 * regular undoable stores.
 *
 * Loading rule: the viewer follows the head. `viewedRevision` holds an older version opened for the
 * session; while it is set, a new head is only offered in the banner. A refresh loads the head again.
 *
 * Update cycle (plan §2.9), driven by whoever owns the viewer, one update at a time:
 *   `selectPendingRevision` → `beginUpdate` → fetch → is it still `selectTargetRevision`? →
 *   `markApplying` → swap → `commitRevision`, or `failUpdate` / `abandonUpdate` → look again.
 */

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { buildModelTree, type ModelTreeNode } from '@/lib/model/model-tree';
import { apiService } from '@/services/api';
import {
  createModelReviewSlice,
  INITIAL_REVIEW_STATE,
  markRevisionSeen,
  offerBanner,
  reviewAfterLoad,
  type ModelReviewSlice,
} from '@/store/modelReviewSlice';
import { createModelUploadSlice, type ModelUploadSlice } from '@/store/modelUploadSlice';
import { isShareViewActive } from '@/store/shareViewStore';
import type { LiveSessionInfo, ModelManifest, ModelWarning, ProjectInfo, ProjectRevisionInfo } from '@/types';

/** What belongs to the open project; reset when another one opens. */
interface ModelRevisionState {
  /** As last read from the server; its `model_revision` ages, `headRevision` does not. */
  project: ProjectInfo | null;
  /** Content of the revision loaded last. */
  manifest: ModelManifest | null;
  tree: ModelTreeNode | null;
  /** What the import of that revision skipped or changed. */
  warnings: ModelWarning[];
  /** Revision on screen; null before the first load and while the viewer is rebuilt. */
  loadedRevision: number | null;
  /** Newest revision on the server; null without a model. */
  headRevision: number | null;
  /**
   * Every head since the revision on screen replaced its parent within the same version (a live Rhino session's
   * pushes): loading it updates the viewer silently, with no banner. See `receiveHead`.
   */
  headInPlace: boolean;
  /** Older revision opened for this session; null = follow the head. */
  viewedRevision: number | null;
  updateStatus: 'idle' | 'fetching' | 'applying' | 'error';
  updateError: string | null;
  /** Revision the last update failed to load; null without an error. */
  failedRevision: number | null;
  /** Kept versions, newest first. */
  versions: ProjectRevisionInfo[];
  versionsStatus: 'idle' | 'loading' | 'ready' | 'error';
  /** Live Rhino session on the open project; null = none, or not read yet. */
  pluginSession: LiveSessionInfo | null;
}

interface ModelRevisionActions {
  /** Bumped by `reloadViewer`. */
  viewerReloadNonce: number;

  /** Open a project (null = close). For the open one it only refreshes the project's data. */
  openProject: (project: ProjectInfo | null) => void;
  fetchVersions: () => Promise<void>;
  /**
   * A head announced by the server. Older and repeated ones are ignored. `inPlace`: it replaced its parent within
   * the same version (`model.revision` of a live Rhino session's push).
   */
  receiveHead: (projectId: string, revision: number, inPlace?: boolean) => void;
  /** Take a head and show it, also when an older version is viewed: for a change the user just made here. */
  followHead: (projectId: string, revision: number) => void;
  /** Show a version: an older one for this session, or the head to follow it again. */
  viewRevision: (revision: number) => void;
  /** Make an older version the latest and show it. Rejects with the reason when refused. */
  restoreVersion: (version: number) => Promise<void>;
  /** Versions were deleted on the server: leave the one on screen if it is among them, and read the list again. */
  versionsDeleted: (projectId: string, versions: readonly number[]) => void;
  /** Delete an older version; resolves with the bytes it freed, rejects when refused. */
  deleteVersion: (version: number) => Promise<number>;

  /** Start fetching the pending revision. False when an update runs already. */
  beginUpdate: () => boolean;
  /** The viewer starts to swap geometry: from here the update ends in commit or fail. */
  markApplying: () => void;
  /** The viewer shows this revision. */
  commitRevision: (manifest: ModelManifest) => void;
  /**
   * The update to `revision` failed. An older version that did not open is given up; the head waits
   * for `retryUpdate` or the next head. No error when the target has moved on meanwhile.
   */
  failUpdate: (revision: number, message: string) => void;
  /** Drop a fetch whose revision is no longer the target. */
  abandonUpdate: () => void;
  /** Load the revision that failed again, also an older version that was given up. */
  retryUpdate: () => void;
  /** Forget the error of an older version that did not open. A failed latest one stays: it is still to be loaded. */
  dismissUpdateError: () => void;
  /** The viewer is rebuilt from scratch (WebGL crash recovery): the target revision is pending again. */
  reloadViewer: () => void;
  /** The viewer that showed this project is gone: nothing is on screen, whatever it was doing. */
  detachViewer: (projectId: string) => void;
  setPluginSession: (projectId: string, session: LiveSessionInfo | null) => void;
}

export type ModelStoreState = ModelRevisionState & ModelRevisionActions & ModelReviewSlice & ModelUploadSlice;

const INITIAL_REVISION_STATE: ModelRevisionState = {
  project: null,
  manifest: null,
  tree: null,
  warnings: [],
  loadedRevision: null,
  headRevision: null,
  headInPlace: false,
  viewedRevision: null,
  updateStatus: 'idle',
  updateError: null,
  failedRevision: null,
  versions: [],
  versionsStatus: 'idle',
  pluginSession: null,
};

const NO_ERROR = { updateError: null, failedRevision: null };

/** Forgets a failed update, leaves a running one alone. */
function withoutError(
  state: ModelRevisionState,
): Pick<ModelRevisionState, 'updateStatus' | 'updateError' | 'failedRevision'> {
  return { updateStatus: state.updateStatus === 'error' ? 'idle' : state.updateStatus, ...NO_ERROR };
}

/** Number of the latest version-list request: the late answer of an older one is dropped. */
let versionsRequest = 0;

export const useModelStore = create<ModelStoreState>()(
  devtools(
    (set, get, api) => ({
      ...createModelReviewSlice(set, get, api),
      ...createModelUploadSlice(set, get, api),
      ...INITIAL_REVISION_STATE,
      viewerReloadNonce: 0,

      openProject: (project) => {
        if (project && project.project_id === get().project?.project_id) {
          set({ project }, false, 'model/refreshProject');
          if (project.model_revision !== null) get().receiveHead(project.project_id, project.model_revision);
          return;
        }
        set(
          {
            ...INITIAL_REVISION_STATE,
            ...INITIAL_REVIEW_STATE,
            project,
            headRevision: project?.model_revision ?? null,
          },
          false,
          'model/openProject',
        );
        void get().fetchVersions();
      },

      fetchVersions: async () => {
        const projectId = get().project?.project_id;
        if (!projectId || isShareViewActive()) return; // the versions are the owner's
        const request = ++versionsRequest;
        const isCurrent = () => request === versionsRequest && get().project?.project_id === projectId;
        set({ versionsStatus: 'loading' }, false, 'model/fetchVersions');
        try {
          const versions = await apiService.getProjectVersions(projectId);
          if (isCurrent()) set({ versions, versionsStatus: 'ready' }, false, 'model/versionsLoaded');
        } catch {
          if (isCurrent()) set({ versionsStatus: 'error' }, false, 'model/versionsError');
        }
      },

      receiveHead: (projectId, revision, inPlace = false) => {
        const s = get();
        if (s.project?.project_id !== projectId || revision <= (s.headRevision ?? 0)) return;
        const headInPlace = isStillInPlace(s, inPlace);
        set(
          s.viewedRevision === null
            ? { headRevision: revision, headInPlace, ...withoutError(s) }
            : {
                headRevision: revision,
                headInPlace,
                offeredHead: revision,
                // Never replace a "loaded" banner the user has not dealt with.
                banner: s.banner?.kind === 'loaded' ? s.banner : offerBanner(revision),
              },
          false,
          'model/receiveHead',
        );
        void get().fetchVersions();
      },

      followHead: (projectId, revision) => {
        const s = get();
        if (s.project?.project_id !== projectId) return;
        set(
          {
            viewedRevision: null,
            offeredHead: null,
            banner: s.banner?.kind === 'published' ? null : s.banner,
            ...withoutError(s),
          },
          false,
          'model/followHead',
        );
        get().receiveHead(projectId, revision);
      },

      viewRevision: (revision) => {
        const s = get();
        if (s.headRevision === null) return;
        const viewedRevision = revision >= s.headRevision ? null : revision;
        if (viewedRevision === s.viewedRevision && s.updateStatus !== 'error') return;
        set(
          {
            viewedRevision,
            offeredHead: viewedRevision === null ? null : s.offeredHead,
            // Nothing will load when that version is still on screen, so the newer head is offered here.
            banner: viewedRevision !== null && viewedRevision === s.loadedRevision ? offerBanner(s.offeredHead) : null,
            review: null,
            ...withoutError(s),
          },
          false,
          'model/viewRevision',
        );
      },

      restoreVersion: async (version) => {
        const projectId = get().project?.project_id;
        if (!projectId) return;
        const restored = await apiService.restoreProjectVersion(projectId, version);
        // Restoring what is on screen changes nothing there: no "vN was loaded" banner.
        const { versions, loadedRevision } = get();
        if (findRevision(versions, loadedRevision)?.version === version) {
          markRevisionSeen(projectId, restored.revision);
        }
        get().followHead(projectId, restored.revision);
      },

      deleteVersion: async (version) => {
        const projectId = get().project?.project_id;
        if (!projectId) return 0;
        const { freed_bytes } = await apiService.deleteProjectVersion(projectId, version);
        get().versionsDeleted(projectId, [version]);
        return freed_bytes;
      },

      versionsDeleted: (projectId, deleted) => {
        const { project, versions, viewedRevision, headRevision } = get();
        if (project?.project_id !== projectId) return;
        const viewed = findRevision(versions, viewedRevision);
        if (headRevision !== null && viewed && deleted.includes(viewed.version)) get().viewRevision(headRevision);
        void get().fetchVersions();
      },

      beginUpdate: () => {
        const { updateStatus } = get();
        if (updateStatus === 'fetching' || updateStatus === 'applying') return false;
        set({ updateStatus: 'fetching', ...NO_ERROR }, false, 'model/beginUpdate');
        return true;
      },

      markApplying: () => set({ updateStatus: 'applying' }, false, 'model/markApplying'),

      commitRevision: (manifest) => {
        const s = get();
        const { project_id: projectId, revision } = manifest;
        if (s.project?.project_id !== projectId) return;
        const headRevision = Math.max(s.headRevision ?? 0, revision);
        // When the target has moved on, the next update follows at once and only that one is introduced.
        const isTarget = revision === (s.viewedRevision ?? headRevision);
        const silent = isTarget && s.viewedRevision === null && s.headInPlace && revision === s.headRevision;
        set(
          {
            manifest,
            tree: buildModelTree(manifest),
            warnings: manifest.warnings,
            loadedRevision: revision,
            headRevision,
            updateStatus: 'idle',
            ...NO_ERROR,
            headInPlace: false,
            ...(isTarget ? reviewAfterLoad(s, projectId, revision, silent) : {}),
          },
          false,
          'model/commitRevision',
        );
        if (!findRevision(s.versions, revision)) void get().fetchVersions();
      },

      failUpdate: (revision, message) => {
        const s = get();
        if (revision !== selectTargetRevision(s)) {
          set({ updateStatus: 'idle' }, false, 'model/failOutdatedUpdate');
          return;
        }
        // An older version that did not open: back to what is on screen.
        const viewedRevision =
          s.viewedRevision === null || s.loadedRevision === s.headRevision ? null : s.loadedRevision;
        set(
          {
            updateStatus: 'error',
            updateError: message,
            failedRevision: revision,
            viewedRevision,
            banner: s.banner ?? offerBanner(viewedRevision === null ? null : s.offeredHead),
          },
          false,
          'model/failUpdate',
        );
      },

      abandonUpdate: () => {
        if (get().updateStatus === 'fetching') set({ updateStatus: 'idle' }, false, 'model/abandonUpdate');
      },

      retryUpdate: () => {
        const s = get();
        if (s.failedRevision !== null && s.failedRevision !== selectTargetRevision(s)) s.viewRevision(s.failedRevision);
        else set(withoutError(s), false, 'model/retryUpdate');
      },

      dismissUpdateError: () => {
        const s = get();
        if (selectTargetRevision(s) === s.loadedRevision) set(withoutError(s), false, 'model/dismissUpdateError');
      },

      reloadViewer: () =>
        set(
          (s) => ({
            viewerReloadNonce: s.viewerReloadNonce + 1,
            loadedRevision: null,
            updateStatus: 'idle',
            ...NO_ERROR,
          }),
          false,
          'model/reloadViewer',
        ),

      detachViewer: (projectId) => {
        if (get().project?.project_id !== projectId) return;
        set({ loadedRevision: null, updateStatus: 'idle', ...NO_ERROR }, false, 'model/detachViewer');
      },

      setPluginSession: (projectId, pluginSession) => {
        if (get().project?.project_id === projectId) set({ pluginSession }, false, 'model/setPluginSession');
      },
    }),
    { name: 'modelStore' },
  ),
);

// ─── Selectors / helpers ───────────────────────────────────────────────────────

/**
 * Whether every head up to a new one stays in the version on screen: the new one is in place, and so was each head
 * that arrived since the loaded revision. Before the first load nothing is on screen, so nothing is silent.
 */
function isStillInPlace(
  state: Pick<ModelStoreState, 'loadedRevision' | 'headRevision' | 'headInPlace'>,
  inPlace: boolean,
): boolean {
  if (!inPlace || state.loadedRevision === null) return false;
  return state.headRevision === state.loadedRevision || state.headInPlace;
}

/** Revision the viewer should show: the older one the user opened, else the head. */
export function selectTargetRevision(
  state: Pick<ModelStoreState, 'viewedRevision' | 'headRevision'>,
): number | null {
  return state.viewedRevision ?? state.headRevision;
}

/**
 * Revision the scene stands for: the older one the user opened, else the one the viewer holds. Null while the viewer
 * does not hold the opened one yet: the object ids in the stores are then still those of another revision.
 */
export function selectRevisionOnScreen(
  state: Pick<ModelStoreState, 'viewedRevision' | 'loadedRevision'>,
): number | null {
  const revision = state.viewedRevision ?? state.loadedRevision;
  return revision === state.loadedRevision ? revision : null;
}

/** Revision to load now, or null: nothing to do, an update is running, or the last one failed. */
export function selectPendingRevision(
  state: Pick<ModelStoreState, 'viewedRevision' | 'headRevision' | 'loadedRevision' | 'updateStatus'>,
): number | null {
  const target = selectTargetRevision(state);
  return state.updateStatus === 'idle' && target !== state.loadedRevision ? target : null;
}

/** Version entry of a revision (null when it is not kept). */
export function findRevision(versions: ProjectRevisionInfo[], revision: number | null): ProjectRevisionInfo | null {
  return versions.find((v) => v.revision === revision) ?? null;
}

/** "v12", or a neutral label when the version is not in the history. */
export function revisionLabel(versions: ProjectRevisionInfo[], revision: number | null): string {
  const entry = findRevision(versions, revision);
  return entry ? `v${entry.version}` : 'an earlier version';
}
