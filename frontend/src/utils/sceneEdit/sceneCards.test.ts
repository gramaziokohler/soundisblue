import { afterEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
import { testManifest, testObject } from '@/lib/model/manifest-test-fixtures';
import { openModelBounds, useModelStore } from '@/store';
import { sceneRoomBounds } from './sceneCards';

afterEach(() => useModelStore.setState({ manifest: null }));

describe('sceneRoomBounds', () => {
  it('is the box of the open model objects when the viewer has none yet', () => {
    useModelStore.setState({
      manifest: testManifest([
        testObject('floor', { bbox: [0, 0, 0, 10, 6, 0] }),
        testObject('wall', { bbox: [0, 0, 0, 10, 0, 3] }),
      ]),
    });
    expect(openModelBounds()).toEqual({ min: [0, 0, 0], max: [10, 6, 3] });
    expect(sceneRoomBounds([])).toEqual({ min: [0, 0, 0], max: [10, 6, 3] });
  });

  it('is null with no model and no object groups', () => {
    expect(openModelBounds()).toBeNull();
    expect(sceneRoomBounds([])).toBeNull();
  });
});
