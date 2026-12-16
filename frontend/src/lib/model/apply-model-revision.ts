/**
 * Puts a revision of a local model into an open viewer: `loadFirstRevision` fills a new viewer,
 * `applyModelRevision` replaces only the buckets that changed (plan §2.9, viewer spike report).
 *
 * All changed buckets are loaded invisibly first and swapped together in one task, so that no frame
 * shows two revisions and a bucket that fails leaves the old revision untouched.
 *
 * The meshes must be in the cache already. The camera is never touched.
 */

import { SelectionExtension, type Viewer } from '@speckle/viewer';
import { refreshRenderStyle } from '@/lib/three/speckle-render-style';
import { LocalModelLoader, type LoadableObject } from '@/lib/model/LocalModelLoader';
import { bucketResourceId, chunkCount, groupByBucket } from '@/lib/model/chunking';
import { MeshCache } from '@/lib/model/mesh-cache';
import { bucketsToReload, diffManifests } from '@/lib/model/model-diff';
import type { ModelDiff, ModelManifest, ModelMaterial, ModelObject } from '@/lib/model/model-types';
import { PendingSubtrees } from '@/lib/model/pending-subtrees';
import { materialsById, resolveMaterial } from '@/lib/model/render-material';
import { startHiddenIds } from '@/lib/model/start-hidden';
import { setAllModelGeometryIds, setRenderMaterialObjectIds, useModelStore, useSpeckleStore } from '@/store';

/** What one viewer shows of a local model. */
export interface ModelView {
  readonly viewer: Viewer;
  readonly projectId: string;
  readonly cache: MeshCache;
  readonly pendingSubtrees: PendingSubtrees;
  /** Buckets of this viewer, fixed by the first revision it loads. */
  bucketCount: number;
  /** Bucket → id of the resource (viewer subtree) that shows it. An empty bucket has none. */
  readonly resources: Map<number, string>;
  /** The revision on screen; null until the first one is loaded. */
  manifest: ModelManifest | null;
  /** The viewer is being replaced: stop at the next await. */
  closed: boolean;
}

/** What an in-place update did. */
export interface AppliedRevision {
  fromRevision: number;
  toRevision: number;
  diff: ModelDiff;
  /** Buckets that were reloaded or emptied, in ascending order. */
  buckets: number[];
}

export function createModelView(viewer: Viewer, projectId: string): ModelView {
  return {
    viewer,
    projectId,
    cache: new MeshCache(),
    pendingSubtrees: viewer.createExtension(PendingSubtrees),
    bucketCount: 0,
    resources: new Map(),
    manifest: null,
    closed: false,
  };
}

/** Load one bucket's objects; `materials` is the table of the revision they belong to (`materialsById`). */
async function loadBucket(
  view: ModelView,
  resourceId: string,
  objects: readonly ModelObject[],
  materials: ReadonlyMap<string, ModelMaterial>,
): Promise<void> {
  const { viewer, cache } = view;
  const loadable: LoadableObject[] = objects.map((object) => ({
    id: object.id, name: object.name, mesh: object.mesh, material: resolveMaterial(object, materials),
  }));
  await viewer.loadObject(new LocalModelLoader(viewer.getWorldTree(), resourceId, loadable, cache), false);
}

/**
 * Fill the viewer with the first revision. The stores follow in `publishFirstRevision`, once the
 * viewer is registered. False when the view was closed meanwhile.
 */
export async function loadFirstRevision(
  view: ModelView,
  manifest: ModelManifest,
  onProgress: (objectsDone: number, total: number) => void,
): Promise<boolean> {
  // A retry after a failure starts with an empty viewer again.
  for (const resourceId of view.resources.values()) await view.viewer.unloadObject(resourceId);
  view.resources.clear();

  view.bucketCount = chunkCount(manifest.stats.n_triangles, manifest.stats.n_objects);
  const buckets = groupByBucket(manifest.objects, view.bucketCount);
  const materials = materialsById(manifest);
  let done = 0;
  for (const [bucket, objects] of buckets.entries()) {
    if (view.closed) return false;
    onProgress(done, manifest.objects.length);
    if (objects.length === 0) continue;
    const resourceId = bucketResourceId(view.projectId, bucket, manifest.revision);
    try {
      await loadBucket(view, resourceId, objects, materials);
    } catch (error) {
      if (!view.closed) await discardResource(view, resourceId);
      throw error;
    }
    view.resources.set(bucket, resourceId);
    done += objects.length;
  }
  if (view.closed) return false;
  view.manifest = manifest;
  return true;
}

/** Hand the viewer store the revision's object ids, and those with an imported render material. */
function publishObjectIds(manifest: ModelManifest): void {
  setAllModelGeometryIds(manifest.objects.map((object) => object.id));
  setRenderMaterialObjectIds(manifest.objects.filter((object) => object.material !== null).map((object) => object.id));
}

/**
 * Tell the stores about the first revision. Call it after `speckleStore.setViewer`, which clears the
 * visibility of the previous model, and before `incrementWorldTreeVersion`.
 */
