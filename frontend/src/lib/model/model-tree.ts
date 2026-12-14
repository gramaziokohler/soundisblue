/**
 * Manifest → explorer tree: root → layers (nested by `parent`) → objects. Each object is exactly
 * one leaf whose id is the object id, which is also its viewer node id. Layers come before
 * objects, each sorted by name then id, so the order does not depend on the import order.
 */

import type { ExplorerNode } from '@/hooks/useSpeckleTree';
import type { ModelManifest } from '@/lib/model/model-types';
import { MODEL_TREE } from '@/utils/constants';

export interface ModelTreeNode extends ExplorerNode {
  /** The manifest flag of this layer or object alone: a hidden layer hides its subtree. */
  visible: boolean;
  children: ModelTreeNode[];
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function byNameThenId(a: { id: string; name: string }, b: { id: string; name: string }): number {
  return collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function createNode(id: string, name: string, speckleType: string, visible: boolean): ModelTreeNode {
  const raw = { id, applicationId: id, name, speckle_type: speckleType };
  const children: ModelTreeNode[] = [];
  return { id, raw, visible, children, model: { id, name, raw, children } };
}

/** The root node of the model. Objects and layers that name an unknown layer hang off the root. */
export function buildModelTree(manifest: ModelManifest): ModelTreeNode {
  const root = createNode(
    `${MODEL_TREE.ROOT_ID_PREFIX}${manifest.project_id}`,
    manifest.source.file_name ?? MODEL_TREE.DEFAULT_ROOT_NAME,
    MODEL_TREE.ROOT_TYPE,
    true,
  );

  const layers = [...manifest.layers].sort(byNameThenId);
  const layerNodes = new Map(
    layers.map((layer) => [layer.id, createNode(layer.id, layer.name, MODEL_TREE.LAYER_TYPE, layer.visible)]),
  );
  const parentOf = (layerId: string | null) => (layerId ? layerNodes.get(layerId) : undefined) ?? root;

  for (const layer of layers) parentOf(layer.parent).children.push(layerNodes.get(layer.id)!);
  for (const object of [...manifest.objects].sort(byNameThenId)) {
    parentOf(object.layer).children.push(
      createNode(object.id, object.name, MODEL_TREE.OBJECT_TYPE, object.visible),
    );
  }
  return root;
}
