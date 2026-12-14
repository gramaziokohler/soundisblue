/**
 * Local-models viewer spike (plan step S0.2, `?spike=1`): loads a JSON fixture through
 * LocalModelLoader and swaps one bucket on a key press. Imported only in development.
 *
 * URL parameters: `fixture` = fixture name, `k` = bucket count (default: the chunking rule).
 * Generate fixtures with `node scripts/gen-model-spike-fixtures.mjs` (frontend/).
 */

import { CameraController, SelectionExtension, type Viewer } from '@speckle/viewer';
import { LocalModelLoader } from '@/lib/model/LocalModelLoader';
import { MeshCache } from '@/lib/model/mesh-cache';
import { bucketResourceId, chunkCount, groupByBucket } from '@/lib/model/chunking';
import type { ModelObject } from '@/lib/model/model-types';
import { PendingSubtrees } from '@/lib/model/pending-subtrees';
import { isTypingTarget } from '@/lib/shortcuts/keyboard-utils';
import {
  useAcousticLayerStore,
  useAcousticsSimulationStore,
  useAreaDrawingStore,
  useSpeckleStore,
  useUIStore,
} from '@/store';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
import { VIEWER_SPIKE } from '@/utils/constants';

type SpikeObject = Pick<ModelObject, 'id' | 'name' | 'mesh'>;

interface FixtureObject {
  id: string;
  name: string;
  hash: string;
  positions: number[];
  indices: number[];
}

interface Fixture {
  project_id: string;
  objects: FixtureObject[];
}

interface SwapOptions {
  /** 'move' lifts the first object of the bucket, 'none' reloads identical geometry. */
  change: 'move' | 'none';
  /** Re-apply filters, colours and selection after the swap (off: shows what a bare swap loses). */
  reapply: boolean;
  /** Keep the new copy invisible until the old one is unloaded (off: shows the overlap frames). */
  hold: boolean;
}

interface SwapTiming {
  bucket: number;
  revision: number;
  movedId: string | null;
  loadMs: number;
  unloadMs: number;
  reapplyMs: number;
}

declare global {
  interface Window {
    /** Handles for measuring the spike from the browser console. */
    __viewerSpike?: {
      viewer: Viewer;
      k: number;
      firstLoadMs: number;
      objects: SpikeObject[];
      stores: {
        speckle: typeof useSpeckleStore;
        ui: typeof useUIStore;
        engine: typeof useSpeckleEngineStore;
        areaDrawing: typeof useAreaDrawingStore;
        acousticLayer: typeof useAcousticLayerStore;
        simulations: typeof useAcousticsSimulationStore;
      };
      swapBucket: (bucket: number, options?: Partial<SwapOptions>) => Promise<SwapTiming>;
    };
  }
}

async function fetchFixture(name: string): Promise<Fixture> {
  const response = await fetch(`${VIEWER_SPIKE.FIXTURE_DIR}/${encodeURIComponent(name)}.json`);
  if (!response.ok) {
    throw new Error(`Fixture "${name}" not found: run node scripts/gen-model-spike-fixtures.mjs`);
  }
  return response.json() as Promise<Fixture>;
}

/**
 * Selection before a swap. The two can differ: clicking a listener clears the viewer's selection
 * but leaves the store's ids, so the highlight must be restored from the viewer's own list.
 */
interface SelectionSnapshot {
  viewerIds: string[];
  storeIds: string[];
}

