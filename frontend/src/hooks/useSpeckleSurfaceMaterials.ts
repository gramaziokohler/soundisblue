/**
 * Hook for managing Speckle-based surface materials
 *
 * Extracts layers from world tree, finds "Acoustics" layer or provides alternatives,
 * extracts mesh objects from selected layer, and tracks material assignments per object ID.
 *
 * Used for PyroomAcoustics simulations with Speckle models.
 */

import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { Viewer } from '@speckle/viewer';
import { useAcousticLayerStore } from '@/store/acousticLayerStore';
import { runAsLoad } from '@/store/undoRedoRegistry';
import type {
  SpeckleMeshObject,
  SpeckleLayerInfo,
  ObjectColorGroup
} from '@/types/speckle-materials';
import type { AcousticMaterial } from '@/types/materials';
import { getMaterialColorByAbsorption } from '@/utils/utils';
import { UNKNOWN_MATERIAL_COLOR_HEX } from '@/utils/constants';
import { getGeometryLeafIdsFromNode, getExplorerNodeId } from './useSpeckleTree';
import { getMinLayerDepth } from '@/lib/model/layer-queries';
import { useHierarchyTree } from '@/lib/model/tree-source';

/**
 * Hierarchical mesh object with children
 */
export interface HierarchicalMeshObject extends SpeckleMeshObject {
  children: HierarchicalMeshObject[];
  hasGeometry: boolean;
  /** Original Speckle server hash — may differ from id when WorldTree applies duplicate suffixes */
  rawId?: string;
  /** Stable CAD application ID (e.g. Rhino GUID) — persists across model republishes */
  applicationId?: string;
}

interface UseSpeckleSurfaceMaterialsReturn {
  // State
  selectedLayerId: string | null;
  layerOptions: SpeckleLayerInfo[];
  meshObjects: HierarchicalMeshObject[]; // Now hierarchical
  materialAssignments: Map<string, string>; // objectId -> materialId

  // Methods
  selectLayer: (layerId: string) => void;
  assignMaterial: (objectId: string, materialId: string) => void;
  assignMaterialToAll: (materialId: string) => void;
  assignMaterialToObjects: (objectIds: string[], materialId: string) => void;
  getMaterialColor: (materialId: string) => string;
  getColorGroups: () => ObjectColorGroup[];
  clearMaterialAssignments: () => void;
  getAllObjectIds: () => string[]; // Get all object IDs in the tree
  /** Map from raw Speckle hash → WorldTree model.id, for migrating saved assignments */
  rawIdToModelIdMap: Map<string, string>;
  /** Map from applicationId (Rhino GUID) → current tree ID, for cross-session persistence */
  appIdToTreeIdMap: Map<string, string>;
}

/**
 * Get root children from world tree (handles different structures)
 */
function getRootChildren(worldTree: any): any[] {
  if (!worldTree) return [];

  if (worldTree.tree?._root?.children) {
    return worldTree.tree._root.children;
  } else if (worldTree._root?.children) {
    return worldTree._root.children;
  } else if (worldTree.root?.children) {
    return worldTree.root.children;
  } else if (worldTree.children) {
    return worldTree.children;
  }

  return [];
}

/**
 * Check if a node contains geometry (mesh/brep)
 */
function isGeometryNode(node: any): boolean {
  const raw = node?.raw || node?.model?.raw || {};
  const speckleType = raw.speckle_type || '';

  return speckleType.includes('Mesh') ||
         speckleType.includes('Brep') ||
         speckleType.includes('Geometry');
}

/**
 * Recursively collect layer entries from a list of tree nodes.
 * Skips depths above `minDepth` (the root and, in a Speckle tree, its model
 * containers) so top-level wrappers are not selectable layers.
 * Geometry leaf nodes (Mesh/Brep) are not treated as layers.
 */
