import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@speckle/viewer', async () => (await import('./fake-viewer')).speckleViewerStub);
vi.mock('@/lib/three/speckle-render-style', () => ({ refreshRenderStyle: vi.fn() }));

import { publishFirstRevision } from './apply-model-revision';
import { createFakeViewer } from './fake-viewer';
import { followModelRevisions } from './follow-model-revisions';
import { testLayer, testManifest, testObject } from './manifest-test-fixtures';
import { encodeBatch, encodeBlob, hashOf } from './mesh-test-encoding';
import { apiService } from '@/services/api';
import { useModelStore, useShareViewStore, useSpeckleStore } from '@/store';
import type { ModelManifest, ProjectInfo } from '@/types';
import { ApiError } from '@/utils/api-error';

const project = (id: string, head: number): ProjectInfo => ({
  project_id: id, name: id, save_revision: 1, model_revision: head, import_units: null, import_up_axis: null,
  model_bytes: 0, created_at: '', updated_at: '',
});

/** One object whose mesh is different in every revision. */
const manifest = (revision: number): ModelManifest => ({
  ...testManifest([testObject('a', { mesh: hashOf(revision) })], [testLayer('walls')]), revision,
});

const blob = encodeBlob([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
const getManifest = vi.spyOn(apiService, 'getModelManifest');
const getMeshes = vi.spyOn(apiService, 'getModelMeshes');
const store = () => useModelStore.getState();
const requested = () => getManifest.mock.calls.map(([, revision]) => revision);
const settled = (revision: number) =>
  vi.waitFor(() => expect(store()).toMatchObject({ loadedRevision: revision, updateStatus: 'idle' }));

function follow() {
  const fake = createFakeViewer();
  const onError = vi.fn();
  const onUpdated = vi.fn();
  const stop = followModelRevisions(fake.viewer, 'p1', {
    onFirstLoadProgress: () => {},
    onFirstLoad: (first) => {
      useSpeckleStore.getState().setViewer(fake.viewer);
      publishFirstRevision(first);
    },
    onError,
    onUpdated,
  });
  return { fake, onError, onUpdated, stop };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  getManifest.mockReset().mockImplementation(async (_id, revision) => manifest(revision ?? 0));
  getMeshes.mockReset().mockImplementation(async (_id, hashes) => encodeBatch(hashes.map((hash) => [hash, blob])));
  useModelStore.setState({ fetchVersions: async () => {} });
  store().openProject(null);
  store().openProject(project('p1', 1));
});

describe('followModelRevisions', () => {
  it('loads the head, then replaces it in place when a new one is announced', async () => {
    const { fake, onUpdated, stop } = follow();
    await settled(1);
    store().receiveHead('p1', 2);
    await settled(2);
    expect(fake.resources()).toEqual(['c0:r2']);
    expect(onUpdated).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ fromRevision: 1, toRevision: 2 }));
    stop();
  });

  it('runs one update at a time and skips the heads a newer one replaced meanwhile', async () => {
    const { fake, stop } = follow();
    await settled(1);
    fake.onLoad((resource) => {
      if (resource !== 'c0:r2') return;
      store().receiveHead('p1', 3);
      store().receiveHead('p1', 4);
    });
    store().receiveHead('p1', 2);
    await settled(4);
    expect(requested()).toEqual([1, 2, 4]);
    expect(fake.resources()).toEqual(['c0:r4']);
    stop();
  });

  it('drops a download that is no longer wanted before it reaches the viewer', async () => {
    const { fake, stop } = follow();
    await settled(1);
    getMeshes.mockImplementationOnce(async (_id, hashes) => {
      store().receiveHead('p1', 3);
      return encodeBatch(hashes.map((hash) => [hash, blob]));
    });
    store().receiveHead('p1', 2);
    await settled(3);
    expect(fake.calls).not.toContain('load c0:r2');
    stop();
  });

  it('reports a failed update, keeps the old revision, and follows the next head', async () => {
    const { fake, onError, stop } = follow();
    await settled(1);
    fake.failOn('c0:r2');
    store().receiveHead('p1', 2);
    await vi.waitFor(() => expect(store().updateStatus).toBe('error'));
    expect(store()).toMatchObject({ loadedRevision: 1, updateError: 'out of memory' });
    expect(fake.resources()).toEqual(['c0:r1']);
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('out of memory'));

    store().receiveHead('p1', 3);
    await settled(3);
    stop();
  });

  it('retries a first load that failed', async () => {
    getManifest.mockRejectedValueOnce(new Error('offline'));
    const { fake, onError, stop } = follow();
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    store().retryUpdate();
    await settled(1);
    expect(fake.resources()).toEqual(['c0:r1']);
    stop();
  });

  it('does not apply a new head while an older version is viewed', async () => {
    store().receiveHead('p1', 2);
    const { fake, stop } = follow();
    await settled(2);
    store().viewRevision(1);
    await settled(1);
    store().receiveHead('p1', 3);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.resources()).toEqual(['c0:r1']);
    expect(requested()).toEqual([2, 1]);

    store().viewRevision(3);
    await settled(3);
    stop();
  });

  describe('in the share view', () => {
    /** The server only serves this revision, as the public routes do. */
    let head = 1;
    beforeEach(() => {
      head = 1;
      useShareViewStore.getState().enterShareView('s1');
      getManifest.mockImplementation(async () => manifest(head));
      getMeshes.mockImplementation(async (_id, hashes) => {
        if (hashes.some((hash) => hash !== hashOf(head))) throw new ApiError('Not part of this project.', 404);
        return encodeBatch(hashes.map((hash) => [hash, blob]));
      });
      return () => useShareViewStore.setState({ isShareView: false, shareId: null });
    });

    it('loads the head of the moment, also when it is newer than the one announced', async () => {
      head = 2;
      const { fake, onError, stop } = follow();
      await settled(2);
      expect(fake.resources()).toHaveLength(1);
      expect(getManifest).toHaveBeenCalledOnce();
      expect(onError).not.toHaveBeenCalled();
      stop();
    });

    it('starts over when a new version replaces the head during the download', async () => {
      getManifest.mockImplementationOnce(async () => {
        head = 2;
        return manifest(1);
      });
      const { onError, stop } = follow();
      await settled(2);
      expect(onError).not.toHaveBeenCalled();
      stop();
    });

    it('gives up when the meshes are refused and there is no newer version', async () => {
      getMeshes.mockRejectedValue(new ApiError('Not part of this project.', 404));
      const { onError, stop } = follow();
      await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
      expect(store().updateError).toBe('Not part of this project.');
      stop();
    });
  });

  it('lets go of the store when it is stopped, also in the middle of a download', async () => {
    let finish = () => {};
    getManifest.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(manifest(1)); }));
    const first = follow();
    expect(store().updateStatus).toBe('fetching');
    first.stop();
    expect(store()).toMatchObject({ updateStatus: 'idle', loadedRevision: null });

    // React re-runs the viewer effect: the second viewer loads, the first one stays out of the way.
    const second = follow();
    await settled(1);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(first.fake.resources()).toEqual([]);
    expect(second.fake.resources()).toEqual(['c0:r1']);
    second.stop();
  });
});
