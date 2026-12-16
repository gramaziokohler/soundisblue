import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@speckle/viewer', async () => (await import('./fake-viewer')).speckleViewerStub);
// Pipelines need a GPU; what the update asks of them is one call.
vi.mock('@/lib/three/speckle-render-style', () => ({ refreshRenderStyle: vi.fn() }));

import { applyModelRevision, createModelView, loadFirstRevision, publishFirstRevision } from './apply-model-revision';
import { bucketOf } from './chunking';
import { createFakeViewer } from './fake-viewer';
import { testLayer, testManifest, testMaterial, testObject } from './manifest-test-fixtures';
import { startHiddenIds } from './start-hidden';
import { globalUndo, useModelStore, useSpeckleStore } from '@/store';
import type { ModelLayer, ModelManifest, ModelMaterial, ModelObject, ProjectInfo } from '@/types';

const K = 3;
/** `id(bucket, n)`: the n-th test id of a bucket. */
const id = (() => {
  const ids: string[][] = Array.from({ length: K }, () => []);
  for (let i = 0; ids.some((bucket) => bucket.length < 5); i++) ids[bucketOf(`o${i}`, K)].push(`o${i}`);
  return (bucket: number, n = 0) => ids[bucket][n];
})();

function manifest(
  revision: number,
  objects: ModelObject[],
  layers: ModelLayer[] = [testLayer('walls')],
  materials: ModelMaterial[] = [],
): ModelManifest {
  const base = testManifest(objects, layers, materials);
  // Enough triangles for K buckets.
  return { ...base, revision, stats: { ...base.stats, n_triangles: 400_000 } };
}

const project: ProjectInfo = {
  project_id: 'p1', name: 'p1', save_revision: 1, model_revision: 1, import_units: null, import_up_axis: null,
  model_bytes: 0, created_at: '', updated_at: '',
};

const speckle = () => useSpeckleStore.getState();
/** Two objects in each bucket. */
const BASE = [0, 1, 2].flatMap((bucket) => [testObject(id(bucket, 0)), testObject(id(bucket, 1))]);
const changed = (object: ModelObject) => ({ ...object, mesh: `${object.mesh}-changed` });
const replace = (change: (object: ModelObject) => ModelObject, ...ids: string[]) =>
  BASE.map((object) => (ids.includes(object.id) ? change(object) : object));

async function open(first = manifest(1, BASE)) {
  const fake = createFakeViewer();
  const view = createModelView(fake.viewer, 'p1');
  const mesh = { positions: new Float64Array(9), indices: new Uint32Array(3) };
  const update = (next: ModelManifest) => {
    for (const object of next.objects) view.cache.set(object.mesh, mesh);
    return applyModelRevision(view, next);
  };
  for (const object of first.objects) view.cache.set(object.mesh, mesh);
  await loadFirstRevision(view, first, () => {});
  speckle().setViewer(fake.viewer);
  publishFirstRevision(first);
  fake.calls.length = 0;
  return { fake, view, update };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  useModelStore.setState({ fetchVersions: async () => {} });
  useModelStore.getState().openProject(null);
  useModelStore.getState().openProject(project);
});

describe('loadFirstRevision', () => {
  it('loads one resource per bucket that holds an object, and tells the stores', async () => {
    const { fake, view } = await open(manifest(1, BASE.filter((object) => bucketOf(object.id, K) !== 1)));
    expect(view.bucketCount).toBe(K);
    expect(fake.resources()).toEqual(['c0:r1', 'c2:r1']);
    expect(useModelStore.getState().loadedRevision).toBe(1);
  });
});

