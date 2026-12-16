/**
 * Render materials of a manifest, resolved per object and shaped for the viewer.
 *
 * Verified against @speckle/viewer@2.26.9: `Materials.renderMaterialFromNode` reads `raw.renderMaterial`
 * (`{id, diffuse, emissive, opacity, roughness, metalness}`, colours as 0xRRGGBB numbers), a node is transparent
 * when opacity < 1, and batches are split by `color/opacity/roughness/metalness`, so every field must be set.
 */

import type { ModelManifest, ModelMaterial, ModelObject } from '@/lib/model/model-types';

/** The `raw.renderMaterial` the viewer reads. */
interface SpeckleRenderMaterial {
  id: string;
  diffuse: number;
  emissive: number;
  opacity: number;
  roughness: number;
  metalness: number;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const HEX_RADIX = 16;

/** `#rrggbb` → 0xRRGGBB. Throws on anything else: the manifest guarantees the form. */
export function hexToColorNumber(hex: string): number {
  if (!HEX_COLOR.test(hex)) throw new Error(`Not a #rrggbb colour: ${hex}`);
  return Number.parseInt(hex.slice(1), HEX_RADIX);
}

export function toSpeckleRenderMaterial(material: ModelMaterial): SpeckleRenderMaterial {
  return {
    id: material.id,
    diffuse: hexToColorNumber(material.color),
    emissive: hexToColorNumber(material.emissive),
    opacity: material.opacity,
    roughness: material.roughness,
    metalness: material.metalness,
  };
}

/** The manifest's material table by id; build it once per manifest. */
export function materialsById(manifest: ModelManifest): ReadonlyMap<string, ModelMaterial> {
  return new Map(manifest.materials.map((material) => [material.id, material]));
}

/**
 * Ids of `materialObjectIds` that no colour group paints and that are shown: in the Acoustics view these get the
 * viewer's grey, so an object without an acoustic material does not show its imported render material.
 */
export function neutralSurfaceIds(
  materialObjectIds: readonly string[],
  colorGroups: readonly { objectIds: readonly string[] }[],
  isShown: (id: string) => boolean,
): string[] {
  const colored = new Set(colorGroups.flatMap((group) => group.objectIds));
  return materialObjectIds.filter((id) => !colored.has(id) && isShown(id));
}

/** The material an object references; null without a reference or for one missing from the table. */
export function resolveMaterial(
  object: Pick<ModelObject, 'material'>,
  materials: ReadonlyMap<string, ModelMaterial>,
): ModelMaterial | null {
  return object.material === null ? null : materials.get(object.material) ?? null;
}
