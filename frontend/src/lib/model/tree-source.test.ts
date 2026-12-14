import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));

import { countTopLevelLayers, getRootNodesForModel } from '@/hooks/useSpeckleTree';
import { extractLayers } from '@/hooks/useSpeckleSurfaceMaterials';
import { testLayer, testManifest, testObject } from '@/lib/model/manifest-test-fixtures';
import { buildModelTree } from '@/lib/model/model-tree';
import { getHierarchyTree, toViewerIds } from '@/lib/model/tree-source';
import { buildEntityFromObjectId, resolveEntityByNameLayer } from '@/lib/three/speckle-entity-utils';
import { getSelectionApplicationId, getSelectionLeafIds } from '@/lib/three/speckle-selection-actions';
import { useModelStore, useSpeckleStore } from '@/store';
import type { ModelManifest } from '@/types';
import { buildAssignmentIdMaps } from '@/utils/speckle-assignment-ids';

const manifest = testManifest(
  [testObject('o1', { layer: 'walls' }), testObject('o2', { layer: 'walls' })],
  [testLayer('shell', { name: 'Shell' }), testLayer('walls', { name: 'Walls', parent: 'shell' })],
);

const open = (next: ModelManifest) =>
  useModelStore.setState({ manifest: next, tree: buildModelTree(next) });

/** What the viewer holds for a local model: every object under one bucket node, no layers. */
const flatWorldTree = {
  _root: {
    children: [{
      id: 'sib:p1:c1:r1',
      raw: { id: 'sib:p1:c1:r1', speckle_type: 'Speckle.Core.Models.Collection' },
      children: ['o1', 'o2'].map((id) => ({
        id,
        model: { id, name: id },
        raw: { id, applicationId: id, name: id, speckle_type: 'Objects.Geometry.Mesh' },
      })),
    }],
  },
};

afterEach(() => useModelStore.setState({ manifest: null, tree: null }));

describe('getHierarchyTree', () => {
  it('switches to the manifest tree while a manifest is set', () => {
    expect(getHierarchyTree(flatWorldTree)).toBe(flatWorldTree);

    open(manifest);
    const source = getHierarchyTree(flatWorldTree);
    expect(getRootNodesForModel(source).map((n) => n.id)).toEqual(['model:p1']);
    expect(getHierarchyTree(null)).toBe(source); // same tree, same identity

    open({ ...manifest, revision: 2 });
    expect(getHierarchyTree(flatWorldTree)).not.toBe(source);

    useModelStore.setState({ manifest: null, tree: null });
    expect(getHierarchyTree(flatWorldTree)).toBe(flatWorldTree);
  });
});

describe('readers on the manifest tree', () => {
  it('lists layers from depth 1 and counts nested ones', () => {
    open(manifest);
    const source = getHierarchyTree(null);
    expect(extractLayers(source).map((l) => [l.name, l.meshCount])).toEqual([['Shell', 2], ['Walls', 2]]);
    expect(countTopLevelLayers(source)).toBe(2);
  });

  it('resolves a selected layer to its objects', () => {
    open(manifest);
    expect(getSelectionLeafIds(['shell']).sort()).toEqual(['o1', 'o2']);
    expect(getSelectionLeafIds(['o2'])).toEqual(['o2']);
    useSpeckleStore.setState({ selectedObjectIds: ['o2'] });
    expect(getSelectionApplicationId()).toBe('o2');
    useSpeckleStore.setState({ selectedObjectIds: [] });
  });

  it('hands the viewer object ids only when a local model is open', () => {
    const leaves = () => ['o1', 'o2'];
    expect(toViewerIds(['walls'], leaves)).toEqual(['walls']);
    open(manifest);
    expect(toViewerIds(['walls'], leaves)).toEqual(['o1', 'o2']);
  });

  it('maps every id to itself for saved assignments', () => {
    open(manifest);
    const maps = buildAssignmentIdMaps(getHierarchyTree(null), 1);
    expect(maps.appIdToGeometryIds.get('o1')).toEqual(['o1']);
  });

  it('gives an entity the layer path of the manifest, without the model root', () => {
    open(manifest);
    expect(buildEntityFromObjectId(flatWorldTree, 'o1')?.layer).toBe('Walls::Shell'); // nearest layer first, as on the Speckle path
    expect(resolveEntityByNameLayer(flatWorldTree, 'o2', 'Walls::Shell')?.id).toBe('o2');
  });
});

describe('objects hidden by the model', () => {
  const hidden = () => useSpeckleStore.getState().userHiddenIds.slice().sort();
  const sync = (projectId: string, ids: string[]) =>
    useSpeckleStore.getState().syncDefaultHiddenIds(projectId, ids);

  afterEach(() => useSpeckleStore.getState().resetUserVisibility());

  it('keeps an object the user showed again visible across updates, and hides new ones', () => {
    sync('p1', ['o1']);
    expect(hidden()).toEqual(['o1']);

    useSpeckleStore.getState().showUserObjects(['o1']);
    sync('p1', ['o1', 'o2']); // the tree was replaced; o2 is new
    expect(hidden()).toEqual(['o2']);
  });

  it('hides again for another project', () => {
    sync('p2', ['o1']);
    useSpeckleStore.getState().showUserObjects(['o1']);
    sync('p3', ['o1']);
    expect(hidden()).toEqual(['o1']);
  });

  it('is not a user step', () => {
    useSpeckleStore.temporal.getState().clear();
    sync('p4', ['o1']);
    expect(useSpeckleStore.temporal.getState().pastStates).toHaveLength(0);
  });
});
