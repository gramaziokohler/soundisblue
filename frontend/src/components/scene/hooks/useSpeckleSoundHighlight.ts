/** Hook that tints sound spheres for the focused, selected or hovered sound and resets their base colours. */

import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
import { useUIStore, selectFocusedSoundIndex, selectHighlightedSoundIndex } from '@/store/uiStore';
import { useAnalysisStore, useSoundscapeStore, useSpeckleStore } from '@/store';
import { cardsInSceneGroup } from '@/lib/audio/utils/scene-groups';
import { getCssColorHex } from '@/utils/utils';
import { isConfigGlobal } from '@/lib/audio/utils/global-source';
import type { SoundEvent } from '@/types';
import { getLiveSoundPosition } from '@/lib/three/sound-live-position';

interface SoundHighlightProps {
  isViewerReady: boolean;
  soundscapeData: SoundEvent[] | null;
  selectedVariants: Record<number, number>;
  /** Card whose sphere should tint while hovered (e.g. a DAW track/clip) — additive, doesn't move the drag gizmo. */
  hoveredSoundCardIndex?: number | null;
  /** Simulation-time source/receiver positions. Reactivity signal only — forces this
   *  hook to re-run whenever the active simulation changes so the base-color reset
   *  below clears the mismatch-red on spheres that are no longer out of position. */
  activeSimulationPositions?: {
    sources: Record<string, [number, number, number]>;
    receivers: Record<string, [number, number, number]>;
    soundToPosKey?: Record<string, string>;
  } | null;
}

