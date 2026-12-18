import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { rectsOverlap, soundLabelChipScreenRect, soundLabelWorldHeight } from '@/lib/three/sound-label-layout';
import { SOUND_LABEL } from '@/utils/constants';

const VIEWPORT = { left: 0, top: 0, right: 1000, bottom: 500 };

function camera(): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(60, 2, 0.1, 100);
  cam.position.set(0, 0, 10);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
  return cam;
}

/** A label sprite whose chip is the right half of the sprite's lower half. */
function labelAt(x: number, y: number, chipHeight: number): THREE.Sprite {
  const sprite = new THREE.Sprite();
  sprite.position.set(x, y, 0);
  sprite.scale.set(chipHeight * 4, chipHeight * 2, 1);
  sprite.userData.chipUv = { uMin: 0.5, uMax: 1, vMin: 0.25, vMax: 0.75 };
  sprite.updateMatrixWorld();
  return sprite;
}

describe('soundLabelWorldHeight', () => {
  it('is the same fraction of the viewport height at any distance', () => {
    const near = soundLabelWorldHeight(60, 5, false);
    const far = soundLabelWorldHeight(60, 20, false);
    const viewportHeightNear = 2 * 5 * Math.tan(THREE.MathUtils.degToRad(30));
    expect(near / viewportHeightNear).toBeCloseTo(SOUND_LABEL.HEIGHT_RATIO, 10);
    expect(far / near).toBeCloseTo(4, 10);
  });

  it('is larger for the selected sound, by one constant factor', () => {
    const normal = soundLabelWorldHeight(60, 8, false);
    const selected = soundLabelWorldHeight(60, 8, true);
    expect(selected / normal).toBeCloseTo(SOUND_LABEL.SELECTED_HEIGHT_RATIO / SOUND_LABEL.HEIGHT_RATIO, 10);
    expect(selected).toBeGreaterThan(normal);
  });
});

describe('soundLabelChipScreenRect', () => {
  it('projects the chip, not the whole sprite', () => {
    const sprite = labelAt(0, 0, 1);
    const rect = soundLabelChipScreenRect(sprite, camera(), VIEWPORT);
    expect(rect).not.toBeNull();
    // The anchor is the sprite's origin (screen centre); the chip starts right of it and above it.
    expect(rect!.left).toBeGreaterThan(500);
    expect(rect!.right).toBeGreaterThan(rect!.left);
    expect(rect!.top).toBeLessThan(250);
    expect(rect!.bottom).toBeLessThanOrEqual(250);
  });

  it('is null behind the camera or without chip data', () => {
    const behind = labelAt(0, 0, 1);
    behind.position.z = 20;
    behind.updateMatrixWorld();
    expect(soundLabelChipScreenRect(behind, camera(), VIEWPORT)).toBeNull();
    expect(soundLabelChipScreenRect(new THREE.Sprite(), camera(), VIEWPORT)).toBeNull();
  });
});

describe('rectsOverlap', () => {
  it('detects a shared area and ignores touching edges', () => {
    const a = { left: 0, top: 0, right: 10, bottom: 10 };
    expect(rectsOverlap(a, { left: 5, top: 5, right: 20, bottom: 20 })).toBe(true);
    expect(rectsOverlap(a, { left: 10, top: 0, right: 20, bottom: 10 })).toBe(false);
    expect(rectsOverlap(a, { left: 0, top: 11, right: 10, bottom: 20 })).toBe(false);
  });
});
