/**
 * Pure questions about the manifest tree (`model-tree.ts`): is a hierarchy that tree, where do its
 * layers start, which layer holds an object, and which objects start hidden.
 */

import type { ExplorerNode } from '@/hooks/useSpeckleTree';
import type { ModelTreeNode } from '@/lib/model/model-tree';
import { MODEL_TREE } from '@/utils/constants';

/** The root of a manifest tree. Its id prefix tells it apart from every node of a viewer tree. */
export function isModelRootNode(node: { id?: string } | null | undefined): boolean {
  return !!node?.id?.startsWith(MODEL_TREE.ROOT_ID_PREFIX);
}

/**
 * Depth of the first selectable layer below the root nodes: 1 in the manifest tree
 * (root → layer), 2 in a Speckle tree (root → model container → layer).
 */
export function getMinLayerDepth(rootNodes: readonly { id?: string }[]): number {
  return isModelRootNode(rootNodes[0]) ? 1 : 2;
}

const isObject = (node: ModelTreeNode) => node.raw.speckle_type === MODEL_TREE.OBJECT_TYPE;

const holdsObjects = (node: ModelTreeNode): boolean => isObject(node) || node.children.some(holdsObjects);

/** First layer, at any depth, with this name (any case) and at least one object under it. */
export function findLayerByName(root: ExplorerNode, name: string): ExplorerNode | null {
  const wanted = name.toLowerCase();
  const search = (node: ModelTreeNode): ModelTreeNode | null => {
    for (const child of node.children) {
      if (isObject(child)) continue;
      if (child.model.name?.toLowerCase() === wanted && holdsObjects(child)) return child;
      const found = search(child);
      if (found) return found;
    }
    return null;
  };
  return search(root as ModelTreeNode); // only called on a manifest tree (isModelRootNode)
}

/** Ids of the objects that start hidden: their own flag, or that of any layer above them, is off. */
export function getHiddenByDefaultIds(root: ModelTreeNode): string[] {
  const ids: string[] = [];
  const walk = (node: ModelTreeNode, hiddenAbove: boolean) => {
    const hidden = hiddenAbove || !node.visible;
    if (hidden && isObject(node)) ids.push(node.id);
    for (const child of node.children) walk(child, hidden);
  };
  walk(root, false);
  return ids;
}

export interface ObjectLayer {
  /** Name of the layer that holds the object. */
  name: string;
  /** Names of every layer above the object, outermost first. */
  lineage: string[];
}

/** Object id → its layer. Objects hanging off the root have no entry. */
export function getObjectLayers(root: ModelTreeNode): Map<string, ObjectLayer> {
  const layers = new Map<string, ObjectLayer>();
  const walk = (node: ModelTreeNode, lineage: string[]) => {
    for (const child of node.children) {
      if (!isObject(child)) walk(child, [...lineage, child.model.name ?? '']);
      else if (lineage.length > 0) layers.set(child.id, { name: lineage[lineage.length - 1], lineage });
    }
  };
  walk(root, []);
  return layers;
}
