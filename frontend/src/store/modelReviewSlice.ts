/**
 * Review part of `modelStore`: the banner over the viewer, the comparison of two revisions and its
 * impact reports, sounds that followed or lost their object, and the simulations queued for a re-run.
 */

import type { StateCreator } from 'zustand';
import type { ModelStoreState } from '@/store/modelStore';
import { apiService } from '@/services/api';
import type { ModelRevisionImpactReport, ModelRevisionImpactRequest, ModelVersionTolerance } from '@/types';
import { MODEL_REVISIONS_SEEN, MODEL_VERSION } from '@/utils/constants';

export interface RevisionImpactEntry {
  status: 'loading' | 'ready' | 'error';
  report: ModelRevisionImpactReport | null;
  error: string | null;
}

/** A linked sound whose object moved or disappeared when another revision loaded. */
interface RevisionLinkItem {
  configId: string;
  configIndex: number;
  soundName: string;
  objectName: string;
  /** Distance the sound followed its object (moved), absent when lost. */
  movedM?: number;
}

interface RevisionLinkReport {
  /** Revision the reconciliation ran for. */
  revision: number;
  followed: RevisionLinkItem[];
  lost: RevisionLinkItem[];
}

type ModelBanner =
  /** Another revision loaded. `session`: compared with the one the scene was last saved on; `switch`: changed since. */
  | { kind: 'loaded'; fromRevision: number; toRevision: number; reason: 'session' | 'switch' }
  /** A newer head waits while an older version is viewed: "Load vN". */
  | { kind: 'published'; revision: number };

/** What belongs to the open project; reset when another one opens. */
interface ModelReviewState {
  banner: ModelBanner | null;
  /** Newer head the banner offers while an older version is viewed; null once loaded or dismissed. */
  offeredHead: number | null;
  /** Revision the next loaded one is compared with, and where it came from. */
  comparisonBase: { revision: number; reason: 'session' | 'switch' } | null;
  /** Comparison shown in the review panel (null = closed). */
  review: { fromRevision: number; toRevision: number } | null;
  /** Impact reports keyed by `revisionImpactKey(request)`. */
  impacts: Record<string, RevisionImpactEntry>;
  linkReconciliation: RevisionLinkReport | null;
  /** Review rows the user acknowledged ("Keep free"), by row id. */
  acknowledgedRows: string[];
  /** Simulation config ids queued for a re-run. */
  rerunQueue: string[];
  /** Simulation card to expand; `seq` re-triggers. */
  revealSimulation: { configId: string | null; seq: number } | null;
}

export interface ModelReviewSlice extends ModelReviewState {
  tolerance: ModelVersionTolerance;

  /** Revision the saved scene belongs to. Call it before the model loads: afterwards it has no effect. */
  setSessionBaseRevision: (projectId: string, revision: number | null) => void;
  dismissBanner: () => void;
  openReview: (fromRevision: number, toRevision: number) => void;
  closeReview: () => void;
  setTolerance: (patch: Partial<ModelVersionTolerance>) => void;
  /** Fetch the report of `request` unless it is known or on its way; returns its key in `impacts`. */
  ensureImpact: (request: ModelRevisionImpactRequest) => string;
  setLinkReconciliation: (report: RevisionLinkReport) => void;
  acknowledgeRow: (rowId: string) => void;
  requestRerun: (configIds: string[]) => void;
  consumeRerunQueue: () => string[];
  /** Expand a simulation card (null = the most relevant one). */
  requestRevealSimulation: (configId: string | null) => void;
}

export const INITIAL_REVIEW_STATE: ModelReviewState = {
  banner: null,
  offeredHead: null,
  comparisonBase: null,
  review: null,
  impacts: {},
  linkReconciliation: null,
  acknowledgedRows: [],
  rerunQueue: [],
  revealSimulation: null,
};

/** Stable key of an impact request (revisions + tolerance + region + points) within a project. */
export function revisionImpactKey(request: ModelRevisionImpactRequest): string {
  return JSON.stringify([
    request.from_revision,
    request.to_revision,
    request.tolerance,
    request.region
      ? [request.region.whole_model, [...request.region.ids].sort(), [...request.region.layers].sort()]
      : null,
    request.points.map((point) => [point.id, point.position]),
  ]);
}

// ─── Revisions this browser already opened (per project) ──────────────────────
// Per-viewer convenience in localStorage: "vN was loaded" shows only the first time. Without
// storage (private mode, blocked) the banner simply shows again.

function readSeenRevisions(): Record<string, number[]> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(MODEL_REVISIONS_SEEN.STORAGE_KEY) ?? '{}');
    // Written only by markRevisionSeen, which checks each list again when it reads it.
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number[]>) : {};
  } catch {
    return {};
  }
}

/** Record that a revision was opened; returns true when it is the first time. */
export function markRevisionSeen(projectId: string, revision: number): boolean {
  const seen = readSeenRevisions();
  const list = Array.isArray(seen[projectId]) ? seen[projectId] : [];
  if (list.includes(revision)) return false;
  try {
    seen[projectId] = [...list, revision].slice(-MODEL_REVISIONS_SEEN.MAX_PER_PROJECT);
    localStorage.setItem(MODEL_REVISIONS_SEEN.STORAGE_KEY, JSON.stringify(seen));
  } catch {
    /* storage unavailable: treated as the first time */
  }
  return true;
}

