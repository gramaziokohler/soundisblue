import { beforeEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
import { testLayer, testManifest, testObject } from '@/lib/model/manifest-test-fixtures';
import { apiService } from '@/services/api';
import {
  findRevision,
  revisionImpactKey,
  revisionLabel,
  selectPendingRevision,
  selectTargetRevision,
  useModelStore,
} from '@/store';
import type { ModelRevisionImpactReport, ModelRevisionImpactRequest, ProjectInfo, ProjectRevisionInfo } from '@/types';

const project = (id: string, head: number | null): ProjectInfo => ({
  project_id: id, name: id, save_revision: 1, model_revision: head, import_units: null, import_up_axis: null,
  model_bytes: 0, created_at: '', updated_at: '',
});

/** Version numbers differ from revisions on purpose: version = revision - 1. */
const version = (revision: number): ProjectRevisionInfo => ({
  project_id: 'p1', revision, parent_revision: null, version: revision - 1, session_id: null, geometry_deleted: false,
  source_kind: 'upload', file_name: 'hall.3dm', n_objects: 1, n_triangles: 1, created_at: '',
});

const manifest = (revision: number, projectId = 'p1') => ({
  ...testManifest([testObject('o1')], [testLayer('walls')]), revision, project_id: projectId,
});

const store = () => useModelStore.getState();
const pending = () => selectPendingRevision(store());

/** Run one update the way the viewer does. */
function load(revision = pending()) {
  if (revision === null) throw new Error('no pending revision');
  expect(store().beginUpdate()).toBe(true);
  store().markApplying();
  store().commitRevision(manifest(revision));
}

const getVersions = vi.spyOn(apiService, 'getProjectVersions');

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  });
  getVersions.mockReset().mockResolvedValue([5, 4, 3].map(version));
  store().openProject(null);
  store().openProject(project('p1', 5));
});

describe('loading revisions', () => {
  it('loads the head of an opened project', () => {
    expect(store()).toMatchObject({ headRevision: 5, loadedRevision: null, viewedRevision: null, updateStatus: 'idle' });
    expect(pending()).toBe(5);

    expect(store().beginUpdate()).toBe(true);
    expect(store().updateStatus).toBe('fetching');
    expect(store().beginUpdate()).toBe(false); // one update at a time
    expect(pending()).toBeNull();
    store().markApplying();
    expect(store().updateStatus).toBe('applying');

    const warnings = [{ code: 'no_render_mesh', object_id: 'x', name: null, layer: null, source_type: 'Brep' }];
    store().commitRevision({ ...manifest(5), warnings });
    expect(store()).toMatchObject({ loadedRevision: 5, updateStatus: 'idle', warnings, banner: null });
    expect(store().tree?.children[0].children[0].id).toBe('o1');
    expect(pending()).toBeNull();
  });

  it('has nothing to load in a project without a model until its first head', () => {
    store().openProject(project('p2', null));
    expect(pending()).toBeNull();
    store().receiveHead('p2', 1);
    expect(pending()).toBe(1);
  });

  it('makes a new head the target, and ignores older, repeated and foreign ones', () => {
    load();
    store().receiveHead('p1', 6);
    expect(pending()).toBe(6);
    store().receiveHead('p1', 4);
    store().receiveHead('other', 9);
    expect(store().headRevision).toBe(6);
  });

  it('skips the heads that newer ones replaced during an update', () => {
    load();
    store().receiveHead('p1', 6);
    store().beginUpdate();
    store().receiveHead('p1', 7);
    store().receiveHead('p1', 8);
    expect(pending()).toBeNull();
    store().commitRevision(manifest(6));
    expect(store().banner).toBeNull(); // 6 is only passed through
    expect(pending()).toBe(8);
    load();
    expect(store().banner).toEqual({ kind: 'loaded', fromRevision: 5, toRevision: 8, reason: 'switch' });
  });

  it('keeps a failed head for a retry, and tries a newer one by itself', () => {
    store().beginUpdate();
    store().failUpdate(5, 'offline');
    expect(store()).toMatchObject({ updateStatus: 'error', updateError: 'offline' });
    expect(pending()).toBeNull();
    store().retryUpdate();
    expect(store().updateError).toBeNull();
    expect(pending()).toBe(5);

    store().beginUpdate();
    store().failUpdate(5, 'offline');
    store().dismissUpdateError(); // it is still to be loaded
    expect(store().updateStatus).toBe('error');
    store().receiveHead('p1', 6);
    expect(pending()).toBe(6);
  });

  it('loads the same revision again, quietly, when the viewer is rebuilt in the middle of a swap', () => {
    load();
    store().viewRevision(4);
    load();
    store().dismissBanner();
    const nonce = store().viewerReloadNonce;
    store().viewRevision(3);
    store().beginUpdate();
    store().markApplying();
    store().viewRevision(4);
    store().reloadViewer();
    expect(store().viewerReloadNonce).toBe(nonce + 1);
    expect(pending()).toBe(4);
    load();
    expect(store().banner).toBeNull();
  });

  it('ignores the manifest of a project that was closed meanwhile', () => {
    store().openProject(project('p2', 1));
    store().commitRevision(manifest(5, 'p1'));
    expect(store()).toMatchObject({ manifest: null, loadedRevision: null });
  });

  it('keeps what is loaded when the open project is read again', () => {
    load();
    store().openProject({ ...project('p1', 6), name: 'Renamed' });
    expect(store()).toMatchObject({ project: { name: 'Renamed' }, loadedRevision: 5, headRevision: 6 });
  });
});

