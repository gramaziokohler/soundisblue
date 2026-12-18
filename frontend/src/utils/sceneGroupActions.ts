/**
 * Sound-group actions shared by the DAW and the scene panel (menus, drag-to-move, focus). Each one runs inside a
 * single user interaction, so its store writes are one undo step.
 */

import { useAnalysisStore, useSoundscapeStore, useUIStore } from '@/store';
import { buildGroupOfPrompt, nextCustomGroupName, storedSceneGroupId } from '@/lib/audio/utils/scene-groups';
import type { SceneGroup } from '@/types/sceneGroup';
import { newConfigId } from '@/utils/config-id';
import { SCENE_GROUP_DROP_ATTR } from '@/utils/constants';

/** Move sound cards of the scene at `usageIndex` into one of its groups (cards of other scenes are ignored). */
export function moveSoundsToSceneGroup(cardIndices: number[], usageIndex: number, groupId: string): void {
  const soundscape = useSoundscapeStore.getState();
  const own = cardIndices.filter((i) => soundscape.soundConfigs[i]?.parentUsageOriginalIndex === usageIndex);
  if (own.length === 0) return;
  soundscape.setSoundSceneGroup(own, storedSceneGroupId(groupId));
}

/** A new custom group "Group N" in the scene, holding the given sound cards. */
export function createSceneGroupFromSounds(usageIndex: number, cardIndices: number[]): void {
  const analysis = useAnalysisStore.getState();
  const card = analysis.analysisConfigs[usageIndex];
  if (!card) return;
  const group: SceneGroup = { id: newConfigId(), name: nextCustomGroupName(card.sceneGroups), kind: 'custom' };
  analysis.addSceneGroup(usageIndex, group);
  moveSoundsToSceneGroup(cardIndices, usageIndex, group.id);
}

/** Expand the group a sound card plays in when it is collapsed (a focus from elsewhere must show the card). */
export function expandSceneGroupOfCard(cardIndex: number): void {
  const key = buildGroupOfPrompt(
    useSoundscapeStore.getState().soundConfigs,
    useAnalysisStore.getState().analysisConfigs,
  )(cardIndex);
  const ui = useUIStore.getState();
  if (key !== null && ui.collapsedSceneGroups[key]) ui.toggleSceneGroupCollapsed(key);
}

/** DOM attributes that make a group header a drop target (see `sceneGroupDropTargetAt`). */
export function sceneGroupDropAttrs(usageIndex: number, groupId: string): Record<string, string> {
  return { [SCENE_GROUP_DROP_ATTR.GROUP]: groupId, [SCENE_GROUP_DROP_ATTR.SCENE]: String(usageIndex) };
}

/** The group header under a viewport point, if any. */
export function sceneGroupDropTargetAt(x: number, y: number): { usageIndex: number; groupId: string } | null {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>(`[${SCENE_GROUP_DROP_ATTR.GROUP}]`);
  const groupId = el?.getAttribute(SCENE_GROUP_DROP_ATTR.GROUP);
  const usageIndex = Number(el?.getAttribute(SCENE_GROUP_DROP_ATTR.SCENE));
  if (!groupId || !Number.isInteger(usageIndex)) return null;
  return { usageIndex, groupId };
}

/**
 * Drop sound cards on the group header under a viewport point. Returns whether a header was hit (the caller then
 * skips its own drop handling, e.g. a card reorder).
 */
export function dropSoundsOnSceneGroupAt(x: number, y: number, cardIndices: number[]): boolean {
  const target = sceneGroupDropTargetAt(x, y);
  if (!target) return false;
  moveSoundsToSceneGroup(cardIndices, target.usageIndex, target.groupId);
  return true;
}