export function useSpeckleSoundHighlight({
  isViewerReady,
  soundscapeData,
  selectedVariants,
  activeSimulationPositions,
  hoveredSoundCardIndex = null,
}: SoundHighlightProps) {
  // Shared sound focus (sphere / DAW track / card click) — see uiStore.soundFocus.
  const focusedSoundIndex = useUIStore(selectFocusedSoundIndex);
  // The sound shown as selected: focused, else the expanded card's; none after a
  // deselect in the 3D view (click elsewhere, Esc) — see uiStore.soundHighlightDismissed.
  const highlightedSoundIndex = useUIStore(selectHighlightedSoundIndex);
  // Set when a DAW clip linked to one of the sound's several entities was clicked.
  const focusedEntityNodeId = useUIStore(s => s.soundFocus?.entityNodeId ?? null);
  const zoomToSoundCardTrigger = useUIStore(s => s.zoomToSoundCardTrigger);
  // Entity-sound links drive which prompts get a surface marker (large objects).
  // Markers are (re)built by useSpeckleSoundSpheres in response to this map, but
  // the map resolves AFTER this effect's first run (and after a refresh), so the
  // effect must re-run when it changes — otherwise the gumball is never attached.
  const objectSoundLinks = useSpeckleStore(s => s.objectSoundLinks);
  // Hidden sounds (spheres and entity markers alike) never carry the drag gizmo.
  const showSoundSpheres = useUIStore(s => s.showSoundSpheres);
  // A background card playing as a global bed has no place in the scene (its
  // sphere is hidden): opening that card never selects its sphere / gizmo.
  const effectiveCardIsGlobal = useSoundscapeStore(s => {
    const index = highlightedSoundIndex;
    const config = index !== null ? s.soundConfigs[index] : undefined;
    return !!config && isConfigGlobal(config);
  });

  // Sound group under the pointer (DAW / scene panel header): its cards tint like a hovered card. A string key so
  // the effects below re-run only when that set changes.
  const hoveredSceneGroupKey = useUIStore(s => s.hoveredSceneGroupKey);
  const analysisConfigs = useAnalysisStore(s => s.analysisConfigs);
  const hoveredGroupCardsKey = useSoundscapeStore(s => (hoveredSceneGroupKey
    ? cardsInSceneGroup(hoveredSceneGroupKey, s.soundConfigs, analysisConfigs).join(',')
    : ''));
  const hoveredPrompts = useMemo(() => {
    const set = new Set<number>();
    if (hoveredSoundCardIndex !== null) set.add(hoveredSoundCardIndex);
    hoveredGroupCardsKey.split(',').filter(Boolean).forEach((i) => set.add(Number(i)));
    return set;
  }, [hoveredSoundCardIndex, hoveredGroupCardsKey]);

  // Keep a ref so the zoom effect can read the latest soundscapeData without
  // listing it as a dependency (prevents re-zooming when data populates on nav).
  const soundscapeDataRef = useRef(soundscapeData);
  soundscapeDataRef.current = soundscapeData;

  // Mesh the drag gizmo is currently attached to via the highlight-follow logic —
  // avoids re-attaching on every effect re-run and detects mesh recreation.
  const dragTargetSphereRef = useRef<THREE.Object3D | null>(null);
  // Last highlighted card index — distinguishes a card change from other re-runs.
  const prevEffectiveIndexRef = useRef<number | null>(null);

  // Note: Speckle object coloring (linked/diverse) is handled by the context's FilteringExtension.
  // This effect only handles sound sphere highlighting.
  // Priority: shared sound focus (latest sphere / DAW / card click) > sidebar-expanded card
  useEffect(() => {
    const { coordinator, viewer } = useSpeckleEngineStore.getState();
    if (!isViewerReady || !soundscapeData || !coordinator) return;

    const soundSphereManager = coordinator.getSoundSphereManager();
    if (!soundSphereManager) return;

    const sphereMeshes = soundSphereManager.getSoundSphereMeshes();

    // Reset all sphere colors to primary — pending placeholders and generated
    // spheres share the same primary look, differing only in base opacity set at
    // mesh creation (PENDING_OPACITY vs BASE_OPACITY). Mismatched spheres
    // (userData.simMismatch, set by useSpeckleSimulationMismatch) stay red so the
    // mismatch coloring survives selection changes. Opacity is never touched here —
    // that would clobber both the per-state base opacity and the muted-dim state
    // set by setSilencedPrompts.
    sphereMeshes.forEach(sphere => {
      const material = sphere.material as THREE.MeshStandardMaterial;
      if (material.color) {
        const isMismatched = sphere.userData.simMismatch === true;
        material.color.setHex(
          isMismatched
            ? getCssColorHex('--color-error')
            : getCssColorHex('--color-primary'),
        );
        material.needsUpdate = true;
      }
    });

    // The shared focus is the latest click on any surface; fall back to the expanded card.
    const effectiveIndex = highlightedSoundIndex;

    let highlightedSphere: THREE.Mesh | undefined;
    let highlightedMarker: THREE.Object3D | undefined;
    if (effectiveIndex !== null && !effectiveCardIsGlobal) {
      // A sound sphere represents the whole sound CARD: all variants collapse to a
      // single sphere keyed by promptKey. Match by prompt — never by a specific
      // variant's id, which only matches when the first variant is the selected one.
      // Entity-linked cards have no sphere mesh (entities are colored instead), so
      // this naturally yields no highlight for them.
      const promptKey = `prompt_${effectiveIndex}`;
      highlightedSphere = sphereMeshes.find(s => s.userData.promptKey === promptKey);

      // Large linked objects have no sphere but DO have a surface marker; attach
      // the gumball to it so the user can move the source across the surface.
      if (!highlightedSphere) {
        highlightedMarker = soundSphereManager
          .getMarkerObjects()
          .find(m => m.userData.promptKey === promptKey);
      }
    }

    if (highlightedSphere) {
      const material = highlightedSphere.material as THREE.MeshStandardMaterial;
      // Keep mismatched spheres red — do not apply the selection highlight over the mismatch color.
      if (material.color && highlightedSphere.userData.simMismatch !== true) {
        material.color.setHex(getCssColorHex('--color-warning'));
        material.needsUpdate = true;
      }
    }

    // Surface domes and every label chip of the highlighted / hovered cards.
    const highlightedPrompts = new Set<number>();
    if (effectiveIndex !== null && !effectiveCardIsGlobal) highlightedPrompts.add(effectiveIndex);
    hoveredPrompts.forEach((index) => highlightedPrompts.add(index));
    soundSphereManager.setHighlightedPrompts(highlightedPrompts);

    // Hover tint (a DAW track/clip, or every sound of a hovered group header) — additive, never touches the gizmo.
    for (const hoveredIndex of hoveredPrompts) {
      if (hoveredIndex === effectiveIndex) continue;
      const hoverSphere = sphereMeshes.find(s => s.userData.promptKey === `prompt_${hoveredIndex}`);
      if (hoverSphere) {
        const material = hoverSphere.material as THREE.MeshStandardMaterial;
        if (material.color && hoverSphere.userData.simMismatch !== true) {
          material.color.setHex(getCssColorHex('--color-warning'));
          material.needsUpdate = true;
        }
      }
    }

    // Drag gizmo follows the highlighted sound sphere: when a different card is
    // expanded/selected (or the current one loses its highlight), re-attach the
    // gizmo to the highlighted sphere so it never stays on a previously clicked one.
    const dragHandler = coordinator.getDragHandler();
    const attachTarget: THREE.Object3D | undefined = showSoundSpheres
      ? (highlightedSphere ?? highlightedMarker)
      : undefined;
    // A multi-selection (Shift+click / box-select, owned by the event bridge)
    // survives unrelated re-runs — e.g. the position sync after dragging it —
    // and is only replaced when the selected/expanded card actually changes.
    const cardChanged = prevEffectiveIndexRef.current !== effectiveIndex;
    prevEffectiveIndexRef.current = effectiveIndex;
    const keepMultiSelection = !cardChanged && (dragHandler?.getSelectedObjects().length ?? 0) > 1;
    if (dragHandler && !dragHandler.getIsDragging() && !keepMultiSelection) {
      if (attachTarget) {
        const attached = dragHandler.getSelectedObjects()?.[0];
        if (attached !== attachTarget) {
          dragHandler.selectObjects([attachTarget]);
        }
        dragTargetSphereRef.current = attachTarget;
      } else {
        // No highlighted sphere: detach the gizmo from ANY attached sound sphere
        // once the highlight is dropped (card collapsed / changed, or the sphere
        // this effect attached to is gone). This covers gizmos attached by the
        // event bridge click handler (where dragTargetSphereRef is never set).
        // A sphere selected by a plain scene click with no card highlighted
        // (Simple mode) keeps its gizmo through unrelated re-runs — e.g. the
        // position sync after dragging it — until the user clicks elsewhere.
        // Receiver gizmos are untouched (only 'sound' is deselected).
        const highlightDropped = cardChanged || dragTargetSphereRef.current !== null;
        const attached = dragHandler.getSelectedObjects()?.[0];
        if (highlightDropped && attached?.userData.customObjectType === 'sound') {
          dragHandler.deselectObjects();
        }
        dragTargetSphereRef.current = null;
      }
    }

    viewer?.requestRender();
  }, [isViewerReady, highlightedSoundIndex, soundscapeData, selectedVariants, activeSimulationPositions, hoveredPrompts, objectSoundLinks, showSoundSpheres, effectiveCardIsGlobal]);

  // Linked entities get the same yellow tint as a highlighted sphere: the focused /
  // expanded card (unless it plays as a global bed) and the DAW-hovered card.
  useEffect(() => {
    if (!isViewerReady) return;
    const { getObjectLinkCards, setSoundFocusHighlight } = useSpeckleStore.getState();
    const indices = new Set<number>();
    const effectiveIndex = highlightedSoundIndex;
    // A clicked DAW clip singles out its linked entity: tint only that one for the
    // focused sound (also while its clip is still hovered).
    const singleEntity = focusedSoundIndex !== null && focusedEntityNodeId !== null && !effectiveCardIsGlobal;
    if (effectiveIndex !== null && !effectiveCardIsGlobal && !singleEntity) indices.add(effectiveIndex);
    hoveredPrompts.forEach((hoveredIndex) => {
      if (!(singleEntity && hoveredIndex === focusedSoundIndex)) indices.add(hoveredIndex);
    });
    const ids: string[] = singleEntity ? [focusedEntityNodeId] : [];
    if (indices.size > 0) {
      getObjectLinkCards().forEach((cards, objectId) => {
        for (const idx of cards) {
          if (indices.has(idx)) { if (!ids.includes(objectId)) ids.push(objectId); break; }
        }
      });
    }
    setSoundFocusHighlight(ids);
  }, [isViewerReady, highlightedSoundIndex, focusedSoundIndex, focusedEntityNodeId, hoveredPrompts, objectSoundLinks, effectiveCardIsGlobal]);

  // Clear the entity tint when the scene unmounts.
  useEffect(() => () => useSpeckleStore.getState().setSoundFocusHighlight([]), []);

  // Zoom to sound sphere when card is double-clicked in sidebar
  useEffect(() => {
    const { coordinator } = useSpeckleEngineStore.getState();
    if (!zoomToSoundCardTrigger || !isViewerReady || !coordinator) return;

    const { index } = zoomToSoundCardTrigger;
    const position = getLiveSoundPosition(coordinator.getSoundSphereManager(), index, soundscapeDataRef.current);
    if (position) coordinator.zoomToPosition(position);
  }, [zoomToSoundCardTrigger, isViewerReady]);
}
