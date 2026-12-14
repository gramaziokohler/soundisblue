import { beforeEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
vi.mock('@/components/layout/sidebar/acoustics/openMaterialsExplorer', () => ({ openMaterialsExplorer: vi.fn() }));
vi.mock('@/lib/three/speckle-selection-actions', () => ({ getSelectionLeafIds: (ids: string[]) => ids }));
import { openMaterialsExplorer } from '@/components/layout/sidebar/acoustics/openMaterialsExplorer';
import { useAcousticMaterialStore, useModelStore, useSpeckleStore } from '@/store';
import { assignMaterialToObjects, focusObjectsForMaterial } from './reviewActions';

const reveal = () => useModelStore.getState().revealSimulation;

beforeEach(() => {
  vi.mocked(openMaterialsExplorer).mockClear();
  useModelStore.setState({ revealSimulation: null });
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

  it('does nothing for objects that are no longer in the model', () => {
    focusObjectsForMaterial([]);
    expect(openMaterialsExplorer).not.toHaveBeenCalled();
    const assign = vi.fn();
    useAcousticMaterialStore.setState({ assignMaterialToObjects: assign });
    assignMaterialToObjects([], 'concrete');
    expect(assign).not.toHaveBeenCalled();
    assignMaterialToObjects(['wall'], 'concrete');
    expect(assign).toHaveBeenCalledExactlyOnceWith(['wall'], 'concrete');
  });
});
