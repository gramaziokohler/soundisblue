import { describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
import type { ModelRevisionImpactReport, ModelRevisionObjectImpact } from '@/types';
import type { SimulationConfig } from '@/types/acoustics';
import { assignedMaterialId, buildSimulationImpactRequest, describeObjectChange, simulationModelState } from './modelVersionImpact';

const TOLERANCE = { distance_m: 0.05, angle_deg: 1, area_ratio: 0.02 };

const card = (simulatedRevision?: number, state: SimulationConfig['state'] = 'completed') => ({
  id: 's1', type: 'pyroomacoustics', state, createdAt: 0, simulatedRevision,
  speckleAcousticSelection: { isWholeModel: false, geometryIds: ['wall'], nodeNames: ['Acoustics'] },
}) as unknown as SimulationConfig; // only what the rule reads

/** A report in which `region` counts the changes of the card's own objects. */
const ready = (region: Partial<ModelRevisionImpactReport['region_counts']>, all = region) => {
  const none = { changed: 0, added: 0, removed: 0, below_tolerance: 0 };
  const totals = { object_count: 1, area_m2: 1, bounding_volume_m3: 1 };
  const report: ModelRevisionImpactReport = {
    from_revision: 1, to_revision: 2, measured: true, tolerance: TOLERANCE, counts: { ...none, ...all },
    region_counts: { ...none, ...region }, objects: [], region: { before: totals, after: totals }, placements: [],
  };
  return { status: 'ready' as const, report };
};

describe('simulationModelState', () => {
  it('flags a card that ran on another revision when its own objects changed, came or went', () => {
    for (const change of [{ changed: 1 }, { added: 1 }, { removed: 1 }]) {
      expect(simulationModelState(card(1), 2, ready(change))).toBe('outdated');
    }
  });
  it('does not flag changes outside its region, renames, or changes below the tolerance', () => {
    expect(simulationModelState(card(1), 2, ready({}, { changed: 7 }))).toBe('unchanged');
    expect(simulationModelState(card(1), 2, ready({ below_tolerance: 3 }))).toBe('unchanged'); // what a rename is
  });
  it('has nothing to say about the revision on screen, an unfinished run, or a card without a revision', () => {
    expect(simulationModelState(card(2), 2, null)).toBe('current');
    expect(simulationModelState(card(1, 'running'), 2, null)).toBe('current');
    expect(simulationModelState(card(undefined), 2, null)).toBe('current');
    expect(simulationModelState(card(1), null, null)).toBe('current');
  });
  it('waits for the report, and says when there cannot be one', () => {
    expect(simulationModelState(card(1), 2, { status: 'loading', report: null })).toBe('checking');
    expect(simulationModelState(card(1), 2, { status: 'error', report: null })).toBe('unknown');
    expect(simulationModelState(card(-1), 2, null)).toBe('unknown'); // from a project file
  });
});

it('a card is compared from the revision it ran on, within its own region', () => {
  expect(buildSimulationImpactRequest(card(1), 2, TOLERANCE)).toEqual({
    from_revision: 1, to_revision: 2, tolerance: TOLERANCE, points: [],
    region: { whole_model: false, ids: ['wall'], layers: ['Acoustics'] },
  });
  expect(buildSimulationImpactRequest(card(2), 2, TOLERANCE)).toBeNull();
  expect(buildSimulationImpactRequest(card(-1), 2, TOLERANCE)).toBeNull();
});

it('an object that only changed its layer says where it came from', () => {
  const object: ModelRevisionObjectImpact = {
    key: 'o', name: 'O', layer: 'Acoustics', status: 'changed', in_region: true,
    change: null, previous_name: null, previous_layer: 'Hall/Furniture',
  };
  expect(describeObjectChange(object)).toBe('moved from layer Furniture');
  expect(describeObjectChange({ ...object, previous_layer: null })).toBe('changed');
});

it('an object has the material assigned under its own id', () => {
  const object: ModelRevisionObjectImpact = {
    key: 'o', name: 'O', layer: null, status: 'added', in_region: true,
    change: null, previous_name: null, previous_layer: null,
  };
  expect(assignedMaterialId(object, new Map([['o', 'concrete'], ['other', 'glass']]))).toBe('concrete');
  expect(assignedMaterialId(object, new Map([['other', 'glass']]))).toBeNull();
});