function collectLayerNodesRecursive(
  nodes: any[],
  depth: number,
  minDepth: number,
  layers: SpeckleLayerInfo[],
): void {
  for (const node of nodes) {
    const raw = node?.raw || node?.model?.raw || {};
    const speckleType = raw.speckle_type || '';

    // Don't treat pure geometry objects as layers
    const isGeometry = speckleType.includes('Mesh') || speckleType.includes('Brep');
    if (isGeometry) continue;

    if (depth >= minDepth) {
      const name = raw.name || node?.model?.name || 'Unnamed Layer';
      const id = getExplorerNodeId(node) || `layer-${layers.length}`;
      const meshCount = countGeometryObjects(node);

      if (meshCount > 0) {
        layers.push({
          id,
          name,
          meshCount,
          meshObjects: []
        });
      }
    }

    // Always recurse into children regardless of whether we added this node
    const children = node?.model?.children || node?.children || [];
    if (children.length > 0) {
      collectLayerNodesRecursive(children, depth + 1, minDepth, layers);
    }
  }
}

/**
 * Extract layers from world tree - recursively searches at any depth.
 * Root nodes -> Model containers (skipped) -> Named layer nodes at any depth below
 */
export function extractLayers(worldTree: any): SpeckleLayerInfo[] {
  const layers: SpeckleLayerInfo[] = [];

  if (!worldTree) return layers;

  try {
    const rootChildren = getRootChildren(worldTree);
    collectLayerNodesRecursive(rootChildren, 0, getMinLayerDepth(rootChildren), layers);
  } catch (error) {
    console.error('[extractLayers] Error:', error);
  }

  return layers;
}

/**
 * Count geometry objects in a subtree
 */
function countGeometryObjects(node: any): number {
  if (!node) return 0;

  let count = 0;

  if (isGeometryNode(node)) {
    count = 1;
  }

  const children = node?.model?.children || node?.children || [];
  for (const child of children) {
    count += countGeometryObjects(child);
  }

  return count;
}

/**
 * Build hierarchical mesh object tree from a layer node
 */
function buildHierarchicalTree(node: any): HierarchicalMeshObject | null {
  if (!node) return null;

  const raw = node?.raw || node?.model?.raw || {};
  const name = raw.name || node?.model?.name || 'Unnamed';
  // Use the viewer's unique node id (NodeData `.id`, or TreeNode `.model.id`),
  // fall back to the raw Speckle hash.
  const id = getExplorerNodeId(node) || `obj-${Math.random()}`;
  const speckleType = raw.speckle_type || '';

  const hasGeometry = isGeometryNode(node);
  const children: HierarchicalMeshObject[] = [];

  // Process children
  const nodeChildren = node?.model?.children || node?.children || [];
  for (const child of nodeChildren) {
    const childObj = buildHierarchicalTree(child);
    if (childObj && (childObj.hasGeometry || childObj.children.length > 0)) {
      children.push(childObj);
    }
  }

  // Only include if this node has geometry or has children with geometry
  if (!hasGeometry && children.length === 0) {
    return null;
  }

  return {
    id,
    name,
    speckle_type: speckleType,
    hasGeometry,
    children,
    rawId: raw.id || undefined,
    applicationId: raw.applicationId || undefined,
  };
}

/**
 * Recursively search a list of nodes for a node with the given ID.
 */