describe('viewing an older version', () => {
  beforeEach(() => load());

  it('offers a new head instead of loading it', () => {
    store().viewRevision(4);
    expect(pending()).toBe(4);
    load();
    store().dismissBanner();

    store().receiveHead('p1', 6);
    expect(selectTargetRevision(store())).toBe(4);
    expect(pending()).toBeNull();
    expect(store().banner).toEqual({ kind: 'published', revision: 6 });
    store().receiveHead('p1', 7);
    expect(store().banner).toEqual({ kind: 'published', revision: 7 });

    store().viewRevision(7);
    expect(store()).toMatchObject({ viewedRevision: null, banner: null, offeredHead: null });
    expect(pending()).toBe(7);
  });

  it('offers the head after a "loaded" banner, never in its place', () => {
    store().viewRevision(4);
    load();
    store().receiveHead('p1', 6);
    expect(store().banner).toMatchObject({ kind: 'loaded', toRevision: 4 });
    store().dismissBanner();
    expect(store().banner).toEqual({ kind: 'published', revision: 6 });
    store().dismissBanner();
    expect(store().banner).toBeNull();
    store().viewRevision(3);
    load();
    store().dismissBanner();
    expect(store().banner).toBeNull(); // a dismissed offer does not come back
  });

  it('keeps offering a head that arrives while the older version loads', () => {
    store().viewRevision(4);
    store().beginUpdate();
    store().receiveHead('p1', 6);
    store().viewRevision(5); // changed their mind: 5 is still on screen, and no longer the head
    store().abandonUpdate();
    expect(store()).toMatchObject({ viewedRevision: 5, updateStatus: 'idle', banner: { kind: 'published', revision: 6 } });
    expect(pending()).toBeNull();
  });

  it('returns to what is on screen when it does not open', () => {
    store().viewRevision(4);
    store().beginUpdate();
    store().failUpdate(4, 'The geometry of this version was deleted.');
    expect(store()).toMatchObject({ viewedRevision: null, updateStatus: 'error' });
    expect(selectTargetRevision(store())).toBe(5);

    store().viewRevision(3);
    load();
    store().viewRevision(4);
    store().beginUpdate();
    store().failUpdate(4, 'offline');
    expect(store().viewedRevision).toBe(3);
  });

  it('opens on "Try again" after it did not open, and can be given up instead', () => {
    const failOlder = () => {
      store().viewRevision(4);
      store().beginUpdate();
      store().failUpdate(4, 'offline');
    };
    failOlder();
    expect(store().failedRevision).toBe(4);
    store().retryUpdate();
    expect(store()).toMatchObject({ updateStatus: 'idle', updateError: null, failedRevision: null });
    expect(pending()).toBe(4);

    failOlder();
    store().dismissUpdateError();
    expect(store()).toMatchObject({ updateStatus: 'idle', failedRevision: null });
    expect(pending()).toBeNull();
  });

  it('reports no error for a revision that is no longer wanted', () => {
    store().viewRevision(4);
    store().beginUpdate();
    store().viewRevision(3);
    store().failUpdate(4, 'offline');
    expect(store().updateStatus).toBe('idle');
    expect(pending()).toBe(3);
  });

  it('is over after a refresh', () => {
    store().viewRevision(4);
    store().openProject(null);
    store().openProject(project('p1', 5));
    expect(pending()).toBe(5);
  });
});

