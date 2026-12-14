/** What an in-place update has to do, derived from two manifests (plan §2.9). No geometry needed. */

import { bucketOf } from '@/lib/model/chunking';
import type { ModelDiff, ModelManifest } from '@/lib/model/model-types';

/** What changed from `a` to `b`; same categories and order as the backend's `diff_manifests`. */
export function diffManifests(a: ModelManifest, b: ModelManifest): ModelDiff {
  const before = new Map(a.objects.map((object) => [object.id, object]));
  const after = new Set(b.objects.map((object) => object.id));
  const diff: ModelDiff = { added: [], removed: [], changed: [], renamed: [], relayered: [] };

  for (const object of b.objects) {
    const old = before.get(object.id);
    if (!old) {
      diff.added.push(object.id);
      continue;
    }
    if (old.mesh !== object.mesh) diff.changed.push(object.id);
    if (old.name !== object.name) diff.renamed.push(object.id);
    if (old.layer !== object.layer) diff.relayered.push(object.id);
  }
  diff.removed = a.objects.filter((object) => !after.has(object.id)).map((object) => object.id);
  return diff;
}

/** Buckets an update must reload. A diff of names or layers only reloads nothing. */
export function bucketsToReload(diff: ModelDiff, k: number): Set<number> {
  const ids = [...diff.added, ...diff.changed, ...diff.removed];
  return new Set(ids.map((id) => bucketOf(id, k)));
}
