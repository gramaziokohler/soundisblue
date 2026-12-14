import { describe, expect, it } from 'vitest';
import {
  countTopLevelLayers,
  findSingleTopLevelLayer,
  getGeometryLeafIdsFromNode,
  getGeometryUnitIdsFromNode,
  getRootNodesForModel,
} from '@/hooks/useSpeckleTree';
import { testLayer, testManifest, testObject } from '@/lib/model/manifest-test-fixtures';
import { buildModelTree } from '@/lib/model/model-tree';

const mesh = (id: string) => ({ id, raw: { id, speckle_type: 'Objects.Geometry.Mesh' } });

/** A Brep whose display mesh is also a child node of the viewer tree. */
const brep = (id: string, meshId: string) => ({
  id,
  raw: { id, speckle_type: 'Objects.Geometry.Brep', displayValue: [{ id: meshId }] },
  children: [mesh(meshId)],
});

const layer = (id: string, children: unknown[]) => ({
  id,
  raw: { id, speckle_type: 'Speckle.Core.Models.Collection' },
  children,
});

describe('getGeometryUnitIdsFromNode (Speckle tree)', () => {
  it('counts a Brep and its display mesh as one object, though both are geometry ids', () => {
    const node = brep('brep1', 'mesh1');
    expect(getGeometryLeafIdsFromNode(node).sort()).toEqual(['brep1', 'mesh1']);
    expect(getGeometryUnitIdsFromNode(node)).toEqual(['brep1']);
  });

  it('counts every object under a layer once', () => {
    const node = layer('walls', [brep('b1', 'm1'), brep('b2', 'm2'), mesh('m3')]);
    expect(getGeometryUnitIdsFromNode(node).sort()).toEqual(['b1', 'b2', 'm3']);
  });

  it('keeps a hosted object (a child that is not in displayValue) as its own object', () => {
    const wall = {
      id: 'wall',
      raw: { id: 'wall', speckle_type: 'Objects.BuiltElements.Wall', displayValue: [{ id: 'wallMesh' }] },
      children: [mesh('wallMesh'), brep('window', 'windowMesh')],
    };
    expect(getGeometryUnitIdsFromNode(wall).sort()).toEqual(['wall', 'window']);
  });
});

describe('layers of a Speckle tree', () => {
  const walls = () => layer('walls', [mesh('m1')]);

  it('does not take the root or the model container for a layer', () => {
    // The walkers start at the children of what they are given.
    const tree = { children: [layer('root', [layer('container', [walls()])])] };
    expect(countTopLevelLayers(tree)).toBe(1);
    expect(findSingleTopLevelLayer(tree)?.id).toBe('walls');
    expect(countTopLevelLayers({ children: [layer('container', [walls()])] })).toBe(0);
  });
});

describe('manifest tree', () => {
  const source = (...args: Parameters<typeof testManifest>) => ({
    _root: { children: [buildModelTree(testManifest(...args))] },
  });

  it('has one leaf per object, each counted once', () => {
    const [root] = getRootNodesForModel(source([testObject('o1'), testObject('o2')], [testLayer('walls')]));
    expect(getGeometryLeafIdsFromNode(root).sort()).toEqual(['o1', 'o2']);
    expect(getGeometryUnitIdsFromNode(root).sort()).toEqual(['o1', 'o2']);
  });

  it('takes a single layer at depth 1 as the whole model', () => {
    const tree = source([testObject('o1')], [testLayer('walls'), testLayer('empty')]);
    expect(countTopLevelLayers(tree)).toBe(1);
    expect(findSingleTopLevelLayer(tree)?.id).toBe('walls');
  });

  it('counts nested layers', () => {
    const tree = source(
      [testObject('o1', { layer: 'b' })],
      [testLayer('a'), testLayer('b', { parent: 'a' })],
    );
    expect(countTopLevelLayers(tree)).toBe(2);
    expect(findSingleTopLevelLayer(tree)).toBeNull();
  });
});
