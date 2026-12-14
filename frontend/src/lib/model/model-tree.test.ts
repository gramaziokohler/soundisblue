import { describe, expect, it } from 'vitest';
import { getExplorerNodeId, getGeometryLeafIdsFromNode, getRootNodesForModel } from '@/hooks/useSpeckleTree';
import { buildModelTree, type ModelTreeNode } from '@/lib/model/model-tree';
import type { ModelLayer, ModelManifest, ModelObject } from '@/types';

const layer = (id: string, change: Partial<ModelLayer> = {}): ModelLayer => ({
  id, name: id, path: id, parent: null, visible: true, ...change,
});

const object = (id: string, layerId: string, change: Partial<ModelObject> = {}): ModelObject => ({
  id, name: id, layer: layerId, mesh: id, n_vertices: 3, n_triangles: 1,
  bbox: [0, 0, 0, 1, 1, 0], source_type: 'Mesh', visible: true, ...change,
});

const manifest = (layers: ModelLayer[], objects: ModelObject[]): ModelManifest => ({
  format: 1, project_id: 'p1', revision: 1, parent_revision: null, created_at: '2026-12-14T00:00:00Z',
  source: { kind: 'upload', file_name: 'hall.3dm', format: '3dm', units: 'm', scale_to_m: 1, up_axis: 'z' },
  layers, objects, warnings: [], stats: { n_objects: objects.length, n_triangles: objects.length, n_skipped: 0 },
});

/** `id` for a leaf, `[id, children]` for a container; hidden nodes are marked with `!`. */
type Outline = string | [string, Outline[]];
const outline = (node: ModelTreeNode): Outline => {
  const id = `${node.visible ? '' : '!'}${node.id}`;
  return node.children.length > 0 ? [id, node.children.map(outline)] : id;
};

const SAMPLE = manifest(
  [
    layer('walls', { parent: 'acoustics' }),
    layer('acoustics'),
    layer('hidden', { visible: false }),
    layer('empty'),
  ],
  [
    object('wall 10', 'walls'),
    object('wall 2', 'walls', { visible: false }),
    object('loose', 'acoustics'),
    object('ghost', 'hidden'),
    object('orphan', 'no-such-layer'),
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
    const reversed = manifest([...SAMPLE.layers].reverse(), [...SAMPLE.objects].reverse());
    expect(outline(buildModelTree(reversed))).toEqual(outline(root));
  });

  it('names the root after the file', () => {
    expect(root.raw.name).toBe('hall.3dm');
    const live = { ...SAMPLE, source: { ...SAMPLE.source, file_name: null } };
    expect(buildModelTree(live).raw.name).toBe('Model');
  });

  it('keeps a layer whose parent is unknown', () => {
    const tree = buildModelTree(manifest([layer('a', { parent: 'gone' })], []));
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
