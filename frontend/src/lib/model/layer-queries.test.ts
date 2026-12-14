import { describe, expect, it } from 'vitest';
import { getRootNodesForModel } from '@/hooks/useSpeckleTree';
import {
  findLayerByName,
  getHiddenByDefaultIds,
  getMinLayerDepth,
  getObjectLayers,
  isModelRootNode,
} from '@/lib/model/layer-queries';
import { testLayer, testManifest, testObject } from '@/lib/model/manifest-test-fixtures';
import { buildModelTree } from '@/lib/model/model-tree';
import { manifestFaceCounts } from '@/utils/face-count';

const tree = (...args: Parameters<typeof testManifest>) => buildModelTree(testManifest(...args));

describe('manifest or Speckle root', () => {
  it('starts layers at depth 1 in the manifest tree and at depth 2 in a Speckle tree', () => {
    const root = tree([testObject('o1')], [testLayer('walls')]);
    expect(isModelRootNode(root)).toBe(true);
    expect(getMinLayerDepth(getRootNodesForModel([root]))).toBe(1);
    expect(isModelRootNode({ id: 'abc123' })).toBe(false);
    expect(getMinLayerDepth([{ id: 'abc123' }])).toBe(2);
  });
});

describe('findLayerByName', () => {
  it('finds a top-level layer in any case', () => {
    const root = tree([testObject('o1', { layer: 'a' })], [testLayer('a', { name: 'ACOUSTICS' })]);
    expect(findLayerByName(root, 'Acoustics')?.id).toBe('a');
  });

  it('finds a nested layer', () => {
    const root = tree(
      [testObject('o1', { layer: 'a' })],
      [testLayer('site'), testLayer('a', { name: 'acoustics', parent: 'site' })],
    );
    expect(findLayerByName(root, 'Acoustics')?.id).toBe('a');
  });

  it('ignores an object with that name and a layer without objects', () => {
    const root = tree(
      [testObject('o1', { name: 'Acoustics' })],
      [testLayer('walls'), testLayer('a', { name: 'Acoustics' })],
    );
    expect(findLayerByName(root, 'Acoustics')).toBeNull();
  });
});

describe('getHiddenByDefaultIds', () => {
  it('takes hidden objects and everything under a hidden layer, at any depth', () => {
    const root = tree(
      [
        testObject('shown', { layer: 'walls' }),
        testObject('flagged', { layer: 'walls', visible: false }),
        testObject('inHidden', { layer: 'off' }),
        testObject('inSublayer', { layer: 'sub' }),
      ],
      [testLayer('walls'), testLayer('off', { visible: false }), testLayer('sub', { parent: 'off' })],
    );
    expect(getHiddenByDefaultIds(root).sort()).toEqual(['flagged', 'inHidden', 'inSublayer']);
  });
});

describe('manifest facts', () => {
  it('names the layer and lineage of each object', () => {
    const root = tree(
      [testObject('o1', { layer: 'b' })],
      [testLayer('a', { name: 'Acoustics' }), testLayer('b', { name: 'Walls', parent: 'a' })],
    );
    expect(getObjectLayers(root).get('o1')).toEqual({ name: 'Walls', lineage: ['Acoustics', 'Walls'] });
  });

  it('takes face counts from n_triangles', () => {
    expect(manifestFaceCounts([testObject('o1', { n_triangles: 12 }), testObject('o2', { n_triangles: 3 })]))
      .toEqual({ o1: 12, o2: 3 });
  });
});