describe('"vN was loaded" banner', () => {
  it('compares with the saved scene, only the first time a revision is opened', () => {
    store().setSessionBaseRevision('p1', 4);
    load();
    expect(store().banner).toEqual({ kind: 'loaded', fromRevision: 4, toRevision: 5, reason: 'session' });

    // Refresh: the saved scene still belongs to 4, but 5 was already seen.
    store().openProject(null);
    store().openProject(project('p1', 5));
    store().setSessionBaseRevision('p1', 4);
    load();
    expect(store().banner).toBeNull();
  });

  it('stays quiet when switching back and forth between revisions already seen', () => {
    load();
    store().viewRevision(4);
    load();
    expect(store().banner).toMatchObject({ kind: 'loaded', reason: 'switch', fromRevision: 5, toRevision: 4 });
    store().viewRevision(5);
    load();
    expect(store().banner).toBeNull();
  });

  it('keeps the starting point of a banner nobody has dealt with, and moves an open review on', () => {
    load();
    store().receiveHead('p1', 6);
    load();
    store().openReview(5, 6);
    store().receiveHead('p1', 7);
    load();
    expect(store().banner).toMatchObject({ fromRevision: 5, toRevision: 7 });
    expect(store().review).toEqual({ fromRevision: 5, toRevision: 7 });
  });
});

describe('live Rhino session (in-place revisions)', () => {
  it('updates the viewer silently when a push stays in the version on screen', () => {
    load();
    store().receiveHead('p1', 6); // the session's first push opens a version: announced
    load();
    expect(store().banner).toMatchObject({ kind: 'loaded', fromRevision: 5, toRevision: 6 });
    store().dismissBanner();
    store().receiveHead('p1', 7, true);
    expect(pending()).toBe(7);
    load();
    expect(store()).toMatchObject({ loadedRevision: 7, banner: null, review: null, headInPlace: false });
    expect(store().comparisonBase).toEqual({ revision: 7, reason: 'switch' });
  });

  it('moves a banner and a review that pointed at the replaced revision on to the new one', () => {
    load();
    store().receiveHead('p1', 6);
    load();
    store().openReview(5, 6);
    store().receiveHead('p1', 7, true);
    load();
    expect(store().banner).toEqual({ kind: 'loaded', fromRevision: 5, toRevision: 7, reason: 'switch' });
    expect(store().review).toEqual({ fromRevision: 5, toRevision: 7 });
  });

  it('stays silent across a burst of in-place heads that arrive during an update', () => {
    load();
    store().receiveHead('p1', 6, true);
    expect(store().beginUpdate()).toBe(true);
    store().receiveHead('p1', 7, true);
    store().receiveHead('p1', 8, true);
    store().abandonUpdate();
    load();
    expect(store()).toMatchObject({ loadedRevision: 8, banner: null });
  });

  it('announces the head when one of the heads since the loaded revision opened a new version', () => {
    load();
    store().receiveHead('p1', 6, true);
    expect(store().beginUpdate()).toBe(true);
    store().receiveHead('p1', 7, false);
    store().receiveHead('p1', 8, true);
    store().abandonUpdate();
    load();
    expect(store().banner).toMatchObject({ kind: 'loaded', fromRevision: 5, toRevision: 8 });
  });

  it('is never silent for the first load, which compares with the saved scene', () => {
    store().setSessionBaseRevision('p1', 4);
    store().receiveHead('p1', 6, true);
    load();
    expect(store().banner).toMatchObject({ kind: 'loaded', fromRevision: 4, toRevision: 6, reason: 'session' });
  });

  it('keeps an older version on screen and offers the in-place head', () => {
    load();
    store().viewRevision(4);
    load();
    store().dismissBanner();
    store().receiveHead('p1', 6, true);
    expect(pending()).toBeNull();
    expect(store().banner).toEqual({ kind: 'published', revision: 6 });
  });

  it('keeps the live session of the open project only', () => {
    store().setPluginSession('p1', { active: true, doc_name: 'hall.3dm' });
    store().setPluginSession('p2', { active: false });
    expect(store().pluginSession).toEqual({ active: true, doc_name: 'hall.3dm' });
  });
});

