import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
import { apiService } from '@/services/api';
import { hasOpenModel, selectPendingRevision, useModelStore, useReceiversStore, useShareViewStore } from '@/store';
import type { PublicShareResponse } from '@/types/share';
import { openSharedProject } from './open-shared-project';

const response = (revision: number | null): PublicShareResponse => ({
  project: { project_id: 'p1', name: 'Hall', model_revision: revision },
  soundscape_data: {
    version: '1.0', project_id: 'p1', model_name: 'Hall', model_revision: 2, created_at: '',
    global_settings: { duration: 10, steps: 25, negative_prompt: '', audio_model: 'tangoflux' },
    sound_configs: [], sound_events: [], receivers: [{ id: 'r1', name: 'Seat', position: [0, 0, 1.2] }],
  } as unknown as PublicShareResponse['soundscape_data'],
  audio_base_url: '/a', ir_base_url: '/i',
  share_config: { sceneIds: [], simulationIds: [], listenerIds: ['r1'], links: [{ id: 'l1', listenerId: 'r1' }] },
});

const load = vi.spyOn(apiService, 'loadSharedSoundscape');
const versions = vi.spyOn(apiService, 'getProjectVersions');

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  versions.mockReset();
  useModelStore.getState().openProject(null);
  useShareViewStore.getState().enterShareView('s1');
});

afterEach(() => useShareViewStore.setState({ isShareView: false, shareId: null, links: [] }));

it('restores the scene and lets the viewer load the latest revision', async () => {
  load.mockResolvedValueOnce(response(5));
  await openSharedProject('s1', { current: false });
  expect(load).toHaveBeenCalledWith('s1');
  expect(useReceiversStore.getState().receivers.map((r) => r.id)).toEqual(['r1']);
  expect(useShareViewStore.getState().links.map((l) => l.id)).toEqual(['l1']);
  expect(useModelStore.getState().project).toMatchObject({ project_id: 'p1', name: 'Hall' });
  expect(selectPendingRevision(useModelStore.getState())).toBe(5);
  expect(hasOpenModel()).toBe(true);
  expect(versions).not.toHaveBeenCalled(); // the version list is the owner's
});

it('opens a project without a model on the sandbox room', async () => {
  load.mockResolvedValueOnce(response(null));
  await openSharedProject('s1', { current: false });
  expect(selectPendingRevision(useModelStore.getState())).toBeNull();
  expect(hasOpenModel()).toBe(false);
});

it('leaves everything closed when the link does not open', async () => {
  load.mockRejectedValueOnce(new Error('This share link does not exist or was revoked.'));
  await expect(openSharedProject('s1', { current: false })).rejects.toThrow('does not exist');
  expect(useModelStore.getState().project).toBeNull();
});
