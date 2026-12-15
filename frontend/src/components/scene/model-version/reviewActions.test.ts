import { beforeEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
vi.mock('@/components/layout/sidebar/acoustics/openMaterialsExplorer', () => ({ openMaterialsExplorer: vi.fn() }));
import { openMaterialsExplorer } from '@/components/layout/sidebar/acoustics/openMaterialsExplorer';
import { useAcousticMaterialStore, useModelStore, useSpeckleStore } from '@/store';
import { assignMaterialToObjects, focusObjectsForMaterial } from './reviewActions';
import type { ModelManifest } from '@/types';

/** The version on screen holds a wall and a door. */
const loaded = { objects: [{ id: 'wall' }, { id: 'door' }] } as unknown as ModelManifest;

const reveal = () => useModelStore.getState().revealSimulation;

beforeEach(() => {
  vi.mocked(openMaterialsExplorer).mockClear();
  useModelStore.setState({ revealSimulation: null, manifest: loaded });
  useSpeckleStore.setState({ selectedObjectIds: [] });
});

describe('review actions', () => {
  it('"Assign" selects the objects and opens a simulation card when no materials can be edited yet', () => {
    useAcousticMaterialStore.setState({ isActive: false });
    focusObjectsForMaterial(['wall', 'door']);
    expect(useSpeckleStore.getState().selectedObjectIds).toEqual(['wall', 'door']);
    expect(openMaterialsExplorer).toHaveBeenCalledOnce();
    expect(reveal()).toEqual({ configId: null, seq: 1 });
  });

  it('leaves the open card alone when its materials are editable', () => {
    useAcousticMaterialStore.setState({ isActive: true });
    focusObjectsForMaterial(['wall']);
    expect(openMaterialsExplorer).toHaveBeenCalledOnce();
    expect(reveal()).toBeNull();
  });

  it('does nothing for objects that are not in the version on screen', () => {
    focusObjectsForMaterial([]);
    focusObjectsForMaterial(['added-in-a-later-version']);
    expect(openMaterialsExplorer).not.toHaveBeenCalled();
    const assign = vi.fn();
    useAcousticMaterialStore.setState({ assignMaterialToObjects: assign });
    assignMaterialToObjects([], 'concrete');
    assignMaterialToObjects(['added-in-a-later-version'], 'concrete');
    expect(assign).not.toHaveBeenCalled();
    assignMaterialToObjects(['wall', 'added-in-a-later-version'], 'concrete');
    expect(assign).toHaveBeenCalledExactlyOnceWith(['wall'], 'concrete');
  });
});
