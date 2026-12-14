/**
 * Keeps an open viewer on the revision `modelStore` wants to show: the head, or an older version the
 * user opened. Runs the store's update cycle (see `modelStore.ts`), one update at a time; heads that
 * arrive meanwhile coalesce to the newest.
 */

import type { Viewer } from '@speckle/viewer';
import {
  applyModelRevision,
  createModelView,
  loadFirstRevision,
  type AppliedRevision,
} from '@/lib/model/apply-model-revision';
import { createMeshFetcher } from '@/lib/model/mesh-fetcher';
import type { ModelManifest } from '@/lib/model/model-types';
import { phaseProgress } from '@/lib/speckle/model-load-progress';
import { apiService } from '@/services/api';
import { isShareViewActive } from '@/store/shareViewStore';
import { selectPendingRevision, selectTargetRevision, useModelStore } from '@/store';
import type { ModelLoadPhase, ModelLoadProgress } from '@/types';
import { ApiError } from '@/utils/api-error';
import { LOCAL_PROJECT } from '@/utils/constants';

interface ModelFollower {
  onFirstLoadProgress: (progress: ModelLoadProgress) => void;
  /** The first revision is in the viewer: register the viewer, then call `publishFirstRevision`. */
  onFirstLoad: (manifest: ModelManifest) => void;
  /** Text for the user. After a failed first load the viewer is empty, after a failed update unchanged. */
  onError: (message: string) => void;
  /**
   * Seam for S2.5 / S2.7: an update is on screen and committed. Link reconciliation reports and the
   * "model changed since this run" flag of simulation cards start from this diff.
   */
  onUpdated?: (applied: AppliedRevision) => void;
}

/** Load the pending revision and every later one until the returned function is called. */
export function followModelRevisions(viewer: Viewer, projectId: string, follower: ModelFollower): () => void {
  const view = createModelView(viewer, projectId);
  const abort = new AbortController();
  const fetchMeshes = createMeshFetcher(apiService.getModelMeshes, projectId, abort.signal);
  const store = useModelStore.getState;
  /** Another project can be open already while this viewer waits for its disposal. */
  const isOpen = () => !view.closed && store().project?.project_id === projectId;
  const isTarget = (revision: number) => selectTargetRevision(store()) === revision;

  /**
   * Visitors of a share link get the meshes of the head only, and hear of no new one: when some are refused,
   * the owner may have replaced the head during the download. Take the newer one; the next update loads it.
   */
  const lookForNewerSharedHead = async (error: unknown): Promise<void> => {
    if (!isShareViewActive() || !(error instanceof ApiError) || error.status !== 404) return;
    const head = await apiService.getModelManifest(projectId, undefined, abort.signal).catch(() => null);
    if (head && isOpen()) store().receiveHead(projectId, head.revision);
  };

  const update = async (revision: number): Promise<void> => {
    const isFirst = view.manifest === null;
    // Only the first load shows its progress: an update happens behind the model on screen.
    const report = (phase: ModelLoadPhase, done = 0, total = 0) => {
      if (!isFirst || !isOpen()) return;
      follower.onFirstLoadProgress(
        total > 0 ? phaseProgress(phase, done / total, { done, total }) : phaseProgress(phase),
      );
    };
    try {
      report('preparing');
      const manifest = await apiService.getModelManifest(projectId, revision, abort.signal);
      if (!isOpen()) return;
      if (!isTarget(revision)) return store().abandonUpdate();

      await view.cache.load(manifest.objects, fetchMeshes, (done, total) => {
        report('downloading', done, total);
      });
      if (!isOpen()) return;
      if (!isTarget(revision)) return store().abandonUpdate();

      store().markApplying();
      if (isFirst) {
        const loaded = await loadFirstRevision(view, manifest, (done, total) => report('converting', done, total));
        if (loaded && isOpen()) follower.onFirstLoad(manifest);
      } else {
        const applied = await applyModelRevision(view, manifest);
        if (applied && isOpen()) follower.onUpdated?.(applied);
      }
    } catch (error) {
      await lookForNewerSharedHead(error);
      if (!isOpen()) return;
      console.error(`[followModelRevisions] Revision ${revision} failed:`, error);
      const reason = error instanceof Error ? error.message : String(error);
      store().failUpdate(revision, reason);
      // No error when the target moved on meanwhile: the next update follows.
      if (store().updateStatus !== 'error') return;
      follower.onError(`${isFirst ? LOCAL_PROJECT.MODEL_LOAD_FAILED : LOCAL_PROJECT.MODEL_UPDATE_FAILED}: ${reason}`);
    }
  };

  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      while (isOpen()) {
        const revision = selectPendingRevision(store());
        if (revision === null || !store().beginUpdate()) break;
        await update(revision);
      }
    } finally {
      running = false;
    }
  };

  const unsubscribe = useModelStore.subscribe(() => void run());
  void run();

  return () => {
    view.closed = true;
    unsubscribe();
    abort.abort();
    store().detachViewer(projectId);
  };
}
