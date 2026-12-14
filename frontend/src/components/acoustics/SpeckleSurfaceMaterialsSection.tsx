/**
 * SpeckleSurfaceMaterialsSection Component
 *
 * Headless orchestrator for the Object-Explorer-driven acoustic material workflow.
 * Material/scattering assignment now happens as two extra columns inside the
 * Object Explorer (keyed by raw Speckle geometry IDs across the WHOLE model).
 * This component no longer renders a layer dropdown — it only:
 * - activates the acoustic material store (isActive + cardType + availableMaterials)
 * - isolates the "Acoustics" layer as a starting point (user may reveal other layers)
 * - saves/restores viewer visibility around that isolation
 * - registers material colors for the viewer
 * - loads/remaps persisted assignments and notifies the parent for the backend payload
 *
 * Assignments are owned by useAcousticMaterialStore. The Object Explorer is the
 * producer (writes assignments); this component is a consumer for color + persistence.
 */

'use client';

import { useEffect, useRef, useState, useMemo } from 'react';
import { useSpeckleSurfaceMaterials } from '@/hooks/useSpeckleSurfaceMaterials';
import { buildAssignmentIdMaps, expandSavedAssignments } from '@/utils/speckle-assignment-ids';
import { useHierarchyTree } from '@/lib/model/tree-source';
import { useSpeckleStore } from '@/store';
import { useAcousticMaterialStore } from '@/store';
import type { AcousticMaterial } from '@/types/materials';
import type { AcousticCardType } from '@/store/acousticMaterialStore';
import type { Viewer } from '@speckle/viewer';
import type { ObjectColorGroup } from '@/types/speckle-materials';

interface SpeckleSurfaceMaterialsSectionProps {
  viewerRef: React.RefObject<Viewer | null>;
  worldTree?: any;
  availableMaterials: AcousticMaterial[];
  /** Active acoustic card type — drives scattering-column visibility (pyroom only). */
  cardType: AcousticCardType;
  /** When true, the Acoustics layer is isolated in the viewer. Controlled by global toggle. */
  filteringEnabled?: boolean;
  /** When true, UI controls are disabled (read-only mode for completed simulations) */
  isReadOnly?: boolean;
  /**
   * True when this card currently owns the shared acoustic material store
   * (i.e. it is the expanded/active simulation). Only the owning section may
   * load assignments into the store, register viewer colors, or write back to
   * its config — otherwise a second mounted card clobbers the first with its
   * own (last) assignment.
   */
  isActive?: boolean;
  onMaterialAssignmentsChange: (assignments: Record<string, string>, layerName: string | null, geometryObjectIds: string[], scatteringAssignments: Record<string, number>) => void;
  className?: string;
  // Persisted state for restoring on remount
  initialAssignments?: Record<string, string>;
  initialLayerName?: string | null;
  initialScatteringAssignments?: Record<string, number>;
  initialIsolatedObjectIds?: string[] | null;
  onIsolationChange?: (ids: string[] | null) => void;
}