describe('applyModelRevision', () => {
  it('loads every changed bucket, then unloads the old ones, then re-applies once, tree version last', async () => {
    const { fake, update } = await open();
    speckle().hideUserObjects([id(1)]);
    fake.select([id(2)]);
    fake.calls.length = 0;
    const version = speckle().worldTreeVersion;
    const unsubscribe = useSpeckleStore.subscribe((state, previous) => {
      if (state.worldTreeVersion !== previous.worldTreeVersion) fake.calls.push('tree version');
    });

    const applied = await update(manifest(2, replace(changed, id(0), id(2))));
    unsubscribe();

    expect(fake.calls).toEqual([
      'load c0:r2', 'load c2:r2',
      'unload c0:r1', 'unload c2:r1',
      'bounds', 'hover', `hide ${id(1)}`, 'colours', `select ${id(2)}`, 'tree version',
    ]);
    expect(applied).toMatchObject({ fromRevision: 1, toRevision: 2, buckets: [0, 2] });
    expect(fake.resources()).toEqual(['c0:r2', 'c1:r1', 'c2:r2']);
    expect(useModelStore.getState()).toMatchObject({ loadedRevision: 2, updateStatus: 'idle' });
    expect(speckle().worldTreeVersion).toBe(version + 1);
  });

  it('keeps the new copies invisible until the old ones are gone', async () => {
    const { fake, view, update } = await open();
    const seen: (boolean | undefined)[] = [];
    // The viewer draws a frame while the second bucket is still loading.
    fake.onLoad((resource) => {
      view.pendingSubtrees.onEarlyUpdate();
      if (resource === 'c2:r2') seen.push(fake.isVisible('c0:r2'), fake.isVisible('c0:r1'));
    });
    await update(manifest(2, replace(changed, id(0), id(2))));
    expect(seen).toEqual([false, true]);
    expect(fake.isVisible('c0:r2')).toBe(true);
  });

  it('only unloads an emptied bucket, and fills it again later', async () => {
    const { fake, update } = await open();
    await update(manifest(2, BASE.filter((object) => bucketOf(object.id, K) !== 1)));
    expect(fake.calls.filter((call) => /load/.test(call))).toEqual(['unload c1:r1']);

    fake.calls.length = 0;
    await update(manifest(3, BASE));
    expect(fake.calls.filter((call) => /load/.test(call))).toEqual(['load c1:r3']);
    expect(fake.objectIds()).toEqual(BASE.map((object) => object.id).sort());
  });

  it('does not touch the viewer when only names or layers changed', async () => {
    const { fake, update } = await open();
    const version = speckle().worldTreeVersion;
    const renamed = replace((object) => ({ ...object, name: 'new name', layer: 'roof' }), id(0));
    const applied = await update(manifest(2, renamed, [testLayer('walls'), testLayer('roof')]));
    expect(fake.calls).toEqual([]);
    expect(applied?.buckets).toEqual([]);
    expect(useModelStore.getState().loadedRevision).toBe(2);
    expect(speckle().worldTreeVersion).toBe(version + 1);
  });

  it('reloads exactly the buckets of objects whose material looks different', async () => {
    const [wood, glass] = [testMaterial('wood'), testMaterial('glass', { opacity: 0.3 })];
    const dressed = replace((object) => ({ ...object, material: 'wood' }), id(0), id(1));
    const { fake, update } = await open(manifest(1, dressed, [testLayer('walls')], [wood, glass]));

    // Bucket 0 gets a different colour, bucket 1 a new material with equal values, bucket 2 nothing.
    const next = dressed.map((object) => (object.id === id(1) ? { ...object, material: 'wood-copy' } : object));
    const materials = [{ ...wood, color: '#884422' }, { ...wood, id: 'wood-copy', name: 'Wood copy', color: '#aaccdd' }, glass];
    const applied = await update(manifest(2, next, [testLayer('walls')], materials));

    expect(applied?.diff).toMatchObject({ changed: [], restyled: [id(0)] });
    expect(applied?.buckets).toEqual([0]);
    expect(fake.calls.filter((call) => /load/.test(call))).toEqual(['load c0:r2', 'unload c0:r1']);
    expect(fake.resources()).toEqual(['c0:r2', 'c1:r1', 'c2:r1']);
  });

  it('leaves the old revision on screen when one bucket fails, and can try again', async () => {
    const { fake, update } = await open();
    fake.select([id(0)]);
    fake.failOn('c2:r2');
    const next = manifest(2, replace(changed, id(0), id(2)));
    await expect(update(next)).rejects.toThrow('out of memory');
    expect(fake.resources()).toEqual(['c0:r1', 'c1:r1', 'c2:r1']);
    expect(fake.selected()).toEqual([id(0)]);
    expect(useModelStore.getState().loadedRevision).toBe(1);

    fake.recover();
    await update(next);
    expect(fake.resources()).toEqual(['c0:r2', 'c1:r1', 'c2:r2']);
    expect(fake.isVisible('c0:r2')).toBe(true);
  });

  it('stops without touching the stores when the viewer is closed during a load', async () => {
    const { fake, view, update } = await open();
    fake.onLoad(() => { view.closed = true; });
    expect(await update(manifest(2, replace(changed, id(0))))).toBeNull();
    expect(useModelStore.getState().loadedRevision).toBe(1);
  });

  it('drops removed objects from the selection and from hide / isolate, also in the undo history', async () => {
    const { fake, update } = await open();
    const [gone, stays] = [id(0, 0), id(0, 1)];
    speckle().hideUserObjects([gone, stays]);
    speckle().hideUserObjects([id(1)]);
    fake.select([gone, id(2)]);
    speckle().setSelectedObjectIds([gone, id(2)]);

    await update(manifest(2, BASE.filter((object) => object.id !== gone)));
    expect(speckle().userHiddenIds).toEqual([stays, id(1)]);
    expect(speckle().selectedObjectIds).toEqual([id(2)]);
    expect(fake.selected()).toEqual([id(2)]);

    globalUndo();
    expect(speckle().userHiddenIds).not.toContain(gone);
  });

  it('starts new objects hidden when the file hides them, and keeps what the user showed', async () => {
    const hiddenLayer = testLayer('site', { visible: false });
    const layers = [testLayer('walls'), hiddenLayer];
    const first = [...BASE, testObject(id(0, 2), { layer: 'site' })];
    const { fake, update } = await open(manifest(1, first, layers));
    expect(fake.hidden()).toEqual([id(0, 2)]);

    speckle().showUserObjects([id(0, 2)]);
    const added = [testObject(id(1, 2), { layer: 'site' }), testObject(id(1, 3), { visible: false }), testObject(id(1, 4))];
    await update(manifest(2, [...first, ...added], layers));
    expect(speckle().userHiddenIds).toEqual([id(1, 2), id(1, 3)]);
    expect(fake.hidden()).toEqual([id(1, 2), id(1, 3)]);
  });
});

