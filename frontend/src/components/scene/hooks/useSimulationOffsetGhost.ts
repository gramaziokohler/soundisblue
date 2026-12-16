/** Hook that draws a linked sound's simulation offset (ghost sphere + dashed leader) while it is selected or hovered. */

import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { useSoundscapeStore, useUIStore } from '@/store';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
// Selector only (the store itself comes from the barrel above).
import { selectHighlightedSoundIndex } from '@/store/uiStore';
import { SimulationOffsetGhost } from '@/lib/three/simulation-offset-ghost';
import { getLiveSoundPosition } from '@/lib/three/sound-live-position';
import { simulatedSoundPosition } from '@/utils/positionKey';
import { soundMatchesCard } from '@/utils/sound-card-match';

/**
 * Scene bridge of the simulation offset: for the selected sound (else the hovered one) whose card has a non-zero
 * `simulation_offset`, shows where the simulation puts it, with a dashed line from the sound on its surface.
 * Hidden with the sound spheres.
 */
export function useSimulationOffsetGhost({ isViewerReady }: { isViewerReady: boolean }) {
  const selectedIndex = useUIStore(selectHighlightedSoundIndex);
  const hoveredIndex = useUIStore((s) => s.hoveredSoundCardIndex);
  const showSoundSpheres = useUIStore((s) => s.showSoundSpheres);
  const soundscapeData = useSoundscapeStore((s) => s.soundscapeData);
  const soundConfigs = useSoundscapeStore((s) => s.soundConfigs);
  const shownIndex = selectedIndex ?? hoveredIndex;

  const ghostRef = useRef<SimulationOffsetGhost | null>(null);

  // Own the ghost for the lifetime of the viewer.
  useEffect(() => {
    const { viewer } = useSpeckleEngineStore.getState();
    if (!isViewerReady || !viewer) return;
    const ghost = new SimulationOffsetGhost(viewer.getRenderer().scene);
    ghostRef.current = ghost;
    return () => {
      ghost.dispose();
      ghostRef.current = null;
      useSpeckleEngineStore.getState().viewer?.requestRender();
    };
  }, [isViewerReady]);

  // (Re)draw for the shown sound.
  useEffect(() => {
    const ghost = ghostRef.current;
    const { viewer, coordinator } = useSpeckleEngineStore.getState();
    if (!ghost || !viewer) return;
    const sound =
      showSoundSpheres && shownIndex !== null
        ? soundscapeData?.find((s) => !!s.simulation_offset && soundMatchesCard(s, soundConfigs, shownIndex))
        : undefined;
    const from = sound ? getLiveSoundPosition(coordinator?.getSoundSphereManager(), shownIndex as number, soundscapeData) : null;
    if (!sound || !from) {
      ghost.clear();
    } else {
      ghost.show(from, new THREE.Vector3(...simulatedSoundPosition(sound)));
    }
    viewer.requestRender();
  }, [isViewerReady, shownIndex, showSoundSpheres, soundscapeData, soundConfigs]);
}
