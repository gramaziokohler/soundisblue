/**
 * Scene-group part of `audioControlsStore`: the mute / solo intent and the fader of each sound group, keyed
 * `sceneGroupKey(sceneId, groupId)` (lib/audio/utils/scene-groups.ts). Undoable, persisted and saved like the
 * per-track mute / solo; what is silent is resolved only by `computeMuteSolo`.
 */

import { withoutSceneGroupKeys, type SceneGroupMix } from '@/lib/audio/utils/scene-groups';

export interface SceneGroupMixSlice extends SceneGroupMix {
  /** Mute a group (clears its solo), or unmute it. */
  toggleGroupMute: (key: string) => void;
  /** Solo a group (clears its mute; several groups may be soloed), or unsolo it. */
  toggleGroupSolo: (key: string) => void;
  /** Group fader offset (dB) on top of its tracks' volumes; 0 removes the entry. */
  setGroupVolumeDb: (key: string, db: number) => void;
  /** Load the saved group state of a project (a load: callers reset the undo history). */
  restoreSceneGroupMix: (mutedKeys: string[], soloedKeys: string[], volumesDb: Record<string, number>) => void;
  /** Drop the state of every key `drop` matches (a removed group or scene). */
  pruneSceneGroupMix: (drop: (key: string) => boolean) => void;
}

type SetSceneGroupMix = (
  partial: (state: SceneGroupMix) => Partial<SceneGroupMix>,
  replace: false,
  action: string,
) => void;

/** A set with `key` added, or removed when it is there. */
function toggled(set: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/** A set without `key`. */
function without(set: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(set);
  next.delete(key);
  return next;
}

export function createSceneGroupMixSlice(set: SetSceneGroupMix): SceneGroupMixSlice {
  return {
    mutedGroups: new Set(),
    soloedGroups: new Set(),
    groupVolumesDb: {},

    toggleGroupMute: (key) =>
      set(
        (state) => ({ mutedGroups: toggled(state.mutedGroups, key), soloedGroups: without(state.soloedGroups, key) }),
        false,
        'audio/toggleGroupMute',
      ),

    toggleGroupSolo: (key) =>
      set(
        (state) => ({ soloedGroups: toggled(state.soloedGroups, key), mutedGroups: without(state.mutedGroups, key) }),
        false,
        'audio/toggleGroupSolo',
      ),

    setGroupVolumeDb: (key, db) =>
      set(
        (state) => {
          const { [key]: _previous, ...rest } = state.groupVolumesDb;
          return { groupVolumesDb: db === 0 ? rest : { ...rest, [key]: db } };
        },
        false,
        'audio/setGroupVolumeDb',
      ),

    restoreSceneGroupMix: (mutedKeys, soloedKeys, volumesDb) =>
      set(
        () => ({ mutedGroups: new Set(mutedKeys), soloedGroups: new Set(soloedKeys), groupVolumesDb: { ...volumesDb } }),
        false,
        'audio/restoreSceneGroupMix',
      ),

    pruneSceneGroupMix: (drop) =>
      set((state) => withoutSceneGroupKeys(state, drop), false, 'audio/pruneSceneGroupMix'),
  };
}
