import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { createSoundLabelSprite, isOnLabelChip } from '@/lib/three/sound-label-sprite';

/** A 2D context that only measures text (every glyph 7 px wide) and ignores drawing. */
function fakeCanvas() {
  const ctx = new Proxy(
    { measureText: (t: string) => ({ width: t.length * 7 }) } as Record<string, unknown>,
    { get: (target, key) => (key in target ? target[key as string] : () => undefined), set: () => true },
  );
  return { width: 0, height: 0, getContext: () => ctx };
}

beforeAll(() => {
  vi.stubGlobal('document', { createElement: () => fakeCanvas(), documentElement: {} });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
});
afterAll(() => vi.unstubAllGlobals());

describe('sound label chip hit test', () => {
  it('counts a click on the chip', () => {
    const sprite = createSoundLabelSprite('Keystrokes');
    const chip = sprite.userData.chipUv;
    const centre = new THREE.Vector2((chip.uMin + chip.uMax) / 2, (chip.vMin + chip.vMax) / 2);
    expect(isOnLabelChip(sprite, centre)).toBe(true);
  });

  it('ignores the leader and the empty corners of the sprite', () => {
    const sprite = createSoundLabelSprite('Keystrokes');
    // Bottom-left is the leader's start on the sound; top-left is empty.
    expect(isOnLabelChip(sprite, new THREE.Vector2(0.01, 0.01))).toBe(false);
    expect(isOnLabelChip(sprite, new THREE.Vector2(0.01, 0.99))).toBe(false);
  });

  it('puts a stacked chip higher, with the same leader start', () => {
    const low = createSoundLabelSprite('Keystrokes').userData.chipUv;
    const high = createSoundLabelSprite('Keystrokes', { stackSlot: 1 }).userData.chipUv;
    expect(high.vMax - high.vMin).toBeLessThan(low.vMax - low.vMin);
    expect(high.vMin).toBeGreaterThan(low.vMin);
  });

  it('treats any other label as clickable everywhere', () => {
    const plain = new THREE.Sprite();
    plain.userData.isLabel = true;
    expect(isOnLabelChip(plain, new THREE.Vector2(0, 0))).toBe(true);
  });
});
