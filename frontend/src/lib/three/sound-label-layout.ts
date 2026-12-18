/** Size and screen position of a sound label chip: one on-screen size for all labels, and where the chip lands on screen. */

import * as THREE from 'three';
import { SOUND_LABEL } from '@/utils/constants';

/** A rectangle in CSS pixels. */
export interface ScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * World height of a sound label's chip at `distance` from a perspective camera, so the chip is the same fraction
 * of the viewport height wherever the sound is (the sphere's own size attenuation is not involved).
 * @param fovDeg - The camera's vertical field of view in degrees
 * @param distance - Camera-to-label world distance
 * @param emphasized - The selected / focused sound: a larger chip
 */
export function soundLabelWorldHeight(fovDeg: number, distance: number, emphasized: boolean): number {
  const ratio = emphasized ? SOUND_LABEL.SELECTED_HEIGHT_RATIO : SOUND_LABEL.HEIGHT_RATIO;
  return 2 * distance * Math.tan(THREE.MathUtils.degToRad(fovDeg / 2)) * ratio;
}

/**
 * Where a sound label's chip (not its leader) lands on screen.
 * @param sprite - A sound label sprite, already placed and sized for the current frame
 * @param camera - The camera it is drawn with (matrices up to date)
 * @param viewport - The viewer canvas's box in CSS pixels
 * @returns The chip's bounding box, or null when it is behind the camera or has no chip data
 */
export function soundLabelChipScreenRect(
  sprite: THREE.Sprite,
  camera: THREE.PerspectiveCamera,
  viewport: ScreenRect,
): ScreenRect | null {
  const chip = sprite.userData.chipUv as { uMin: number; uMax: number; vMin: number; vMax: number } | undefined;
  if (!chip) return null;
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  const width = viewport.right - viewport.left;
  const height = viewport.bottom - viewport.top;
  const rect: ScreenRect = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const u of [chip.uMin, chip.uMax]) {
    for (const v of [chip.vMin, chip.vMax]) {
      const point = sprite.getWorldPosition(new THREE.Vector3());
      point.addScaledVector(right, sprite.scale.x * u).addScaledVector(up, sprite.scale.y * v);
      point.project(camera);
      if (point.z >= 1) return null;
      const x = viewport.left + ((point.x + 1) / 2) * width;
      const y = viewport.top + ((1 - point.y) / 2) * height;
      rect.left = Math.min(rect.left, x);
      rect.right = Math.max(rect.right, x);
      rect.top = Math.min(rect.top, y);
      rect.bottom = Math.max(rect.bottom, y);
    }
  }
  return rect;
}

/** Whether two rectangles share some area. */
export function rectsOverlap(a: ScreenRect, b: ScreenRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}
