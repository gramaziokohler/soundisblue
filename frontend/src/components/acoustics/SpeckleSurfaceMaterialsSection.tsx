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

import { useEffect, useRef, useState } from 'react';
import { useSpeckleSurfaceMaterials } from '@/hooks/useSpeckleSurfaceMaterials';
import { toAssignmentMap } from '@/utils/assignment-map';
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
  // Persisted keys are the model's object ids, the same ids the store and the viewer use.
  const initializedRef = useRef(false);
  const skipNextNotifyRef = useRef(true);
  useEffect(() => {
    if (!isActive) return;
    if (initializedRef.current) return;
    initializedRef.current = true;
    skipNextNotifyRef.current = true;

    const initMaterial = toAssignmentMap(initialAssignments);
    const initScattering = toAssignmentMap(initialScatteringAssignments);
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

    const initMaterial = toAssignmentMap(initialAssignments);
    const initScattering = toAssignmentMap(initialScatteringAssignments);

    skipNextNotifyRef.current = true;
    loadAssignments(initMaterial, initScattering);
    useAcousticMaterialStore.temporal.getState().clear();
  }, [isActive, initialAssignments, initialScatteringAssignments, loadAssignments]);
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

    const nextMaterial = toAssignmentMap(initialAssignments);
    const nextScattering = toAssignmentMap(initialScatteringAssignments);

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
  }, [isActive, initialAssignments, initialScatteringAssignments, loadAssignments]);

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
   * Backend payload: object_materials and geometry_object_ids, both keyed by the model's object ids.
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

    const assignmentsObject: Record<string, string> = Object.fromEntries(materialAssignments);
    const scatteringObject: Record<string, number> = Object.fromEntries(scatteringAssignments);

    const selectedLayer = layerOptions.find(layer => layer.id === selectedLayerId);
    const layerName = selectedLayer?.name || null;

    const geometryObjectIds = Array.from(materialAssignments.keys());

    onMaterialAssignmentsChangeRef.current(assignmentsObject, layerName, geometryObjectIds, scatteringObject);
  }, [isActive, materialAssignments, scatteringAssignments, selectedLayerId, layerOptions]);

  /**
   * Clear material colors when the owning component unmounts.
   */
  useEffect(() => {
    return () => { if (isActiveRef.current) clearMaterialColors(); };
  }, [clearMaterialColors]);

  // Headless — material/scattering assignment UI lives in the Object Explorer.
  return null;
}