export function publishFirstRevision(manifest: ModelManifest): void {
  useModelStore.getState().commitRevision(manifest);
  publishObjectIds(manifest);
  const speckle = useSpeckleStore.getState();
  speckle.reconcileModelObjects(new Set(), startHiddenIds(manifest, null));
  speckle.applyVisibility();
}

/**
 * Remove a resource whose load failed or is no longer wanted. The viewer keeps the batches of a load
 * that broke off halfway, so they are dropped explicitly.
 */
async function discardResource(view: ModelView, resourceId: string): Promise<void> {
  view.viewer.getRenderer().removeRenderTree(resourceId);
  await view.viewer.unloadObject(resourceId);
  view.pendingSubtrees.release(resourceId);
}

/**
 * Rebuild the viewer's world box from the live batches. Unloading a subtree looks its boxes up by
 * identity, but `batch.bounds` is a new box on every read: the viewer (2.26.9) then drops the LAST
 * box, i.e. the one of the bucket just loaded, and the world keeps the old extents.
 */
function rebuildWorldBounds(viewer: Viewer): void {
  viewer.World.resetWorld();
  for (const batch of viewer.getRenderer().batcher.getBatches()) viewer.World.expandWorld(batch.bounds);
}

/** Put filters, colours, selection and hover back: new render views start with default materials. */
function reapplyViewerState(viewer: Viewer, highlightedIds: string[]): void {
  const speckle = useSpeckleStore.getState();
  const { selectedObjectIds } = speckle;
  const selection = viewer.getExtension(SelectionExtension);
  // Drops the hover outline, which still points at a render view of the old bucket. `applyHover` is
  // private in the viewer's types; `useSpeckleViewerInit` replaces it with ours.
  (selection as unknown as { applyHover: (renderView: null) => void }).applyHover(null);
  speckle.applyVisibility({ force: true });
  if (highlightedIds.length > 0) selection.selectObjects(highlightedIds);
  // Hiding objects clears the app's selected ids as a side effect.
  speckle.setSelectedObjectIds(selectedObjectIds);
  refreshRenderStyle(viewer);
}

/** The viewer's own list: clicking a listener clears it but leaves the store's selected ids. */
function highlightedObjectIds(viewer: Viewer): string[] {
  return viewer.getExtension(SelectionExtension).getSelectedNodes().map((node) => node.model.id);
}

function finishSwap(viewer: Viewer, highlightedIds: string[]): void {
  rebuildWorldBounds(viewer);
  reapplyViewerState(viewer, highlightedIds);
}

/**
 * Replace the revision on screen by `next`. Null when the view was closed meanwhile. Throws when a
 * bucket does not load; the viewer and the stores then still show the old revision.
 */
export async function applyModelRevision(view: ModelView, next: ModelManifest): Promise<AppliedRevision | null> {
  const { viewer, pendingSubtrees, resources, manifest: current } = view;
  if (!current) throw new Error('No revision is loaded yet');

  const diff = diffManifests(current, next);
  const buckets = [...bucketsToReload(diff, view.bucketCount)].sort((a, b) => a - b);
  const contents = groupByBucket(next.objects, view.bucketCount);
  const materials = materialsById(next);

  const loaded = new Map<number, string>();
  for (const bucket of buckets) {
    if (contents[bucket].length === 0) continue;
    const resourceId = bucketResourceId(view.projectId, bucket, next.revision);
    loaded.set(bucket, resourceId);
    pendingSubtrees.hold(resourceId);
    try {
      await loadBucket(view, resourceId, contents[bucket], materials);
    } catch (error) {
      if (view.closed) return null;
      for (const unwanted of loaded.values()) await discardResource(view, unwanted);
      finishSwap(viewer, highlightedObjectIds(viewer));
      throw error;
    }
    if (view.closed) return null;
  }

  // From here to the end everything runs in one task, so nothing is drawn in between:
  // `unloadObject` does its work before it returns its promise.
  const removed = new Set(diff.removed);
  const highlighted = highlightedObjectIds(viewer).filter((id) => !removed.has(id));
  const unloads: Promise<void>[] = [];
  for (const bucket of buckets) {
    const oldResource = resources.get(bucket);
    const newResource = loaded.get(bucket);
    if (newResource) {
      pendingSubtrees.release(newResource);
      resources.set(bucket, newResource);
    } else {
      resources.delete(bucket);
    }
    if (oldResource) unloads.push(viewer.unloadObject(oldResource));
  }
  view.manifest = next;
  view.cache.retain(next.objects);

  useModelStore.getState().commitRevision(next);
  publishObjectIds(next);
  const startHidden = startHiddenIds(next, current);
  useSpeckleStore.getState().reconcileModelObjects(removed, startHidden);
  if (buckets.length > 0) finishSwap(viewer, highlighted);
  else if (startHidden.length > 0) useSpeckleStore.getState().applyVisibility();
  // Last: entity links follow their objects, and the Sounds view repaints, skipping the selection.
  useSpeckleStore.getState().incrementWorldTreeVersion();

  await Promise.all(unloads);
  return { fromRevision: current.revision, toRevision: next.revision, diff, buckets };
}
