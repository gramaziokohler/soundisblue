import { beforeEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
import { useAcousticLayerStore } from '@/store';
import type { SimulationConfig } from '@/types/acoustics';
import { regionForAssignments } from './cardAcousticRegion';

const ranWith = { nodeIds: ['l1'], nodeNames: ['Seats'], geometryIds: ['bench'], isWholeModel: false, autoDetected: false };
const card = (state: SimulationConfig['state']) => ({
  id: 's1', type: 'pyroomacoustics', state, createdAt: 0, speckleMaterialAssignments: { bench: 'wood' },
  speckleAcousticSelection: ranWith,
}) as unknown as SimulationConfig; // only what the rule reads

beforeEach(() => {
  useAcousticLayerStore.setState({
    selectedAcousticLayerIds: ['l2'], selectedAcousticLayerNames: ['Acoustics'], selectedAcousticGeometryIds: ['wall'],
    isWholeModel: false, autoDetected: true,
  });
});

describe('regionForAssignments', () => {
  it('keeps the region a finished card ran with when its materials come back unchanged', () => {
    expect(regionForAssignments(card('completed'), { bench: 'wood' })).toBe(ranWith);
  });
  it('takes the live region after an edit, and for a card that has not run', () => {
    for (const region of [
      regionForAssignments(card('completed'), { bench: 'steel' }),
      regionForAssignments(card('completed'), { bench: 'wood', wall: 'wood' }),
      regionForAssignments(card('before-simulation'), { bench: 'wood' }),
      regionForAssignments(undefined, {}),
    ]) expect(region).toMatchObject({ nodeNames: ['Acoustics'], geometryIds: ['wall'] });
  });
});