describe('startHiddenIds', () => {
  it('follows nested layers, and hides a known object again for a layer that is new', () => {
    const outer = testLayer('outer', { visible: false });
    const inner = testLayer('inner', { parent: 'outer' });
    const before = manifest(1, [testObject('a', { layer: 'walls' }), testObject('b', { layer: 'inner' })], [
      testLayer('walls'), outer, inner,
    ]);
    expect(startHiddenIds(before, null)).toEqual(['b']);

    const after = manifest(2, [testObject('a', { layer: 'new' }), testObject('b', { layer: 'inner' })], [
      ...before.layers, testLayer('new', { visible: false }),
    ]);
    expect(startHiddenIds(after, before)).toEqual(['a']);
  });

  it('hides a known object the revision newly hides, and leaves one that already was', () => {
    const layers = (wallsVisible: boolean) => [
      testLayer('walls', { visible: wallsVisible }), testLayer('open'), testLayer('off', { visible: false }),
    ];
    const before = manifest(1, [
      testObject('flag', { layer: 'open' }),
      testObject('moved', { layer: 'open' }),
      testObject('switched', { layer: 'walls' }),
      testObject('already', { layer: 'off' }),
    ], layers(true));
    const after = manifest(2, [
      testObject('flag', { layer: 'open', visible: false }),
      testObject('moved', { layer: 'off' }),
      testObject('switched', { layer: 'walls' }),
      testObject('already', { layer: 'off' }),
    ], layers(false));
    expect(startHiddenIds(after, before)).toEqual(['flag', 'moved', 'switched']);
  });
});