/** Banner that offers the waiting head, if there is one. */
export function offerBanner(offeredHead: number | null): ModelBanner | null {
  return offeredHead === null ? null : { kind: 'published', revision: offeredHead };
}

/**
 * Review state after the revision the user should see has loaded. `silent`: it replaced the one on screen within the
 * same version (a live Rhino session), whose manifest is gone: no new banner, and whatever pointed at the replaced
 * revision moves on to this one.
 */
export function reviewAfterLoad(
  state: ModelStoreState,
  projectId: string,
  revision: number,
  silent = false,
): Pick<ModelReviewState, 'banner' | 'comparisonBase' | 'review'> {
  const firstTime = markRevisionSeen(projectId, revision);
  const { banner, review } = state;
  if (silent) {
    return {
      banner: banner?.kind === 'loaded' && banner.toRevision === state.loadedRevision
        ? { ...banner, toRevision: revision }
        : banner,
      comparisonBase: { revision, reason: 'switch' },
      review: review && review.toRevision === state.loadedRevision ? { ...review, toRevision: revision } : review,
    };
  }
  // Heads load by themselves: a banner nobody has dealt with keeps its starting point.
  const base =
    banner?.kind === 'loaded' ? { revision: banner.fromRevision, reason: banner.reason } : state.comparisonBase;
  return {
    banner:
      firstTime && base && base.revision !== revision
        ? { kind: 'loaded', fromRevision: base.revision, toRevision: revision, reason: base.reason }
        : offerBanner(state.offeredHead),
    comparisonBase: { revision, reason: 'switch' },
    // An open comparison with the revision that was on screen moves on to the new one.
    review: review && review.toRevision === state.loadedRevision ? { ...review, toRevision: revision } : review,
  };
}

export const createModelReviewSlice: StateCreator<
  ModelStoreState,
  [['zustand/devtools', never]],
  [],
  ModelReviewSlice
> = (set, get) => ({
  ...INITIAL_REVIEW_STATE,
  tolerance: { ...MODEL_VERSION.DEFAULT_TOLERANCE },

  setSessionBaseRevision: (projectId, revision) => {
    const { project, loadedRevision } = get();
    if (project?.project_id !== projectId || loadedRevision !== null) return;
    set(
      { comparisonBase: revision === null ? null : { revision, reason: 'session' } },
      false,
      'model/setSessionBaseRevision',
    );
  },

  dismissBanner: () =>
    set(
      // A head that arrived behind a "loaded" banner is offered next.
      (s) =>
        s.banner?.kind === 'loaded' ? { banner: offerBanner(s.offeredHead) } : { banner: null, offeredHead: null },
      false,
      'model/dismissBanner',
    ),

  openReview: (fromRevision, toRevision) => set({ review: { fromRevision, toRevision } }, false, 'model/openReview'),

  closeReview: () => set({ review: null }, false, 'model/closeReview'),

  setTolerance: (patch) => set((s) => ({ tolerance: { ...s.tolerance, ...patch } }), false, 'model/setTolerance'),

  ensureImpact: (request) => {
    const key = revisionImpactKey(request);
    const projectId = get().project?.project_id;
    const known = get().impacts[key];
    if (!projectId || (known && known.status !== 'error')) return key;
    const put = (entry: RevisionImpactEntry, action: string) => {
      // Revision numbers repeat across projects: a late report must not land in another one.
      if (get().project?.project_id !== projectId) return;
      set((s) => ({ impacts: { ...s.impacts, [key]: entry } }), false, action);
    };
    put({ status: 'loading', report: null, error: null }, 'model/impactStart');
    apiService.getModelRevisionImpact(projectId, request).then(
      (report) => put({ status: 'ready', report, error: null }, 'model/impactReady'),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : 'Could not compare the versions';
        put({ status: 'error', report: null, error: message }, 'model/impactError');
      },
    );
    return key;
  },

  setLinkReconciliation: (report) =>
    set({ linkReconciliation: report, acknowledgedRows: [] }, false, 'model/linkReconciliation'),

  acknowledgeRow: (rowId) =>
    set((s) => ({ acknowledgedRows: [...s.acknowledgedRows, rowId] }), false, 'model/acknowledgeRow'),

  requestRerun: (configIds) =>
    set((s) => ({ rerunQueue: [...s.rerunQueue, ...configIds] }), false, 'model/requestRerun'),

  consumeRerunQueue: () => {
    const queue = get().rerunQueue;
    if (queue.length > 0) set({ rerunQueue: [] }, false, 'model/consumeRerunQueue');
    return queue;
  },

  requestRevealSimulation: (configId) =>
    set(
      (s) => ({ revealSimulation: { configId, seq: (s.revealSimulation?.seq ?? 0) + 1 } }),
      false,
      'model/requestRevealSimulation',
    ),
});
