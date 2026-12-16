/**
 * Visible part of a surface sound marker (a sound linked to a large object):
 * a dome glued to the object's surface, a patch that tints only the area around
 * it, and an invisible pick target that makes the dome easy to grab.
 *
 * The marker group's local +Z is the surface normal (the drag handler orients it
 * to the hit normal while it slides on the surface; `orientSurfaceMarker` in
 * surface-marker-placement.ts estimates it from the object's bounding box otherwise). The group's scale is
 * set every frame by the sound sphere manager for a constant apparent size.
 *
 * Usage:
 * ```ts
 * buildSurfaceMarkerVisuals(group, darkMode);
 * setSurfaceMarkerTint(group, '--color-warning');
 * ```
 */

import * as THREE from 'three';
import { DARK_MODE, OCCLUSION_GHOST, SOUND_SPHERE } from '@/utils/constants';
import { getCssColorHex } from '@/utils/utils';
import { attachOcclusionGhost } from '@/lib/three/occlusion-ghost';

const DOME_NAME = 'surfaceMarkerDome';
const PATCH_NAME = 'surfaceMarkerPatch';
const HIT_NAME = 'surfaceMarkerHit';
/** Lift of the patch above the surface, in unscaled marker units, against z-fighting. */
const PATCH_LIFT = 0.004;

let patchAlphaMap: THREE.DataTexture | null = null;

/** Shared radial fade (opaque centre → transparent rim) read from the green channel as alphaMap. */
function getPatchAlphaMap(): THREE.DataTexture {
  if (patchAlphaMap) return patchAlphaMap;
  const size = DARK_MODE.MARKER_PATCH_TEXTURE_SIZE;
  const data = new Uint8Array(size * size * 4);
  const half = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot(x + 0.5 - half, y + 0.5 - half) / half;
      const a = Math.round(255 * Math.pow(Math.max(0, 1 - r), 1.6));
      const i = (y * size + x) * 4;
      data[i] = a;
      data[i + 1] = a;
      data[i + 2] = a;
      data[i + 3] = 255;
    }
  }
  patchAlphaMap = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  patchAlphaMap.magFilter = THREE.LinearFilter;
  patchAlphaMap.minFilter = THREE.LinearFilter;
  patchAlphaMap.needsUpdate = true;
  return patchAlphaMap;
}

function domeOpacity(darkMode: boolean): number {
  return darkMode ? 1 : SOUND_SPHERE.BASE_OPACITY;
}

/** Add the dome, the patch and the pick target to an (empty) marker group. */
export function buildSurfaceMarkerVisuals(group: THREE.Group, darkMode: boolean): void {
  if (group.getObjectByName(DOME_NAME)) return;
  const radius = DARK_MODE.MARKER_DOME_RADIUS;
  const color = getCssColorHex('--color-primary');

  // Upper half of a sphere, turned so its pole points along local +Z (the normal).
  const domeGeom = new THREE.SphereGeometry(radius, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2);
  domeGeom.rotateX(Math.PI / 2);
  const dome = new THREE.Mesh(
    domeGeom,
    new THREE.MeshBasicMaterial({
      color,
      transparent: !darkMode,
      opacity: domeOpacity(darkMode),
      fog: true,
    }),
  );
  dome.name = DOME_NAME;
  dome.renderOrder = DARK_MODE.MARKER_RENDER_ORDER;
  dome.layers.enable(4);
  attachOcclusionGhost(dome, OCCLUSION_GHOST.SOUND_OPACITY_RATIO);

  const patch = new THREE.Mesh(
    new THREE.CircleGeometry(radius * DARK_MODE.MARKER_PATCH_RADIUS_FACTOR, 48),
    new THREE.MeshBasicMaterial({
      color,
      alphaMap: getPatchAlphaMap(),
      transparent: true,
      opacity: DARK_MODE.MARKER_PATCH_OPACITY,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
      fog: true,
    }),
  );
  patch.name = PATCH_NAME;
  patch.position.z = PATCH_LIFT;
  patch.renderOrder = DARK_MODE.MARKER_RENDER_ORDER - 1;
  // Drawn by the occludable pass (model depth kept), so walls in front hide it.
  patch.layers.set(OCCLUSION_GHOST.LAYER);
  // The patch is decoration: clicks through it reach the dome's pick target or the model.
  patch.raycast = () => {};

  // Never drawn (no colour, no depth) but raycast, so the dome has a generous grab area.
  const hit = new THREE.Mesh(
    new THREE.SphereGeometry(radius * DARK_MODE.MARKER_HIT_RADIUS_FACTOR, 12, 8),
    new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, transparent: true, opacity: 0 }),
  );
  hit.name = HIT_NAME;

  group.add(patch, dome, hit);
}

/** Tint the dome and the patch with a CSS colour token (selection / focus highlight). */
export function setSurfaceMarkerTint(group: THREE.Object3D, cssVar: string): void {
  const hex = getCssColorHex(cssVar);
  for (const name of [DOME_NAME, PATCH_NAME]) {
    const mesh = group.getObjectByName(name) as THREE.Mesh | undefined;
    const mat = mesh?.material as THREE.MeshBasicMaterial | undefined;
    if (!mat) continue;
    mat.color.setHex(hex);
    mat.needsUpdate = true;
  }
}

/** Dark view: the dome is an opaque self-lit emitter like the spheres. */
export function setSurfaceMarkerDarkMode(group: THREE.Object3D, darkMode: boolean): void {
  const dome = group.getObjectByName(DOME_NAME) as THREE.Mesh | undefined;
  const mat = dome?.material as THREE.MeshBasicMaterial | undefined;
  if (!mat) return;
  mat.transparent = !darkMode;
  mat.opacity = domeOpacity(darkMode);
  mat.needsUpdate = true;
}

/** Dim (muted) or restore the marker; muted uses the sphere's muted opacity. */
export function setSurfaceMarkerMuted(group: THREE.Object3D, muted: boolean, darkMode: boolean): void {
  const dome = group.getObjectByName(DOME_NAME) as THREE.Mesh | undefined;
  const mat = dome?.material as THREE.MeshBasicMaterial | undefined;
  if (!mat) return;
  mat.transparent = muted || !darkMode;
  mat.opacity = muted ? SOUND_SPHERE.MUTED_OPACITY : domeOpacity(darkMode);
  mat.needsUpdate = true;
}