function findNodeByIdRecursive(nodes: any[], layerId: string): any | null {
  for (const node of nodes) {
    const nodeId = getExplorerNodeId(node);

    if (nodeId === layerId) return node;

    const children = node?.model?.children || node?.children || [];
    if (children.length > 0) {
      const found = findNodeByIdRecursive(children, layerId);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Get the layer node from world tree by ID.
 * Searches recursively at any depth.
 */
function getLayerNode(worldTree: any, layerId: string): any | null {
  if (!worldTree) return null;

  const rootChildren = getRootChildren(worldTree);
  return findNodeByIdRecursive(rootChildren, layerId);
}

/**
 * Collect all geometry object IDs from hierarchical tree
 */
function collectAllObjectIds(objects: HierarchicalMeshObject[]): string[] {
  const ids: string[] = [];

  for (const obj of objects) {
    if (obj.hasGeometry) {
      ids.push(obj.id);
    }
    ids.push(...collectAllObjectIds(obj.children));
  }

  return ids;
}

/**
 * Find a node in the world tree by ID and return all descendant leaf
 * geometry IDs via getGeometryLeafIdsFromNode.
 * Uses the world tree (full hierarchy) rather than layer-scoped meshObjects,
 * so cascade works even before meshObjects is populated.
 */
function findLeafIdsInWorldTree(worldTree: any, objectId: string): string[] | null {
  if (!worldTree) return null;
  const rootChildren = getRootChildren(worldTree);
  const node = findNodeByIdRecursive(rootChildren, objectId);
  if (!node) return null;
  const ids = getGeometryLeafIdsFromNode(node);
  return ids.length > 0 ? ids : null;
}

/**
 * Build mapping from rawId → model.id for migrating saved assignments.
 * Saved soundscapes may store object IDs using raw.id (Speckle hash) which
 * differs from the WorldTree node model.id when duplicates exist.
 */
function buildRawIdToModelIdMap(objects: HierarchicalMeshObject[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const obj of objects) {
    if (obj.rawId && obj.rawId !== obj.id) {
      map.set(obj.rawId, obj.id);
    }
    const childMap = buildRawIdToModelIdMap(obj.children);
    childMap.forEach((v, k) => map.set(k, v));
  }
  return map;
}

/**
 * Build mapping from applicationId (Rhino GUID) → current tree ID.
 * Used for cross-session persistence: saved soundscapes use applicationId as keys,
 * which are stable across model republishes (unlike content-hash raw.id).
 */
function buildAppIdToTreeIdMap(objects: HierarchicalMeshObject[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const obj of objects) {
    if (obj.applicationId) {
      map.set(obj.applicationId, obj.id);
    }
    const childMap = buildAppIdToTreeIdMap(obj.children);
    childMap.forEach((v, k) => map.set(k, v));
  }
  return map;
}

/**
 * Options for initializing the hook with persisted state
 */
interface UseSpeckleSurfaceMaterialsOptions {
  initialAssignments?: Record<string, string>; // objectId -> materialId (from config)
  initialLayerName?: string | null; // Previously selected layer name (resolved to ID internally)
}

/**
 * Hook for managing Speckle surface materials
 */
export function useSpeckleSurfaceMaterials(
  _viewerRef: React.RefObject<Viewer | null>,
  worldTree: any,
  availableMaterials: AcousticMaterial[],
  options?: UseSpeckleSurfaceMaterialsOptions
): UseSpeckleSurfaceMaterialsReturn {
  // Initialize from persisted state if provided
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [materialAssignments, setMaterialAssignments] = useState<Map<string, string>>(() => {
    if (options?.initialAssignments && Object.keys(options.initialAssignments).length > 0) {
      return new Map(Object.entries(options.initialAssignments));
    }
    return new Map();
  });

  // Defensive re-sync: if the component is reused (stays mounted) but
  // initialAssignments changes (e.g. switching simulation cards), re-initialize.
  // Guard: skip if the incoming assignments are identical to our current state —
  // this prevents a loop where the parent reflects our own changes back as a new
  // object reference (assignMaterial → notify parent → parent updates config →
  // config.speckleMaterialAssignments is a new object → this effect fires again).
  const prevInitialRef = useRef(options?.initialAssignments);
  const initialAssignments = options?.initialAssignments;
  const materialAssignmentsRef = useRef(materialAssignments);
  materialAssignmentsRef.current = materialAssignments;
  useEffect(() => {
    if (initialAssignments === prevInitialRef.current) return;
    prevInitialRef.current = initialAssignments;

    if (!initialAssignments || Object.keys(initialAssignments).length === 0) return;

    // Skip if the content matches our current state (parent echoing our own changes)
    const current = materialAssignmentsRef.current;
    const entries = Object.entries(initialAssignments);
    if (
      entries.length === current.size &&
      entries.every(([k, v]) => current.get(k) === v)
    ) return;

    setMaterialAssignments(new Map(entries));
  }, [initialAssignments]);

  // Track if we've already initialized the layer selection
  const [hasInitializedLayer, setHasInitializedLayer] = useState(false);

  // Store initial layer name for resolution when layers become available
  const initialLayerName = options?.initialLayerName;

  const tree = useHierarchyTree(worldTree);

  // Extract layers from world tree (one level deeper)
  const layerOptions = useMemo(() => {
    console.log('[useSpeckleSurfaceMaterials] Extracting layers from worldTree');
    return extractLayers(tree);
  }, [tree]);

  // Build hierarchical mesh objects from selected layer
  const meshObjects = useMemo((): HierarchicalMeshObject[] => {
    if (!selectedLayerId || !tree) return [];

    const layerNode = getLayerNode(tree, selectedLayerId);
    if (!layerNode) return [];

    // Build hierarchical tree from layer's children
    const children = layerNode?.model?.children || layerNode?.children || [];
    const hierarchicalObjects: HierarchicalMeshObject[] = [];

    for (const child of children) {
      const obj = buildHierarchicalTree(child);
      if (obj) {
        hierarchicalObjects.push(obj);
      }
    }

    return hierarchicalObjects;
  }, [selectedLayerId, tree]);

  // Auto-select layer: prioritize acousticLayerStore, then persisted layer name,
  // then "Acoustics", then first layer
  useEffect(() => {
    if (layerOptions.length === 0) {
      setSelectedLayerId(null);
      return;
    }

    // Skip if we've already initialized
    if (hasInitializedLayer && selectedLayerId) {
      const layerExists = layerOptions.some(l => l.id === selectedLayerId);
      if (layerExists) {
        return;
      }
    }

    // First priority: acousticLayerStore (persisted acoustic layer selection)
    const acousticLayerId = useAcousticLayerStore.getState().selectedAcousticLayerId;
    const acousticLayerName = useAcousticLayerStore.getState().selectedAcousticLayerName;

    if (acousticLayerId && acousticLayerName) {
      const match = layerOptions.find(l => l.id === acousticLayerId || l.name === acousticLayerName);
      if (match) {
        console.log('[useSpeckleSurfaceMaterials] Using acousticLayerStore layer:', match.name, '->', match.id);
        setSelectedLayerId(match.id);
        setHasInitializedLayer(true);
        return;
      }
    }

    // Second priority: try to restore from persisted layer name (from simulation config)
    if (initialLayerName) {
      const persistedLayer = layerOptions.find(l => l.name === initialLayerName);
      if (persistedLayer) {
        console.log('[useSpeckleSurfaceMaterials] Restoring persisted layer:', initialLayerName, '->', persistedLayer.id);
        setSelectedLayerId(persistedLayer.id);
        setHasInitializedLayer(true);
        return;
      }
    }

    // Never auto-overwrite a region the user already assigned through the
    // Object Explorer selection phase (persisted across refresh). The store is the
    // source of truth; auto-detect only fills an EMPTY selection.
    const storeState = useAcousticLayerStore.getState();
    const hasExistingAcousticSelection = !!storeState.selectedAcousticLayerId
      || storeState.selectedAcousticLayerIds.length > 0
      || storeState.selectedAcousticGeometryIds.length > 0;

    // Third priority: try to find "Acoustics" layer
    const acousticsLayer = layerOptions.find(
      l => l.name.toLowerCase() === 'acoustics'
    );

    if (acousticsLayer) {
      console.log('[useSpeckleSurfaceMaterials] Found "Acoustics" layer:', acousticsLayer);
      setSelectedLayerId(acousticsLayer.id);
      // Also set in acousticLayerStore so it becomes the source of truth.
      // A single-layer model is the whole model — no layer filtering anywhere.
      const wholeModel = layerOptions.length === 1;
      if (!hasExistingAcousticSelection) {
        runAsLoad(() => useAcousticLayerStore.getState().setAcousticLayer(acousticsLayer.id, acousticsLayer.name, wholeModel));
      }
    } else {
      console.log('[useSpeckleSurfaceMaterials] No "Acoustics" layer found, using first layer:', layerOptions[0]);
      setSelectedLayerId(layerOptions[0].id);
      // Single-layer model: mark it as whole-model so ObjectExplorer / backend
      // don't filter by layer name.
      if (layerOptions.length === 1 && !hasExistingAcousticSelection) {
        runAsLoad(() => useAcousticLayerStore.getState().setAcousticLayer(layerOptions[0].id, layerOptions[0].name, true));
      }
    }

    setHasInitializedLayer(true);
  }, [layerOptions, hasInitializedLayer, selectedLayerId, initialLayerName]);

  /**
   * Select a layer by ID
   */
  const selectLayer = useCallback((layerId: string) => {
    console.log('[useSpeckleSurfaceMaterials] Selecting layer:', layerId);
    setSelectedLayerId(layerId);
    // Clear material assignments when changing layers
    setMaterialAssignments(new Map());
  }, []);

  /**
   * Get all geometry object IDs in current selection
   */
  const getAllObjectIds = useCallback((): string[] => {
    return collectAllObjectIds(meshObjects);
  }, [meshObjects]);

  /**
   * Assign material to an object — cascades to all descendant geometry
   * when the target is a parent/layer in the world tree hierarchy.
   */
  const assignMaterial = useCallback((objectId: string, materialId: string) => {
    setMaterialAssignments(prev => {
      const leafIds = findLeafIdsInWorldTree(tree, objectId);
      const targetIds = leafIds || [objectId];
      const newAssignments = new Map(prev);
      for (const id of targetIds) {
        if (materialId) {
          newAssignments.set(id, materialId);
        } else {
          newAssignments.delete(id);
        }
      }
      return newAssignments;
    });
  }, [tree]);

  /**
   * Assign material to a specific set of objects — cascades to all descendant
   * geometry for any parent/layer IDs in the array.
   */
  const assignMaterialToObjects = useCallback((objectIds: string[], materialId: string) => {
    setMaterialAssignments(prev => {
      const newAssignments = new Map(prev);
      const expanded = new Set<string>();
      for (const objectId of objectIds) {
        const leafIds = findLeafIdsInWorldTree(tree, objectId);
        if (leafIds) {
          leafIds.forEach(id => expanded.add(id));
        } else {
          expanded.add(objectId);
        }
      }
      for (const id of expanded) {
        if (materialId) {
          newAssignments.set(id, materialId);
        } else {
          newAssignments.delete(id);
        }
      }
      return newAssignments;
    });
  }, [tree]);

  /**
   * Assign material to ALL objects in the tree
   */
  const assignMaterialToAll = useCallback((materialId: string) => {
    console.log('[useSpeckleSurfaceMaterials] Assigning material to all:', materialId);
    const allIds = collectAllObjectIds(meshObjects);

    setMaterialAssignments(prev => {
      const newAssignments = new Map(prev);
      for (const id of allIds) {
        if (materialId) {
          newAssignments.set(id, materialId);
        } else {
          newAssignments.delete(id);
        }
      }
      return newAssignments;
    });
  }, [meshObjects]);

  /**
   * Get color for a material ID based on its absorption coefficient
   * Uses gradient from pink (low absorption) to teal (high absorption)
   */
  const getMaterialColor = useCallback((materialId: string): string => {
    // Find material in available materials
    const material = availableMaterials.find(m => m.id === materialId);
    if (!material) {
      console.warn('[useSpeckleSurfaceMaterials] Material not found:', materialId, 'Using default color');
      return UNKNOWN_MATERIAL_COLOR_HEX;
    }

    // Get color based on absorption coefficient
    const color = getMaterialColorByAbsorption(material.absorption);
    return color;
  }, [availableMaterials]);

  /**
   * Get color groups for FilteringExtension.setUserObjectColors
   */
  const getColorGroups = useCallback((): ObjectColorGroup[] => {
    const colorGroups: ObjectColorGroup[] = [];
    const colorMap = new Map<string, string[]>(); // color -> objectIds[]

    // Group objects by color
    materialAssignments.forEach((materialId, objectId) => {
      const color = getMaterialColor(materialId);

      if (!colorMap.has(color)) {
        colorMap.set(color, []);
      }
      colorMap.get(color)!.push(objectId);
    });

    // Convert to ObjectColorGroup format
    colorMap.forEach((objectIds, color) => {
      colorGroups.push({ objectIds, color });
    });

    return colorGroups;
  }, [materialAssignments, getMaterialColor]);

  /**
   * Clear all material assignments
   */
  const clearMaterialAssignments = useCallback(() => {
    console.log('[useSpeckleSurfaceMaterials] Clearing all material assignments');
    setMaterialAssignments(new Map());
  }, []);

  // Build rawId → modelId mapping for migrating saved assignments that used raw.id
  const rawIdToModelIdMap = useMemo(() => buildRawIdToModelIdMap(meshObjects), [meshObjects]);

  // Build applicationId → treeId mapping for cross-session persistence
  const appIdToTreeIdMap = useMemo(() => buildAppIdToTreeIdMap(meshObjects), [meshObjects]);

  return {
    selectedLayerId,
    layerOptions,
    meshObjects,
    materialAssignments,
    selectLayer,
    assignMaterial,
    assignMaterialToAll,
    assignMaterialToObjects,
    getMaterialColor,
    getColorGroups,
    clearMaterialAssignments,
    getAllObjectIds,
    rawIdToModelIdMap,
    appIdToTreeIdMap,
  };
}