function snapshotSelection(viewer: Viewer): SelectionSnapshot {
  return {
    viewerIds: viewer.getExtension(SelectionExtension).getSelectedNodes().map((node) => node.model.id),
    storeIds: useSpeckleStore.getState().selectedObjectIds,
  };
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

/** New render views start with default materials: put filters, colours and selection back. */
function reapplyViewerState(viewer: Viewer, selection: SelectionSnapshot): void {
  const speckle = useSpeckleStore.getState();
  const extension = viewer.getExtension(SelectionExtension);
  // Drops the hover outline, which still points at a render view of the old bucket.
  (extension as unknown as { applyHover: (renderView: null) => void }).applyHover(null);
  speckle.applyVisibility({ force: true });
  if (selection.viewerIds.length > 0) extension.selectObjects(selection.viewerIds);
  // Hiding objects clears the app's selected ids as a side effect.
  speckle.setSelectedObjectIds(selection.storeIds);
  // Last: the Sounds view repaints on this and must skip the selected objects.
  speckle.incrementWorldTreeVersion();
}

export async function startViewerSpike(viewer: Viewer): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const fixture = await fetchFixture(params.get('fixture') ?? VIEWER_SPIKE.DEFAULT_FIXTURE);
  const cache = new MeshCache();
  let triangles = 0;
  for (const { hash, positions, indices } of fixture.objects) {
    cache.set(hash, { positions: new Float64Array(positions), indices: new Uint32Array(indices) });
    triangles += indices.length / 3;
  }

  const k = Number(params.get('k')) || chunkCount(triangles, fixture.objects.length);
  const spikeObjects = fixture.objects.map(({ id, name, hash }) => ({ id, name, mesh: hash }));
  const buckets: SpikeObject[][] = groupByBucket(spikeObjects, k);
  const revisions = buckets.map(() => 1);
  const pendingSubtrees = viewer.createExtension(PendingSubtrees);
  const loadBucket = (bucket: number, revision: number, objects: SpikeObject[]) =>
    viewer.loadObject(
      new LocalModelLoader(
        viewer.getWorldTree(), bucketResourceId(fixture.project_id, bucket, revision), objects, cache,
      ),
      false,
    );

  const start = performance.now();
  for (let bucket = 0; bucket < k; bucket++) {
    if (buckets[bucket].length > 0) await loadBucket(bucket, 1, buckets[bucket]);
  }
  const firstLoadMs = performance.now() - start;
  viewer.getExtension(CameraController).setCameraView([], false);
  console.log(`[viewer-spike] ${fixture.objects.length} objects, ${triangles} triangles, K=${k}: ${firstLoadMs.toFixed(0)} ms`);

  const swapBucket = async (bucket: number, options: Partial<SwapOptions> = {}): Promise<SwapTiming> => {
    const { change = 'move', reapply = true, hold = true } = options;
    const revision = revisions[bucket] + 1;
    let objects = buckets[bucket];
    let movedId: string | null = null;
    if (change === 'move' && objects.length > 0) {
      const [first, ...rest] = objects;
      const mesh = cache.copy(first.mesh);
      if (!mesh) throw new Error(`Mesh ${first.mesh} is not cached`);
      for (let i = 2; i < mesh.positions.length; i += 3) mesh.positions[i] += VIEWER_SPIKE.MOVE_STEP_M;
      const moved = { ...first, mesh: `${first.id}:r${revision}` };
      cache.set(moved.mesh, mesh);
      objects = [moved, ...rest];
      movedId = first.id;
    }

    const selection = snapshotSelection(viewer);
    const newResource = bucketResourceId(fixture.project_id, bucket, revision);
    const t0 = performance.now();
    if (hold) pendingSubtrees.hold(newResource);
    await loadBucket(bucket, revision, objects);
    const t1 = performance.now();
    pendingSubtrees.release(newResource);
    await viewer.unloadObject(bucketResourceId(fixture.project_id, bucket, revision - 1));
    rebuildWorldBounds(viewer);
    const t2 = performance.now();
    buckets[bucket] = objects;
    revisions[bucket] = revision;
    cache.retain(buckets.flat());
    if (reapply) reapplyViewerState(viewer, selection);
    return { bucket, revision, movedId, loadMs: t1 - t0, unloadMs: t2 - t1, reapplyMs: performance.now() - t2 };
  };

  let swapping = false;
  let nextBucket = 0;
  const onKeyDown = (event: KeyboardEvent) => {
    // A disposed viewer leaves the store: its listener removes itself.
    if (useSpeckleEngineStore.getState().viewer !== viewer) {
      window.removeEventListener('keydown', onKeyDown);
      return;
    }
    if (event.key.toLowerCase() !== VIEWER_SPIKE.SWAP_KEY || event.repeat || isTypingTarget(event.target)) return;
    if (event.ctrlKey || event.metaKey || event.altKey || swapping) return;
    swapping = true;
    swapBucket(nextBucket)
      .then((timing) => console.log('[viewer-spike] swap', timing))
      .catch((error: unknown) => console.error('[viewer-spike] swap failed', error))
      .finally(() => {
        swapping = false;
        nextBucket = (nextBucket + 1) % k;
      });
  };
  window.addEventListener('keydown', onKeyDown);

  window.__viewerSpike = {
    viewer,
    k,
    firstLoadMs,
    objects: buckets.flat(),
    stores: {
      speckle: useSpeckleStore,
      ui: useUIStore,
      engine: useSpeckleEngineStore,
      areaDrawing: useAreaDrawingStore,
      acousticLayer: useAcousticLayerStore,
      simulations: useAcousticsSimulationStore,
    },
    swapBucket,
  };
}