export function SpeckleSurfaceMaterialsSection({
  viewerRef,
  worldTree: propWorldTree,
  availableMaterials,
  cardType,
  filteringEnabled = true,
  isActive = true,
  initialAssignments,
  initialLayerName,
  initialScatteringAssignments,
  onMaterialAssignmentsChange,
}: SpeckleSurfaceMaterialsSectionProps) {

  // Sync worldTree from prop — AcousticsSection handles the viewer lookup
  const [worldTree, setWorldTree] = useState(propWorldTree);
  useEffect(() => {
    if (propWorldTree) setWorldTree(propWorldTree);
  }, [propWorldTree]);
  const tree = useHierarchyTree(worldTree);

  // Material color registration (merged with diverse/linked colors)
  const { registerMaterialColors, clearMaterialColors } = useSpeckleStore.getState();

  // Surface materials hook — used ONLY for the Acoustics-layer isolation start point
  const {
    selectedLayerId,
    layerOptions,
    getMaterialColor,
  } = useSpeckleSurfaceMaterials(viewerRef, worldTree, availableMaterials, {
    initialLayerName,
  });

  // ── Acoustic material store ──
  const activate              = useAcousticMaterialStore((s) => s.activate);
  const deactivate            = useAcousticMaterialStore((s) => s.deactivate);
  const deactivateViewer      = useAcousticMaterialStore((s) => s.deactivateViewer);
  const loadAssignments       = useAcousticMaterialStore((s) => s.loadAssignments);
  const materialAssignments   = useAcousticMaterialStore((s) => s.materialAssignments);
  const scatteringAssignments = useAcousticMaterialStore((s) => s.scatteringAssignments);

  // Whole-model id maps (raw.id <-> applicationId), built once per tree.
  // `appIdToGeometryIds` is plural because a carrier and its display meshes share an
  // applicationId (see utils/speckle-assignment-ids).
  // Shared across cards per tree + version (one walk). Deps stay [tree]:
  // the map identity drives this section's effects, so it must only change when
  // the tree object does (as before).
  const { geometryIdToAppId, appIdToGeometryIds } = useMemo(
    () => buildAssignmentIdMaps(tree, useSpeckleStore.getState().worldTreeVersion),
    [tree],
  );

  // ── Activate the store (whole-tree workflow) ──
  // Only the active (expanded) card may activate the shared store. An inactive
  // card must not call deactivateViewer() either — that would wipe the active
  // card's state while it is still mounted.
  useEffect(() => {
    if (!filteringEnabled) {
      deactivateViewer();
      return;
    }
    if (!isActive) return;
    activate({ availableMaterials, cardType });
  }, [filteringEnabled, isActive, availableMaterials, cardType, activate, deactivateViewer]);

  // Clear store on unmount. Reset initializedRef so a re-mount re-loads assignments.
  // Only the owner may clear the shared store — an inactive card unmounting must
  // leave the active card's assignments untouched.
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  useEffect(() => {
    return () => {
      if (isActiveRef.current) deactivate();
      initializedRef.current = false;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load persisted assignments on mount (or re-mount after StrictMode cleanup).
  // Persisted keys are applicationId — remap to current raw IDs immediately.
  const initializedRef = useRef(false);
  const skipNextNotifyRef = useRef(true);
  useEffect(() => {
    if (!isActive) return;
    if (initializedRef.current) return;
    initializedRef.current = true;
    skipNextNotifyRef.current = true;

    const initMaterial = expandSavedAssignments(initialAssignments, geometryIdToAppId, appIdToGeometryIds);
    const initScattering = expandSavedAssignments(initialScatteringAssignments, geometryIdToAppId, appIdToGeometryIds);
    loadAssignments(initMaterial, initScattering);
    useAcousticMaterialStore.temporal.getState().clear();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive]);

  // ── Late hydration ──
  // The project soundscape (and thus `initialAssignments`) can load AFTER this
  // card mounts (bootstrap). On mount the store was still empty, so the effect
  // above loaded nothing. When the saved assignments arrive and the shared store
  // is still empty, load them so the Object Explorer shows the materials instead
  // of "Select...". Guarded on an empty store to avoid clobbering user edits.
  useEffect(() => {
    if (!isActive) return;
    if (!initialAssignments || Object.keys(initialAssignments).length === 0) return;
    if (useAcousticMaterialStore.getState().materialAssignments.size > 0) return;

    const initMaterial = expandSavedAssignments(initialAssignments, geometryIdToAppId, appIdToGeometryIds);
    const initScattering = expandSavedAssignments(initialScatteringAssignments, geometryIdToAppId, appIdToGeometryIds);

    skipNextNotifyRef.current = true;
    loadAssignments(initMaterial, initScattering);
    useAcousticMaterialStore.temporal.getState().clear();
  }, [isActive, initialAssignments, initialScatteringAssignments, geometryIdToAppId, appIdToGeometryIds, loadAssignments]);
  // ── Re-expand once the whole-model id maps become available ──
  // On mount the worldTree (and thus `appIdToGeometryIds`) may still be empty, so the
  // effects above kept the persisted applicationId keys verbatim. When the maps
  // arrive, expand every key to the full set of geometry ids sharing that appId — the
  // carrier AND its display meshes — so the Object Explorer's mesh rows resolve
  // the same material the viewer already colors.
  const hasRemappedRef = useRef(false);
  useEffect(() => {
    if (!isActive) return;
    if (hasRemappedRef.current) return;
    if (appIdToGeometryIds.size === 0) return;
    if (materialAssignments.size === 0) return;

    const currentRawIds = new Set(geometryIdToAppId.keys());
    let needsExpansion = false;
    materialAssignments.forEach((_, key) => {
      if (!currentRawIds.has(key)) needsExpansion = true;
    });

    if (!needsExpansion) { hasRemappedRef.current = true; return; }
    hasRemappedRef.current = true;

    const expandedMaterial = expandSavedAssignments(
      Object.fromEntries(materialAssignments),
      geometryIdToAppId,
      appIdToGeometryIds,
    );
    const expandedScattering = expandSavedAssignments(
      Object.fromEntries(scatteringAssignments),
      geometryIdToAppId,
      appIdToGeometryIds,
    );

    // If every saved ID was stale (no matches), keep the originals to avoid
    // a false "materialsChanged" reset that loses completed results.
    if (expandedMaterial.size === 0 && materialAssignments.size > 0) return;

    skipNextNotifyRef.current = true;
    loadAssignments(expandedMaterial, expandedScattering);
    useAcousticMaterialStore.temporal.getState().clear();
  }, [isActive, appIdToGeometryIds, geometryIdToAppId, materialAssignments, scatteringAssignments, loadAssignments]);

  // ── Another model version loaded in place ──
  // The viewer rebuilt its tree: objects that changed have new raw hashes, so the
  // live store (keyed by raw ids of the previous version) misses them. Re-derive
  // it from the card's persisted applicationId-keyed assignments. A load, not an
  // edit — and the material history is dropped like on every load, since its
  // snapshots are keyed by hashes that no longer exist.
  const prevAppIdMapRef = useRef(appIdToGeometryIds);
  useEffect(() => {
    const prev = prevAppIdMapRef.current;
    prevAppIdMapRef.current = appIdToGeometryIds;
    if (!isActive || prev === appIdToGeometryIds || prev.size === 0 || appIdToGeometryIds.size === 0) return;
    if (!initialAssignments || Object.keys(initialAssignments).length === 0) return;

    const currentRawIds = new Set(geometryIdToAppId.keys());
    const stale = Array.from(useAcousticMaterialStore.getState().materialAssignments.keys())
      .some((key) => !currentRawIds.has(key));
    if (!stale) return;

    const nextMaterial = expandSavedAssignments(initialAssignments, geometryIdToAppId, appIdToGeometryIds);
    const nextScattering = expandSavedAssignments(initialScatteringAssignments, geometryIdToAppId, appIdToGeometryIds);
    skipNextNotifyRef.current = true;
    loadAssignments(nextMaterial, nextScattering);
    useAcousticMaterialStore.temporal.getState().clear();
  }, [isActive, appIdToGeometryIds, geometryIdToAppId, initialAssignments, initialScatteringAssignments, loadAssignments]);

  // ── Reload the shared store when this card becomes the active one, or when
  // its persisted assignments change while it is already active ──
  // The mount / late-hydration effects only run once. If this section instance is
  // reused for a different simulation card (index-based reconciliation on insert
  // / reorder) or the active card switches without a remount, the store would
  // otherwise keep showing the previous card's (last) assignments.
  const prevIsActiveRef = useRef(false);
  const prevInitialAssignmentsForStoreRef = useRef(initialAssignments);
  useEffect(() => {
    const becameActive = isActive && !prevIsActiveRef.current;
    const initialChanged = initialAssignments !== prevInitialAssignmentsForStoreRef.current;
    prevIsActiveRef.current = isActive;
    prevInitialAssignmentsForStoreRef.current = initialAssignments;

    if (!isActive) return;
    if (!becameActive && !initialChanged) return;
    if (!initialAssignments || Object.keys(initialAssignments).length === 0) return;

    const nextMaterial = expandSavedAssignments(initialAssignments, geometryIdToAppId, appIdToGeometryIds);
    const nextScattering = expandSavedAssignments(initialScatteringAssignments, geometryIdToAppId, appIdToGeometryIds);

    // Skip the parent echoing our own notify back as a new-but-equal object.
    const current = useAcousticMaterialStore.getState();
    const sameMaterial = nextMaterial.size === current.materialAssignments.size
      && Array.from(nextMaterial).every(([k, v]) => current.materialAssignments.get(k) === v);
    const sameScattering = nextScattering.size === current.scatteringAssignments.size
      && Array.from(nextScattering).every(([k, v]) => current.scatteringAssignments.get(k) === v);
    if (sameMaterial && sameScattering) return;

    skipNextNotifyRef.current = true;
    loadAssignments(nextMaterial, nextScattering);
    useAcousticMaterialStore.temporal.getState().clear();
  }, [isActive, initialAssignments, initialScatteringAssignments, geometryIdToAppId, appIdToGeometryIds, loadAssignments]);

  /**
   * Color visualization: update when material assignments change or filteringEnabled toggles.
   */
  const prevFilteringEnabledForColors = useRef(filteringEnabled);
  useEffect(() => {
    const wasEnabled = prevFilteringEnabledForColors.current;
    prevFilteringEnabledForColors.current = filteringEnabled;

    if (!filteringEnabled) {
      if (wasEnabled) clearMaterialColors();
      return;
    }

    // Only the active card paints the viewer. An inactive section that stays
    // mounted must not overwrite the active card's colors.
    if (!isActive) return;

    if (materialAssignments.size === 0) {
      clearMaterialColors();
      return;
    }

    const colorMap = new Map<string, string[]>();
    materialAssignments.forEach((materialId, objectId) => {
      const color = getMaterialColor(materialId);
      if (!colorMap.has(color)) colorMap.set(color, []);
      colorMap.get(color)!.push(objectId);
    });
    const colorGroups: ObjectColorGroup[] = [];
    colorMap.forEach((objectIds, color) => colorGroups.push({ objectIds, color }));
    registerMaterialColors(colorGroups);
  }, [filteringEnabled, isActive, materialAssignments, getMaterialColor, registerMaterialColors, clearMaterialColors, availableMaterials]);

  /**
   * Notify parent when assignments or selected layer change.
   * Backend payload: object_materials keyed by applicationId (persistence),
   * geometry_object_ids as raw IDs (backend filters by obj.id).
   */
  const onMaterialAssignmentsChangeRef = useRef(onMaterialAssignmentsChange);
  useEffect(() => { onMaterialAssignmentsChangeRef.current = onMaterialAssignmentsChange; }, [onMaterialAssignmentsChange]);

  useEffect(() => {
    // Only the active card writes back to its own config. This prevents an
    // inactive mounted section from clobbering its card with the active card's
    // (last) assignments.
    if (!isActive) return;
    if (skipNextNotifyRef.current) {
      skipNextNotifyRef.current = false;
      return;
    }

    const assignmentsObject: Record<string, string> = {};
    materialAssignments.forEach((materialId, objectId) => {
      const appId = geometryIdToAppId.get(objectId) || objectId;
      assignmentsObject[appId] = materialId;
    });

    const scatteringObject: Record<string, number> = {};
    scatteringAssignments.forEach((value, objectId) => {
      const appId = geometryIdToAppId.get(objectId) || objectId;
      scatteringObject[appId] = value;
    });

    const selectedLayer = layerOptions.find(layer => layer.id === selectedLayerId);
    const layerName = selectedLayer?.name || null;

    // Raw IDs for the backend (matched by obj.id)
    const geometryObjectIds = Array.from(materialAssignments.keys());

    onMaterialAssignmentsChangeRef.current(assignmentsObject, layerName, geometryObjectIds, scatteringObject);
  }, [isActive, materialAssignments, scatteringAssignments, selectedLayerId, layerOptions, geometryIdToAppId]);

  /**
   * Clear material colors when the owning component unmounts.
   */
  useEffect(() => {
    return () => { if (isActiveRef.current) clearMaterialColors(); };
  }, [clearMaterialColors]);

  // Headless — material/scattering assignment UI lives in the Object Explorer.
  return null;
}
