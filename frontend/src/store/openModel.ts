/** What the page has open: a project, and a model in its scene or only the sandbox room. */

import { manifestBounds, type ModelBounds } from '@/lib/model/model-bounds';
import { useModelStore, type ModelStoreState } from './modelStore';

/**
 * A project is open, so edits have somewhere to be saved. Home has none: its work is lost with the page. The share
 * view has one too, but nothing in it can be edited (`useCanEdit`).
 */
export const selectHasProject = (s: Pick<ModelStoreState, 'project'>): boolean => s.project !== null;

const selectProjectHasModel = (s: Pick<ModelStoreState, 'headRevision'>): boolean => s.headRevision !== null;

/** True when the scene shows the open project's model. False: the sandbox room. */
export function hasOpenModel(): boolean {
  return selectProjectHasModel(useModelStore.getState());
}

/** Reactive `hasOpenModel`. */
export function useHasOpenModel(): boolean {
  return useModelStore(selectProjectHasModel);
}

/** Bounds of the open model's objects (metres, Z up), the frame the scene renders. Null: no model, or none with a box. */
export function openModelBounds(): ModelBounds | null {
  return manifestBounds(useModelStore.getState().manifest);
}
