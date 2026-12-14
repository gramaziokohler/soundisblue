import { describe, expect, it } from 'vitest';
import { getExplorerNodeId, getGeometryLeafIdsFromNode, getRootNodesForModel } from '@/hooks/useSpeckleTree';
import { buildModelTree, type ModelTreeNode } from '@/lib/model/model-tree';
import { testLayer as layer, testManifest, testObject as object } from '@/lib/model/manifest-test-fixtures';

/** `id` for a leaf, `[id, children]` for a container; hidden nodes are marked with `!`. */
type Outline = string | [string, Outline[]];
const outline = (node: ModelTreeNode): Outline => {
  const id = `${node.visible ? '' : '!'}${node.id}`;
  return node.children.length > 0 ? [id, node.children.map(outline)] : id;
};

const SAMPLE = testManifest(
  [
    object('wall 10'),
    object('wall 2', { visible: false }),
    object('loose', { layer: 'acoustics' }),
    object('ghost', { layer: 'hidden' }),
    object('orphan', { layer: 'no-such-layer' }),
  ],
  [
    layer('walls', { parent: 'acoustics' }),
    layer('acoustics'),
    layer('hidden', { visible: false }),
    layer('empty'),
  ],
);

describe('buildModelTree', () => {
  const root = buildModelTree(SAMPLE);

  it('nests layers by parent, keeps hidden and empty ones, and hangs strays off the root', () => {
    expect(outline(root)).toEqual([
      'model:p1',
      [
        ['acoustics', [['walls', ['!wall 2', 'wall 10']], 'loose']],
        'empty',
        ['!hidden', ['ghost']],
        'orphan',
      ],
    ]);
  });

  it('does not depend on the order of the manifest', () => {
    const reversed = testManifest([...SAMPLE.objects].reverse(), [...SAMPLE.layers].reverse());
    expect(outline(buildModelTree(reversed))).toEqual(outline(root));
  });

  it('names the root after the file', () => {
    expect(root.raw.name).toBe('hall.3dm');
    const live = { ...SAMPLE, source: { ...SAMPLE.source, file_name: null } };
    expect(buildModelTree(live).raw.name).toBe('Model');
  });

  it('keeps a layer whose parent is unknown', () => {
    const tree = buildModelTree(testManifest([], [layer('a', { parent: 'gone' })]));
    expect(outline(tree)).toEqual(['model:p1', ['a']]);
  });

  it('is read by the explorer tree helpers: every object is one geometry leaf under its own id', () => {
    const roots = getRootNodesForModel([root]);
    expect(roots.map(getExplorerNodeId)).toEqual(['model:p1']);
    expect(getGeometryLeafIdsFromNode(root).sort()).toEqual(SAMPLE.objects.map((o) => o.id).sort());
    expect(getGeometryLeafIdsFromNode(root.children[0]).sort()).toEqual(['loose', 'wall 10', 'wall 2']);
    expect(getGeometryLeafIdsFromNode(root.children[1])).toEqual([]);
  });
});
