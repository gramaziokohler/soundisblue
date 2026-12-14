/** Which objects of a new revision start hidden, because the source file hides them or their layer. */

import type { ModelLayer, ModelManifest } from '@/lib/model/model-types';

/** The hidden layers among `layerId` and the layers around it. */
function hiddenLayersAround(layerId: string, layers: ReadonlyMap<string, ModelLayer>): string[] {
  const hidden: string[] = [];
  const visited = new Set<string>();
  for (let layer = layers.get(layerId); layer && !visited.has(layer.id); layer = layers.get(layer.parent ?? '')) {
    visited.add(layer.id);
    if (!layer.visible) hidden.push(layer.id);
  }
  return hidden;
}

/**
 * Ids that start hidden in `next`. An object that was on screen before keeps the state the user gave
 * it, unless this revision newly hides it (its flag or a layer around it, or a move onto a hidden
 * layer) or puts it under a hidden layer the previous revision did not have. Null: first load.
 */
export function startHiddenIds(next: ModelManifest, previous: ModelManifest | null): string[] {
  const layers = new Map(next.layers.map((layer) => [layer.id, layer]));
  const knownObjects = new Set(previous?.objects.map((object) => object.id));
  const knownLayers = new Set(previous?.layers.map((layer) => layer.id));
  const wasHidden = new Set(previous ? startHiddenIds(previous, null) : []);
  // Objects share few layers: resolve each layer once.
  const hiddenAround = new Map<string, string[]>();

  return next.objects
    .filter((object) => {
      let hidden = hiddenAround.get(object.layer);
      if (!hidden) {
        hidden = hiddenLayersAround(object.layer, layers);
        hiddenAround.set(object.layer, hidden);
      }
      const hides = !object.visible || hidden.length > 0;
      if (!knownObjects.has(object.id)) return hides;
      return (hides && !wasHidden.has(object.id)) || hidden.some((layerId) => !knownLayers.has(layerId));
    })
    .map((object) => object.id);
}
