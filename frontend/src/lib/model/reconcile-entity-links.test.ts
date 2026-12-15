import * as THREE from 'three';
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
import { useModelStore, useSoundscapeStore } from '@/store';
import type { ProjectInfo, SoundEntity } from '@/types';
import { reconcileEntityLinks } from './reconcile-entity-links';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });

const project: ProjectInfo = {
  project_id: 'p1', name: 'Hall', save_revision: 1, model_revision: 1, import_units: null, import_up_axis: null,
  model_bytes: 0, created_at: '', updated_at: '',
};

type Places = Record<string, [number, number, number]>;
let revision = 0;

/** A version of the model on screen, its objects centred at `places`; returns the viewer's tree. */
function show(places: Places, at?: number) {
  if (at === undefined) revision += 1;
  const model = useModelStore.getState();
  model.beginUpdate();
  model.markApplying();
  model.commitRevision({
    ...testManifest(Object.keys(places).map((id) => testObject(id)), [testLayer('walls')]),
    revision: at ?? revision,
    project_id: 'p1',
  });
  const children = Object.entries(places).map(([id, center]) => {
    const aabb = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(...center), new THREE.Vector3(1, 1, 1));
    const raw = { id, name: id };
    return { raw, model: { id, name: id, raw, renderView: { aabb } } };
  });
  return { _root: { children } };
}

const linkTo = (...entities: SoundEntity[]) => useSoundscapeStore.setState({
  soundConfigs: [{ config_id: 'c1', prompt: 'Hum', display_name: 'Hum', entities }] as never,
  generatedSounds: [{ id: 's1', prompt_index: 0, entity_index: 0, position: [1, 1, 1] }] as never,
  soundscapeData: [{ id: 's1', prompt_index: 0, entity_index: 0, position: [1, 1, 1] }] as never,
});
const chair = (center?: [number, number, number]): SoundEntity =>
  ({ id: 'chair', nodeId: 'chair', index: 0, name: 'chair', ...(center && { position: center, bounds: { center } }) });
const card = () => useSoundscapeStore.getState().soundConfigs[0];
const soundPosition = () => useSoundscapeStore.getState().soundscapeData?.[0].position;
const report = () => useModelStore.getState().linkReconciliation;

beforeEach(() => {
  vi.spyOn(apiService, 'getProjectVersions').mockResolvedValue([]);
  useModelStore.getState().openProject(null);
  useModelStore.getState().openProject(project);
  revision = 0;
});

describe('reconcileEntityLinks', () => {
  it('moves the sound with its object and reports how far', () => {
    linkTo(chair([1, 1, 1]));
    reconcileEntityLinks(show({ chair: [1, 1, 4] }));
    expect(soundPosition()).toEqual([1, 1, 4]);
    expect(card().entities?.[0].position).toEqual([1, 1, 4]);
    expect(report()).toEqual({
      revision: 1, lost: [],
      followed: [{ configId: 'c1', configIndex: 0, soundName: 'Hum', objectName: 'chair', movedM: 3 }],
    });
  });

  it('releases the sound where it is when its object is gone, even if another has the same name', () => {
    linkTo(chair([1, 1, 1]));
    const tree = show({ other: [9, 9, 9] });
    tree._root.children[0].model.name = 'chair';
    reconcileEntityLinks(tree);
    expect(card().entities).toBeUndefined();
    expect(soundPosition()).toEqual([1, 1, 1]);
    expect(report()).toMatchObject({ followed: [], lost: [{ configId: 'c1', objectName: 'chair' }] });
  });

  it('keeps the link to the objects that remain', () => {
    linkTo(chair([1, 1, 1]), { id: 'table', nodeId: 'table', index: 1, name: 'table', position: [2, 2, 2] });
    reconcileEntityLinks(show({ table: [2, 2, 2] }));
    expect(card().entities?.map((e) => e.id)).toEqual(['table']);
    expect(report()?.lost).toHaveLength(1);
  });

  it('fills in the place of a link that was just loaded, without calling it a move', () => {
    linkTo(chair());
    reconcileEntityLinks(show({ chair: [5, 0, 0] }));
    expect(soundPosition()).toEqual([5, 0, 0]);
    expect(report()).toBeNull();
  });

  it('leaves a just loaded sound where it was saved on the surface of its object', () => {
    linkTo(chair());
    const sounds = useSoundscapeStore.getState().soundscapeData;
    reconcileEntityLinks(show({ chair: [1, 1.5, 1] })); // a 1 m box around it: the sound at 1, 1, 1 is on its face
    expect(useSoundscapeStore.getState().soundscapeData).toBe(sounds);
    expect(card().entities?.[0].position).toEqual([1, 1.5, 1]);
  });

  it('changes nothing for the same geometry', () => {
    linkTo(chair([1, 1, 1]));
    const before = useSoundscapeStore.getState().soundConfigs;
    reconcileEntityLinks(show({ chair: [1, 1, 1] }));
    expect(useSoundscapeStore.getState().soundConfigs).toBe(before);
    expect(report()).toBeNull();
  });

  it('changes no link while an older version is looked at, and none when the latest one is back', () => {
    show({ table: [2, 2, 2] }); // v1: no chair yet
    linkTo(chair([1, 1, 1]));
    reconcileEntityLinks(show({ chair: [1, 1, 1], table: [2, 2, 2] })); // v2, the latest: the chair is added
    const before = useSoundscapeStore.getState().soundConfigs;
    useModelStore.getState().viewRevision(1);
    reconcileEntityLinks(show({ table: [2, 2, 2] }, 1));
    expect(useSoundscapeStore.getState().soundConfigs).toBe(before);
    expect(report()).toBeNull();
    useModelStore.getState().viewRevision(2);
    reconcileEntityLinks(show({ chair: [1, 1, 1], table: [2, 2, 2] }, 2));
    expect(card().entities?.map((e) => e.id)).toEqual(['chair']);
    expect(report()).toBeNull();
  });

  it('releases nothing while no version is on screen, such as after a lost graphics context', () => {
    linkTo(chair([1, 1, 1]));
    show({ chair: [1, 1, 1] });
    useModelStore.getState().reloadViewer();
    reconcileEntityLinks({ _root: { children: [] } });
    expect(card().entities).toHaveLength(1);
  });
});