describe('versions', () => {
  it('finds and labels a revision by its version number', async () => {
    await vi.waitFor(() => expect(store().versionsStatus).toBe('ready'));
    expect(findRevision(store().versions, 5)?.version).toBe(4);
    expect(revisionLabel(store().versions, 5)).toBe('v4');
    expect(revisionLabel(store().versions, 1)).toBe('an earlier version');
  });

  it('drops the late answer of an older request', async () => {
    let answerFirst: (versions: ProjectRevisionInfo[]) => void = () => {};
    getVersions.mockReturnValueOnce(new Promise((resolve) => { answerFirst = resolve; }));
    const first = store().fetchVersions();
    await store().fetchVersions();
    answerFirst([version(1)]);
    await first;
    expect(store().versions.map((v) => v.revision)).toEqual([5, 4, 3]);
  });

  it('reports a list that cannot be read', async () => {
    getVersions.mockRejectedValueOnce(new Error('offline'));
    await store().fetchVersions();
    expect(store().versionsStatus).toBe('error');
  });

  it('follows the latest after "Make this the latest", without a banner for what is on screen', async () => {
    await store().fetchVersions();
    load();
    store().viewRevision(4);
    load();
    store().dismissBanner();
    vi.spyOn(apiService, 'restoreProjectVersion').mockImplementationOnce(async () => {
      store().receiveHead('p1', 6); // the event is faster than the answer
      return version(6);
    });
    await store().restoreVersion(3);
    expect(store()).toMatchObject({ viewedRevision: null, headRevision: 6, banner: null });
    expect(pending()).toBe(6);
    load();
    expect(store().banner).toBeNull();
  });

  it('changes nothing when a restore is refused', async () => {
    load();
    store().viewRevision(4);
    vi.spyOn(apiService, 'restoreProjectVersion').mockRejectedValueOnce(new Error('busy'));
    await expect(store().restoreVersion(3)).rejects.toThrow('busy');
    expect(store().viewedRevision).toBe(4);
  });

  it('keeps the latest version when the server refuses to delete it', async () => {
    await store().fetchVersions();
    load();
    vi.spyOn(apiService, 'deleteProjectVersion').mockRejectedValueOnce(new Error('version 4 is the latest'));
    await expect(store().deleteVersion(4)).rejects.toThrow('latest');
    expect(store()).toMatchObject({ loadedRevision: 5, headRevision: 5, viewedRevision: null });
  });

  it('returns to the latest when the version on screen is deleted', async () => {
    await store().fetchVersions();
    load();
    store().viewRevision(4);
    load();
    vi.spyOn(apiService, 'deleteProjectVersion').mockResolvedValue({ freed_bytes: 12 });
    expect(await store().deleteVersion(2)).toBe(12); // revision 3
    expect(store().viewedRevision).toBe(4);
    await store().deleteVersion(3);
    expect(pending()).toBe(5);
  });
});

describe('review', () => {
  const request: ModelRevisionImpactRequest = {
    from_revision: 4, to_revision: 5, tolerance: store().tolerance,
    region: { whole_model: false, ids: ['b', 'a'], layers: [] }, points: [],
  };
  const totals = { object_count: 0, area_m2: 0, bounding_volume_m3: 0 };
  const counts = { changed: 0, added: 0, removed: 0, below_tolerance: 0 };
  const report: ModelRevisionImpactReport = {
    from_revision: 4, to_revision: 5, measured: true, tolerance: request.tolerance, counts, region_counts: counts,
    objects: [], region: { before: totals, after: totals }, placements: [],
  };

  it('fetches an impact report once, whatever the order of the region ids, and again after an error', async () => {
    const fetchReport = vi.spyOn(apiService, 'getModelRevisionImpact').mockReset()
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValue(report);
    const key = store().ensureImpact(request);
    expect(store().impacts[key].status).toBe('loading');
    await vi.waitFor(() => expect(store().impacts[key]).toMatchObject({ status: 'error', error: 'offline' }));

    store().ensureImpact(request);
    await vi.waitFor(() => expect(store().impacts[key]).toMatchObject({ status: 'ready', report }));
    const reordered = { ...request, region: { whole_model: false, ids: ['a', 'b'], layers: [] } };
    expect(revisionImpactKey(reordered)).toBe(key);
    store().ensureImpact(reordered);
    expect(fetchReport).toHaveBeenCalledTimes(2);
    expect(fetchReport).toHaveBeenCalledWith('p1', request);
  });

  it('does not put a late report into another project', async () => {
    let answer: (value: ModelRevisionImpactReport) => void = () => {};
    const late = new Promise<ModelRevisionImpactReport>((resolve) => { answer = resolve; });
    vi.spyOn(apiService, 'getModelRevisionImpact').mockReturnValueOnce(late);
    store().ensureImpact(request);
    store().openProject(project('p2', 5));
    answer(report);
    await late;
    expect(store().impacts).toEqual({});
  });

  it('keeps the review state until another project opens', () => {
    store().setLinkReconciliation({ revision: 5, followed: [], lost: [] });
    store().acknowledgeRow('row1');
    store().requestRerun(['sim1']);
    store().requestRerun(['sim2']);
    expect(store().consumeRerunQueue()).toEqual(['sim1', 'sim2']);
    expect(store().consumeRerunQueue()).toEqual([]);
    store().requestRevealSimulation('sim1');
    store().requestRevealSimulation(null);
    expect(store().revealSimulation).toEqual({ configId: null, seq: 2 });
    store().setTolerance({ angle_deg: 3 });
    store().setPluginSession('p1', { active: true, doc_name: 'hall.3dm' });
    store().openReview(4, 5);
    store().closeReview();
    expect(store()).toMatchObject({ acknowledgedRows: ['row1'], review: null, pluginSession: { active: true } });

    store().openProject(project('p2', null));
    expect(store()).toMatchObject({
      linkReconciliation: null, acknowledgedRows: [], revealSimulation: null, pluginSession: null,
      tolerance: { angle_deg: 3 }, // the user's setting, not the project's
    });
  });
});
