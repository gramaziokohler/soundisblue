import { beforeEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
import { testLayer, testManifest, testObject } from '@/lib/model/manifest-test-fixtures';
import { clearScene } from '@/lib/project/scene-restore';
import { buildScenePayload, sceneFingerprint } from '@/lib/project/scene-payload';
import { createSceneSaver } from '@/lib/project/scene-saver';
import { apiService } from '@/services/api';
import { selectPendingRevision, useModelStore, useReceiversStore, useSoundscapeStore } from '@/store';
import type { ProjectInfo } from '@/types';
import type { SceneLoadResponse, SoundscapeData } from '@/types/soundscape';
import { ApiError } from '@/utils/api-error';
import { adoptHomeStage, openSavedProject } from './open-project';

const project = (changes: Partial<ProjectInfo> = {}): ProjectInfo => ({
  project_id: 'p1', name: 'Hall', save_revision: 4, model_revision: 7, import_units: null, import_up_axis: null,
  model_bytes: 0, created_at: '', updated_at: '', ...changes,
});

const savedScene = (): SoundscapeData => ({
  version: '1.0', project_id: 'p1', model_name: 'Hall', model_revision: 6, created_at: '2026-12-14T10:00:00Z',
  global_settings: { duration: 10, steps: 25, negative_prompt: '', audio_model: 'tangoflux' },
  sound_configs: [{
    index: 0, config_id: 'c1', prompt: 'Hum', display_name: 'Hum', duration: 5, steps: 25, seed_copies: 1, dbfs: 60,
    type: 'text-to-audio', entity_index: 0, entity_indices: [0], entity_node_id: 'chair', entity_node_ids: ['chair'],
  }],
  sound_events: [],
  receivers: [{ id: 'r1', name: 'Seat', position: [0, 0, 1.2] }],
} as unknown as SoundscapeData);

const loaded = (scene: SoundscapeData | null): SceneLoadResponse => ({
  soundscape_data: scene, save_revision: scene ? 4 : 0, audio_base_url: '/a', ir_base_url: '/i',
  missing_audio_filenames: [],
});

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });

const listProjects = vi.spyOn(apiService, 'listProjects');
const loadScene = vi.spyOn(apiService, 'loadScene');
const send = vi.fn(async (_projectId: string, base: number) => ({ saveRevision: base + 1, fingerprint: sceneFingerprint() }));
const newSaver = () => createSceneSaver({
  fingerprint: sceneFingerprint, send, isAutosaveOn: () => true, onState: () => {}, onError: (e) => { throw e; },
});
const bake = { current: false };
const soundPrompts = () => useSoundscapeStore.getState().soundConfigs.map((c) => c.prompt);

beforeEach(() => {
  useModelStore.getState().openProject(null);
  clearScene();
  send.mockClear();
  vi.spyOn(apiService, 'getProjectVersions').mockResolvedValue([]);
  listProjects.mockResolvedValue([project()]);
  loadScene.mockResolvedValue(loaded(savedScene()));
});

describe('openSavedProject', () => {
  it('brings back the scene, then lets the model load with the revision the scene was saved on', async () => {
    let soundsWhenOpened: string[] | null = null;
    const unsubscribe = useModelStore.subscribe((state) => {
      if (state.project) soundsWhenOpened ??= soundPrompts();
    });
    const opened = await openSavedProject('p1', newSaver(), bake);
    unsubscribe();

    expect(opened).toEqual({ project: project(), hasScene: true, missingAudio: [] });
    expect(soundsWhenOpened).toEqual(['Hum']); // the model can only load after this moment
    expect(useSoundscapeStore.getState().soundConfigs[0].entities?.[0]).toMatchObject({ nodeId: 'chair' });
    expect(useReceiversStore.getState().receivers.map((r) => r.name)).toEqual(['Seat']);
    expect(selectPendingRevision(useModelStore.getState())).toBe(7);
    expect(useModelStore.getState().comparisonBase).toEqual({ revision: 6, reason: 'session' });
  });

  it('has nothing to save after the load, and saves on top of the loaded save', async () => {
    const saver = newSaver();
    await openSavedProject('p1', saver, bake);
    expect(saver.hasUnsavedChanges()).toBe(false);
    useReceiversStore.getState().clearReceivers();
    expect(saver.hasUnsavedChanges()).toBe(true);
    await saver.flush();
    expect(send).toHaveBeenCalledExactlyOnceWith('p1', 4);
  });

  it('saves the model revision on screen once there is one', async () => {
    await openSavedProject('p1', newSaver(), bake);
    expect(buildScenePayload().soundscape_data.model_revision).toBe(6);
    const model = useModelStore.getState();
    model.beginUpdate();
    model.markApplying();
    model.commitRevision({ ...testManifest([testObject('chair')], [testLayer('walls')]), revision: 7, project_id: 'p1' });
    expect(buildScenePayload().soundscape_data.model_revision).toBe(7);
  });

  it('opens a project without a model or a scene, and leaves nothing of what was open before', async () => {
    useReceiversStore.getState().addReceiver('mono');
    listProjects.mockResolvedValue([project({ model_revision: null, save_revision: 0 })]);
    loadScene.mockResolvedValue(loaded(null));
    const opened = await openSavedProject('p1', newSaver(), bake);
    expect(opened.hasScene).toBe(false);
    expect(useReceiversStore.getState().receivers).toEqual([]);
    expect(selectPendingRevision(useModelStore.getState())).toBeNull();
  });

  it.each([
    ['the scene cannot be read', () => loadScene.mockRejectedValue(new ApiError('could not be read', 500))],
    ['the project is not the user\'s', () => listProjects.mockResolvedValue([])],
  ])('opens nothing and can save nothing when %s', async (_case, fail) => {
    fail();
    const saver = newSaver();
    await expect(openSavedProject('p1', saver, bake)).rejects.toThrow();
    expect(useModelStore.getState().project).toBeNull();
    expect(await saver.save()).toBe('skipped');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('adoptHomeStage', () => {
  it('saves the stage into the new project and changes only the address', async () => {
    const replaceState = vi.fn();
    vi.stubGlobal('window', { history: { replaceState } });
    useSoundscapeStore.setState({ soundConfigs: [{ ...useSoundscapeStore.getState().soundConfigs[0], prompt: 'Rain' }] as never });
    await adoptHomeStage(project({ save_revision: 0 }), newSaver());
    vi.stubGlobal('window', undefined);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/?project=p1');
    expect(send).toHaveBeenCalledExactlyOnceWith('p1', 0);
    expect(soundPrompts()).toEqual(['Rain']);
    expect(selectPendingRevision(useModelStore.getState())).toBe(7);
  });
});
