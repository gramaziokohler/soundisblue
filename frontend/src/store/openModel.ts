/** What the page has open: a project, and a model in its scene or only the sandbox room. */

import { useModelStore, type ModelStoreState } from './modelStore';
import { useUIStore } from './uiStore';

/** A project is open, so edits have somewhere to be saved. Home has none: its work is lost with the page. */
export const selectHasProject = (s: Pick<ModelStoreState, 'project'>): boolean => s.project !== null;

const selectProjectHasModel = (s: Pick<ModelStoreState, 'headRevision'>): boolean => s.headRevision !== null;

/**
 * True when the scene shows a model: the open project's, or the one of a share link, which still comes from
 * Speckle (`globalSpeckleData`, only set by the share view; step S2.8). False: the sandbox room.
 */
export function hasOpenModel(): boolean {
  return selectProjectHasModel(useModelStore.getState()) || useUIStore.getState().globalSpeckleData !== null;
}

/** Reactive `hasOpenModel`. */
export function useHasOpenModel(): boolean {
  const inProject = useModelStore(selectProjectHasModel);
  const inShare = useUIStore((s) => s.globalSpeckleData !== null);
  return inProject || inShare;
}
