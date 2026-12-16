/** Hook that creates and updates the sound sphere markers in the scene, including surface sources linked to large objects. */

import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
import { useSpeckleStore } from '@/store';
import { RECEIVER_CONFIG, DARK_MODE } from '@/utils/constants';
import type { SoundEvent } from '@/types';
import type { AuralizationConfig } from '@/types/audio';
import type { EntitySurfaceInfo } from '@/lib/three/sound-sphere-manager';

interface SoundSpheresProps {
  isViewerReady: boolean;
  soundscapeData: SoundEvent[] | null;
  selectedVariants: Record<number, number>;
  auralizationConfig?: AuralizationConfig;
}

/**
 * Resolve each linked object's world AABB and decide which prompts are "large"
 * surface sources. Uses every card linked to each object
 * (speckleStore.getObjectLinkCards), so several sounds on one object (a keyboard
 * and a mouse on one table) each get their own marker on it.
 */
function buildEntitySurfaceInfo(
  viewer: any,
  objectLinkCards: ReadonlyMap<string, ReadonlySet<number>>,
): EntitySurfaceInfo {
  const info: EntitySurfaceInfo = {
    largePrompts: new Set<number>(),
    objectIdsByPrompt: new Map<number, string[]>(),
    boxByPrompt: new Map<number, THREE.Box3>(),
  };
  if (!viewer || objectLinkCards.size === 0) return info;

  const renderTree = viewer.getWorldTree?.()?.getRenderTree?.();
  objectLinkCards.forEach((cards, objectId) => {
    let rvs: any[] = [];
    try {
      rvs = renderTree?.getRenderViewsForNodeId?.(objectId) ?? [];
    } catch {
      rvs = [];
    }
    cards.forEach((promptIdx) => {
      const ids = info.objectIdsByPrompt.get(promptIdx) ?? [];
      ids.push(objectId);
      info.objectIdsByPrompt.set(promptIdx, ids);
      for (const rv of rvs) {
        const aabb: THREE.Box3 | undefined = rv.aabb ?? rv.computeAABB?.();
        if (!aabb) continue;
        const existing = info.boxByPrompt.get(promptIdx);
        if (existing) existing.union(aabb);
        else info.boxByPrompt.set(promptIdx, aabb.clone());
      }
    });
  });

  const size = new THREE.Vector3();
  info.boxByPrompt.forEach((box, promptIdx) => {
    box.getSize(size);
    if (Math.max(size.x, size.y, size.z) > DARK_MODE.LARGE_ENTITY_THRESHOLD_M) {
      info.largePrompts.add(promptIdx);
    }
  });

  return info;
}

export function useSpeckleSoundSpheres({
  isViewerReady,
  soundscapeData,
  selectedVariants,
  auralizationConfig,
}: SoundSpheresProps) {
  // Link changes re-run the surface pass (the object → cards map is read from the store).
  const objectSoundLinks = useSpeckleStore((s) => s.objectSoundLinks);
  const linkVersion = useSpeckleStore((s) => s.linkVersion);

  const auralizationConfigRef = useRef<AuralizationConfig>(
    auralizationConfig || {
      enabled: false,
      impulseResponseUrl: null,
      impulseResponseBuffer: null,
      impulseResponseFilename: null,
      normalize: false,
    }
  );

  useEffect(() => {
    if (auralizationConfig) {
      auralizationConfigRef.current = auralizationConfig;
    }
  }, [auralizationConfig]);

  useEffect(() => {
    const { coordinator, viewer } = useSpeckleEngineStore.getState();
    if (!coordinator || !isViewerReady || !viewer) return;

    let cameraFrontPosition: THREE.Vector3 | null = null;
    try {
      const camera = (viewer as any).getRenderer().renderingCamera;
      if (camera?.matrixWorld && camera?.position) {
        const mx: number[] = camera.matrixWorld.elements;
        const dx = -mx[8], dy = -mx[9], dz = -mx[10];
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        const d = RECEIVER_CONFIG.CAMERA_PLACEMENT_DISTANCE_M;
        cameraFrontPosition = new THREE.Vector3(
          camera.position.x + (dx / len) * d,
          camera.position.y + (dy / len) * d,
          camera.position.z + (dz / len) * d,
        );
      }
    } catch {
      // Camera not ready — sound falls through to its backend event position
    }

    const entitySurfaceInfo = buildEntitySurfaceInfo(viewer, useSpeckleStore.getState().getObjectLinkCards());
    // Large linked objects show the sound as a surface dome: no whole-object tint.
    useSpeckleStore.getState().setSurfaceSourceObjectIds(
      Array.from(entitySurfaceInfo.largePrompts).flatMap(
        (promptIdx) => entitySurfaceInfo.objectIdsByPrompt.get(promptIdx) ?? [],
      ),
    );

    coordinator.updateSoundSpheres(
      soundscapeData ?? [],
      selectedVariants,
      auralizationConfigRef.current,
      cameraFrontPosition,
      entitySurfaceInfo
    );
  }, [isViewerReady, soundscapeData, selectedVariants, objectSoundLinks, linkVersion]);
}
