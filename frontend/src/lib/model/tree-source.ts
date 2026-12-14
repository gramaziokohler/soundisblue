/**
 * Which tree do the readers of the model hierarchy walk? The manifest tree of the open local model
 * when `modelStore.manifest` is set, otherwise the viewer's WorldTree (the Speckle path).
 *
 * The viewer tree of a local model is flat: it stays the source for rendering, bounds and picking,
 * never for layers. Every hierarchy reader takes its tree from here.
 */

import { useModelStore } from '@/store';
import type { ModelTreeNode } from '@/lib/model/model-tree';

/** The manifest tree, shaped like a WorldTree so the existing walkers read it. */
export interface ModelTreeSource {
  _root: { children: ModelTreeNode[] };
}

/** One wrapper per tree: its identity changes exactly when the tree is replaced. */
const sources = new WeakMap<ModelTreeNode, ModelTreeSource>();

function toTreeSource(root: ModelTreeNode): ModelTreeSource {
  let source = sources.get(root);
  if (!source) {
    source = { _root: { children: [root] } };
    sources.set(root, source);
  }
  return source;
}

const selectModelTree = (state: { manifest: unknown; tree: ModelTreeNode | null }) =>
  state.manifest ? state.tree : null;

/** The hierarchy to read right now. `worldTree` is what the caller would read on the Speckle path. */
export function getHierarchyTree<T>(worldTree: T): T | ModelTreeSource {
  const root = selectModelTree(useModelStore.getState());
  return root ? toTreeSource(root) : worldTree;
}

/** Reactive `getHierarchyTree`: also re-renders when an update replaces `modelStore.tree`. */
export function useHierarchyTree<T>(worldTree: T): T | ModelTreeSource {
  const root = useModelStore(selectModelTree);
  return root ? toTreeSource(root) : worldTree;
}

/**
 * The ids to hand to the viewer for explorer rows. In a local model only objects are viewer
 * nodes, so a layer or the root becomes its objects; a Speckle tree takes row ids as they are.
 */
export function toViewerIds(ids: string[], leafIdsOf: (ids: string[]) => string[]): string[] {
  return useModelStore.getState().manifest ? leafIdsOf(ids) : ids;
}
