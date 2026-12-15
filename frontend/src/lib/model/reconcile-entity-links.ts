/**
 * Keep the sounds with their objects after a version of the model has loaded: a sound linked to an object that
 * moved moves along, one whose objects are all gone becomes a free sphere where it is.
 *
 * Objects are matched by their id, which is the same in every version of a model.
 */

import { buildEntityFromObjectId } from '@/lib/three/speckle-entity-utils';
import {
  promptMatchesCard,
  selectIsHeadOnScreen,
  useAudioControlsStore,
  useModelStore,
  useSoundscapeStore,
} from '@/store';
import { entityIdentities, rebaseGeometryReconciliation, type EntityReconciliation } from '@/store/geometryReconciliationUndo';
import type { SoundEntity } from '@/types';

/** Moves smaller than this (metres, per axis) are rounding. */
const MOVED_M = 1e-4;
/** A sound sits on the surface of its object: this far outside its box still counts as on it (metres). */
const ON_OBJECT_M = 0.05;

type Point = [number, number, number];
type LinkReport = NonNullable<ReturnType<typeof useModelStore.getState>['linkReconciliation']>;

const isOrigin = (p: readonly number[]) => p.every((v) => Math.abs(v) < MOVED_M);
const centerOf = (entity: SoundEntity): Point | undefined => {
  const p = entity.bounds?.center ?? entity.position;
  return p && [p[0], p[1], p[2]];
};

/** Is a sound where its object is? */
function isOnObject(position: readonly number[] | undefined, bounds: SoundEntity['bounds']): boolean {
  const { min, max } = bounds ?? {};
  return !!position && !!min && !!max &&
    position.every((v, axis) => v >= min[axis] - ON_OBJECT_M && v <= max[axis] + ON_OBJECT_M);
}

/** The entity as the loaded model has it; null when its object is gone, itself when nothing changed. */
function refresh(entity: SoundEntity, objectIds: ReadonlySet<string>, viewerTree: unknown) {
  const id = entity.nodeId || entity.id;
  const fresh = id && objectIds.has(id) ? buildEntityFromObjectId(viewerTree, id, []) : null;
  if (!fresh) return null;
  const before = centerOf(entity);
  const center = centerOf(fresh as SoundEntity);
  // No bounds: the object has no render view (yet). Its place is unknown, not the origin.
  if (!center || (isOrigin(center) && !(before && isOrigin(before)))) return { entity, center: null, movedM: 0 };
  const moved = !before || before.some((v, axis) => Math.abs(v - center[axis]) > MOVED_M);
  const renamed = !!fresh.name && fresh.name !== entity.name;
  if (!moved && !renamed) return { entity, center: null, movedM: 0 };
  return {
    entity: {
      ...entity,
      name: fresh.name || entity.name,
      layer: fresh.layer || entity.layer,
      position: center,
      bounds: fresh.bounds || entity.bounds,
    } as SoundEntity,
    center: moved ? center : null,
    movedM: moved && before ? Math.hypot(...center.map((v, axis) => v - before[axis])) : 0,
  };
}

/**
 * Does nothing until a version of the open project's model is on screen, so that a viewer that is still empty
 * never releases every sound. Does nothing either while an older version is on screen: looking at it must not
 * release the sounds linked to objects added since, which the autosave would then save for good. What moved and
 * what was released goes to `modelStore.linkReconciliation`, and into the undo history, so that Ctrl+Z / Cmd+Z
 * never brings back a place of the previous geometry.
 *
 * @param viewerTree - The viewer's WorldTree, which has the bounds of the objects
 */
export function reconcileEntityLinks(viewerTree: unknown): void {
  const model = useModelStore.getState();
  const { manifest, loadedRevision, setLinkReconciliation } = model;
  if (!viewerTree || !manifest || loadedRevision === null || !selectIsHeadOnScreen(model)) return;
  const objectIds = new Set(manifest.objects.map((o) => o.id));
  const followed: LinkReport['followed'] = [];
  const lost: LinkReport['lost'] = [];
  const changes: EntityReconciliation = new Map();

  useSoundscapeStore.getState().soundConfigs.forEach((config, index) => {
    if (!config.entities?.length) return;
    const kept: SoundEntity[] = [];
    const gone: string[] = [];
    const centers = new Map<number, Point>(); // of the moved ones, by entity index
    const justLoaded: SoundEntity[] = []; // links that held only the object's id until now
    let farthest = { objectName: '', movedM: -1 };

    config.entities.forEach((entity, position) => {
      const now = refresh(entity, objectIds, viewerTree);
      if (!now) {
        gone.push(entity.name ?? '');
        for (const key of entityIdentities(entity)) changes.set(key, null);
        return;
      }
      kept.push(now.entity);
      if (now.entity !== entity) for (const key of entityIdentities(entity)) changes.set(key, now.entity);
      if (now.center) {
        centers.set(entity.index ?? position, now.center);
        if (!centerOf(entity)) justLoaded.push(now.entity);
        if (now.movedM > farthest.movedM) farthest = { objectName: now.entity.name ?? '', movedM: now.movedM };
      }
    });
    if (gone.length === 0 && kept.every((entity, i) => entity === config.entities?.[i])) return;

    const item = {
      configId: config.config_id ?? '',
      configIndex: index,
      soundName: config.display_name || config.prompt || `Sound ${index + 1}`,
    };
    if (gone.length > 0) lost.push({ ...item, objectName: gone[0] });
    // Just after a load the saved link holds only the object's id: its place is filled in, nothing moved.
    if (farthest.movedM > 0) followed.push({ ...item, ...farthest });

    const sounds = useSoundscapeStore.getState().generatedSounds.filter((s) => promptMatchesCard(s.prompt_index, index));
    if (kept.length === 0) {
      useSoundscapeStore.getState().handleDetachSoundFromEntity(index);
      for (const sound of sounds) useAudioControlsStore.getState().clearAllIterationLinksForSound(sound.id);
      return;
    }
    useSoundscapeStore.getState().handleUpdateConfig(index, 'entities', kept);
    const [anyCenter] = centers.values();
    if (!anyCenter) return;
    for (const sound of sounds) {
      // The scene was saved with the sound on its object, and there it still is: not to be moved to the centre.
      if (justLoaded.some((entity) => isOnObject(sound.position, entity.bounds))) continue;
      const center = sound.entity_index === undefined ? anyCenter : centers.get(sound.entity_index) ?? anyCenter;
      useSoundscapeStore.getState().updateSoundPosition(sound.id, center);
    }
  });

  if (changes.size === 0) return;
  // The markers the timeline keeps per iteration.
  useAudioControlsStore.getState().refreshIterationEntityPositions();
  rebaseGeometryReconciliation(changes);
  if (followed.length > 0 || lost.length > 0) setLinkReconciliation({ revision: loadedRevision, followed, lost });
}
