/** What an in-place update has to do, derived from two manifests (plan §2.9). No geometry needed. */

import { bucketOf } from '@/lib/model/chunking';
import type { ModelDiff, ModelManifest, ModelMaterial } from '@/lib/model/model-types';
import { materialsById, resolveMaterial } from '@/lib/model/render-material';

/** What an object looks like; a material's id and name do not count. */
function look(material: ModelMaterial | null): string {
  if (!material) return 'none';
  const { color, opacity, roughness, metalness, emissive } = material;
  return JSON.stringify([color, opacity, roughness, metalness, emissive]);
}

/** What changed from `a` to `b`; same categories and order as the backend's `diff_manifests`. */
export function diffManifests(a: ModelManifest, b: ModelManifest): ModelDiff {
  const before = new Map(a.objects.map((object) => [object.id, object]));
  const after = new Set(b.objects.map((object) => object.id));
  const [materialsA, materialsB] = [materialsById(a), materialsById(b)];
  const diff: ModelDiff = { added: [], removed: [], changed: [], renamed: [], relayered: [], restyled: [] };

  for (const object of b.objects) {
    const old = before.get(object.id);
    if (!old) {
      diff.added.push(object.id);
      continue;
    }
    if (old.mesh !== object.mesh) diff.changed.push(object.id);
    if (old.name !== object.name) diff.renamed.push(object.id);
    if (old.layer !== object.layer) diff.relayered.push(object.id);
    if (look(resolveMaterial(old, materialsA)) !== look(resolveMaterial(object, materialsB))) {
      diff.restyled.push(object.id);
    }
  }
  diff.removed = a.objects.filter((object) => !after.has(object.id)).map((object) => object.id);
  return diff;
}

/**
 * Buckets an update must reload. A diff of names or layers only reloads nothing; a restyled object reloads its
 * bucket because the viewer bakes the material into its batches at load.
 */
export function bucketsToReload(diff: ModelDiff, k: number): Set<number> {
  const ids = [...diff.added, ...diff.changed, ...diff.removed, ...diff.restyled];
  return new Set(ids.map((id) => bucketOf(id, k)));
}
